import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { AlertTriangle, CheckCircle2, FileUp, Loader2 } from 'lucide-react';
import { addDoc, collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import ExcelJS from 'exceljs';
import { db } from '@/firebase';
import { toast } from '@/hooks/use-toast';
import { autorAtual } from '@/lib/cavalhada';
import { carregarCadastrosExistentes, ondeJaConsta } from '@/lib/inventarioDuplicados';

// Lê a planilha do inventário (.xlsx) ou o inventario_rpmont_AAAA.json (gerados por
// scripts/inventario/parse_inventario.py). Também aceita uma planilha simples com as
// colunas do PDF: Tombo, Especificação, Estado de conservação, Valor.
// e grava em patrimonio_itens usando o TOMBO como chave: atualiza o que já existe,
// cria o que falta. Pode importar de novo sem duplicar.
// Armamento/colete que já estão na Reserva de Armamento e viaturas que já estão na Frota
// (mesmo nº de série ou placa) não entram no Patrimônio.

interface ItemInventario {
  tombo: string;
  categoria: string;
  nome: string;
  especificacao: string;
  unidade: string;
  subunidade: string;
  estado: string;
  valor: number;
  detalhes?: Record<string, string | number | boolean>;
  alertas?: string;
}

interface ArquivoInventario {
  anoExercicio: number;
  fonte: string;
  itens: ItemInventario[];
}

interface Previa {
  arquivo: ArquivoInventario;
  novos: number;
  atualizar: number;
  comAlerta: number;
  valorTotal: number;
  existentes: Map<string, string>;
  jaConsta: { item: ItemInventario; onde: string }[];
}

const CORES = ['bg-blue-500', 'bg-green-500', 'bg-amber-500', 'bg-red-500', 'bg-purple-500',
  'bg-pink-500', 'bg-cyan-500', 'bg-orange-500', 'bg-teal-500', 'bg-indigo-500'];
const ROTULO_SECAO: Record<string, string> = { 'RPMONT': 'RPMont (sede)', '2ºESQ CRATO': '2º Esquadrão – Crato' };
const nomeSecao = (sub: string) => ROTULO_SECAO[sub] ?? (sub.includes('RPMONT') ? ROTULO_SECAO.RPMONT : sub);
const semZeros = (t: string) => String(t ?? '').trim().replace(/^0+/, '');
const moeda = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// --------------------------------------------------------------- leitura do Excel
const chave = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// nome da coluna na planilha -> campo do item
const COLUNAS: Record<string, string> = {
  tombo: 'tombo', ntombo: 'tombo', numerotombo: 'tombo',
  categoria: 'categoria', nome: 'nome',
  especificacao: 'especificacao', descricao: 'especificacao',
  unidade: 'unidade', unidadeadministrativa: 'unidade',
  subunidade: 'subunidade', subunidadeadministrativa: 'subunidade',
  estado: 'estado', estadodeconservacao: 'estado', estadoconservacao: 'estado',
  valor: 'valor', valorrs: 'valor', valoravaliacao: 'valor',
  alertas: 'alertas',
};
const DETALHES = ['numeroSerie', 'marca', 'modelo', 'calibre', 'placa', 'prefixo', 'ano', 'genero', 'tamanho',
  'raca', 'sexo', 'pelagem', 'nascimento', 'rg'];
DETALHES.forEach((d) => { COLUNAS[chave(d)] = `d:${d}`; });
COLUNAS.nomeequino = 'd:nome';

const textoCelula = (v: ExcelJS.CellValue): string => {
  if (v == null) return '';
  if (v instanceof Date) return v.toLocaleDateString('pt-BR');
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return textoCelula(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text);
  }
  return String(v).trim();
};
const numero = (s: string) => {
  const limpo = s.replace(/R\$\s*/g, '').trim();
  return Number(/,\d{1,2}$/.test(limpo) ? limpo.replace(/\./g, '').replace(',', '.') : limpo) || 0;
};

async function lerPlanilha(file: File): Promise<ArquivoInventario> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.getWorksheet('Inventário') ?? wb.worksheets.find((w) => w.state === 'visible') ?? wb.worksheets[0];
  if (!ws) throw new Error('A planilha está vazia.');

  // acha a linha do cabeçalho (a primeira que tem a coluna Tombo)
  let linhaCab = 0;
  const mapa: Record<number, string> = {};
  ws.eachRow((row, n) => {
    if (linhaCab) return;
    const cols: Record<number, string> = {};
    row.eachCell((c, col) => { const campo = COLUNAS[chave(textoCelula(c.value))]; if (campo) cols[col] = campo; });
    if (Object.values(cols).includes('tombo')) { linhaCab = n; Object.assign(mapa, cols); }
  });
  if (!linhaCab) throw new Error('Não achei a coluna "Tombo" na planilha.');
  if (!Object.values(mapa).includes('especificacao') && !Object.values(mapa).includes('nome')) {
    throw new Error('A planilha precisa da coluna "Especificação" (ou "Nome").');
  }

  const itens: ItemInventario[] = [];
  ws.eachRow((row, n) => {
    if (n <= linhaCab) return;
    const it: Record<string, string> = {};
    const det: Record<string, string> = {};
    Object.entries(mapa).forEach(([col, campo]) => {
      const v = textoCelula(row.getCell(Number(col)).value);
      if (!v) return;
      if (campo.startsWith('d:')) det[campo.slice(2)] = v; else it[campo] = v;
    });
    const tombo = (it.tombo ?? '').replace(/\D/g, '');
    if (!tombo) return; // linha em branco ou de total
    const esp = it.especificacao ?? it.nome ?? '';
    itens.push({
      tombo,
      categoria: it.categoria || 'Sem categoria',
      nome: it.nome || esp.slice(0, 80),
      especificacao: esp,
      unidade: it.unidade || 'RPMONT',
      subunidade: it.subunidade || it.unidade || 'RPMONT',
      estado: it.estado ?? '',
      valor: numero(it.valor ?? ''),
      detalhes: det,
      alertas: it.alertas,
    });
  });
  const ano = Number(file.name.match(/20\d{2}/)?.[0]) || new Date().getFullYear();
  return { anoExercicio: ano, fonte: `Planilha ${file.name}`, itens };
}

async function lerArquivoInventario(file: File): Promise<ArquivoInventario> {
  if (/\.json$/i.test(file.name)) return validar(JSON.parse(await file.text()));
  if (/\.xlsx$/i.test(file.name)) return validar(await lerPlanilha(file));
  if (/\.pdf$/i.test(file.name)) throw new Error('O PDF ainda não dá para ler direto. Use a planilha Excel do inventário.');
  throw new Error('Use um arquivo Excel (.xlsx) ou o .json do inventário.');
}

function validar(dados: unknown): ArquivoInventario {
  const a = dados as ArquivoInventario;
  if (!a || !Array.isArray(a.itens) || !a.itens.length || !a.itens.every((i) => i.tombo && i.nome)) {
    throw new Error('Não achei itens com tombo neste arquivo.');
  }
  const vistos = new Set<string>();
  for (const i of a.itens) {
    const t = semZeros(i.tombo);
    if (vistos.has(t)) throw new Error(`O tombo ${i.tombo} aparece duas vezes no arquivo.`);
    vistos.add(t);
  }
  return a;
}

async function garantir(colecao: string, nomes: string[], extra: Record<string, unknown>) {
  const snap = await getDocs(collection(db, colecao));
  const porNome = new Map(snap.docs.map((d) => [String(d.data().nome).trim().toUpperCase(), d.id]));
  let i = snap.size;
  for (const nome of nomes) {
    if (porNome.has(nome.toUpperCase())) continue;
    const ref = await addDoc(collection(db, colecao), {
      nome, cor: CORES[i++ % CORES.length], ativa: true, createdAt: new Date(), ...extra,
    });
    porNome.set(nome.toUpperCase(), ref.id);
  }
  return porNome;
}

export default function ImportarInventario({ onUpdate }: { onUpdate: () => void }) {
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [lendo, setLendo] = useState(false);
  const [progresso, setProgresso] = useState<number | null>(null);
  const [concluido, setConcluido] = useState<string | null>(null);

  const lerArquivo = async (file?: File) => {
    setPrevia(null);
    setConcluido(null);
    if (!file) return;
    setLendo(true);
    try {
      const lido = await lerArquivoInventario(file);
      const cadastros = await carregarCadastrosExistentes();
      const jaConsta: Previa['jaConsta'] = [];
      const itens = lido.itens.filter((item) => {
        const onde = ondeJaConsta(item.detalhes, null, cadastros);
        if (onde) jaConsta.push({ item, onde: `${onde.modulo}: ${onde.descricao}` });
        return !onde;
      });
      const arquivo = { ...lido, itens };
      const existentes = new Map<string, string>();
      (await getDocs(collection(db, 'patrimonio_itens'))).docs.forEach((d) => {
        const t = semZeros(d.data().numeroTombo);
        if (t && !existentes.has(t)) existentes.set(t, d.id);
      });
      const atualizar = arquivo.itens.filter((i) => existentes.has(semZeros(i.tombo))).length;
      setPrevia({
        arquivo,
        existentes,
        jaConsta,
        atualizar,
        novos: arquivo.itens.length - atualizar,
        comAlerta: arquivo.itens.filter((i) => i.alertas).length,
        valorTotal: arquivo.itens.reduce((s, i) => s + (Number(i.valor) || 0), 0),
      });
    } catch (e) {
      toast({ title: 'Não deu para ler o arquivo', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setLendo(false);
    }
  };

  const importar = async () => {
    if (!previa) return;
    const { arquivo, existentes } = previa;
    setProgresso(0);
    try {
      const categorias = await garantir('patrimonio_categorias',
        [...new Set(arquivo.itens.map((i) => i.categoria))],
        { descricao: 'Criada pela importação do inventário' });
      const secoes = await garantir('patrimonio_secoes',
        [...new Set(arquivo.itens.map((i) => nomeSecao(i.subunidade)))],
        { descricao: 'Subunidade administrativa (inventário)', icone: 'Building2' });

      const autor = autorAtual();
      const LOTE = 400;
      for (let ini = 0; ini < arquivo.itens.length; ini += LOTE) {
        const batch = writeBatch(db);
        for (const it of arquivo.itens.slice(ini, ini + LOTE)) {
          const secao = nomeSecao(it.subunidade);
          const dados = {
            nome: it.nome,
            categoria: it.categoria,
            categoriaId: categorias.get(it.categoria.toUpperCase()) ?? null,
            secaoNome: secao,
            secaoId: secoes.get(secao.toUpperCase()) ?? '',
            valor: Number(it.valor) || 0,
            numeroTombo: it.tombo,
            estadoConservacao: it.estado,
            unidade: it.unidade,
            subunidade: it.subunidade,
            especificacaoInventario: it.especificacao,
            detalhes: it.detalhes ?? {},
            numeroSerie: (it.detalhes?.numeroSerie || it.detalhes?.placa || null) as string | null,
            alertasImportacao: it.alertas || null,
            inventario: { anoExercicio: arquivo.anoExercicio, fonte: arquivo.fonte, situacao: 'CONSTA_NO_INVENTARIO', importadoPor: autor },
            updatedAt: new Date(),
          };
          const id = existentes.get(semZeros(it.tombo));
          if (id) {
            batch.set(doc(db, 'patrimonio_itens', id), dados, { merge: true });
          } else {
            batch.set(doc(collection(db, 'patrimonio_itens')), {
              ...dados, descricao: it.especificacao, observacoes: null, createdAt: new Date(),
            });
          }
        }
        await batch.commit();
        setProgresso(Math.round((Math.min(ini + LOTE, arquivo.itens.length) / arquivo.itens.length) * 100));
      }
      setConcluido(`${previa.novos} itens criados e ${previa.atualizar} atualizados.`);
      setPrevia(null);
      toast({ title: 'Inventário importado', description: `${arquivo.itens.length} itens no patrimônio.` });
      onUpdate();
    } catch (e) {
      console.error('Erro ao importar inventário:', e);
      toast({
        title: 'A importação parou no meio',
        description: 'Pode importar o mesmo arquivo de novo: o que já entrou é só atualizado, não duplica.',
        variant: 'destructive',
      });
    } finally {
      setProgresso(null);
    }
  };

  const importando = progresso !== null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><FileUp className="h-5 w-5" /> Importar inventário anual</CardTitle>
        <CardDescription>
          Escolha a planilha Excel do inventário. Os itens entram em Patrimônio pelo número do tombo:
          o que já existe é atualizado, o que falta é criado.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2 max-w-md">
          <Label htmlFor="arquivo-inventario">Planilha do inventário (.xlsx)</Label>
          <Input
            id="arquivo-inventario"
            type="file"
            accept=".xlsx,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/json"
            disabled={lendo || importando}
            onChange={(e) => lerArquivo(e.target.files?.[0])}
          />
        </div>

        {lendo && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Lendo arquivo…</p>}

        {previa && (
          <div className="space-y-4 rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">{previa.arquivo.fonte} · exercício {previa.arquivo.anoExercicio}</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Resumo rotulo="Itens a importar" valor={previa.arquivo.itens.length} />
              <Resumo rotulo="Novos" valor={previa.novos} />
              <Resumo rotulo="Já existem (atualizar)" valor={previa.atualizar} />
              <Resumo rotulo="Valor total" valor={moeda(previa.valorTotal)} />
            </div>
            {previa.jaConsta.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-blue-600">
                  {previa.jaConsta.length} itens já constam na Reserva de Armamento ou na Frota e não vão entrar no
                  Patrimônio (ver lista)
                </summary>
                <ul className="mt-2 max-h-60 space-y-1 overflow-auto text-muted-foreground">
                  {previa.jaConsta.map(({ item, onde }) => (
                    <li key={item.tombo}>Tombo {item.tombo} · {item.nome} → {onde}</li>
                  ))}
                </ul>
              </details>
            )}
            {previa.comAlerta > 0 && (
              <p className="flex items-start gap-2 text-sm text-amber-600">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {previa.comAlerta} itens têm pendência (ex.: nº de série repetido). Eles entram com um aviso na tabela
                para você corrigir depois.
              </p>
            )}
            <Button onClick={importar} disabled={importando || !previa.arquivo.itens.length}>
              {importando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileUp className="mr-2 h-4 w-4" />}
              Importar {previa.arquivo.itens.length} itens
            </Button>
          </div>
        )}

        {importando && <Progress value={progresso ?? 0} className="max-w-md" />}

        {concluido && (
          <p className="flex items-center gap-2 text-sm text-green-600">
            <CheckCircle2 className="h-4 w-4" /> Pronto: {concluido} Veja na aba Itens.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Resumo({ rotulo, valor }: { rotulo: string; valor: string | number }) {
  return (
    <div className="rounded-md bg-muted/50 p-3">
      <p className="text-xs text-muted-foreground">{rotulo}</p>
      <p className="text-lg font-semibold tabular-nums">{valor}</p>
    </div>
  );
}
