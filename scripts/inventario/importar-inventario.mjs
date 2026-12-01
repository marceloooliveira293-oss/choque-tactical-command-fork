#!/usr/bin/env node
/**
 * Importa o inventário de bens móveis (JSON gerado por parse_inventario.py) para o Firestore.
 *
 * - Grava em patrimonio_itens, usando o TOMBO como chave: se já existe item com o mesmo
 *   numeroTombo ele é ATUALIZADO, senão é CRIADO. Pode rodar de novo sem duplicar.
 * - Cria as categorias (patrimonio_categorias) e seções (patrimonio_secoes) que faltarem.
 *   A seção é a subunidade administrativa (RPMONT / 2ºESQ CRATO).
 * - Com --cavalhada, coloca o tombo no cadastro dos animais (coleção solipedes) que estão
 *   sem tombo, e registra o evento no histórico do animal.
 *
 * Por padrão NÃO grava nada (só mostra o que faria). Use --aplicar para gravar.
 *
 * Uso (a partir da raiz do projeto):
 *   cd functions && npm install && cd ..
 *   export GOOGLE_APPLICATION_CREDENTIALS=/caminho/fora/do/repo/chave-servico.json
 *   node scripts/inventario/importar-inventario.mjs /caminho/inventario_rpmont_2026.json \
 *        [/caminho/cruzamento_cavalhada.json] [--cavalhada] [--aplicar] [--autor "SD PM ..."]
 *
 * NUNCA coloque o JSON do inventário nem a chave de serviço dentro do repositório.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(raiz, 'functions', 'package.json'));
const admin = require('firebase-admin');

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const posicionais = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--autor'));
const [arquivoInventario, arquivoCruzamento] = posicionais;

if (!arquivoInventario) {
  console.error('Informe o JSON do inventário. Veja o cabeçalho do script.');
  process.exit(1);
}
if (path.resolve(arquivoInventario).startsWith(raiz)) {
  console.error('O JSON do inventário está dentro do repositório. Mova para fora antes de importar.');
  process.exit(1);
}

const APLICAR = flag('--aplicar');
const CAVALHADA = flag('--cavalhada');
const AUTOR = opt('--autor') || 'Importação do inventário (script)';

admin.initializeApp({ credential: admin.credential.applicationDefault() });
const db = admin.firestore();
const agora = admin.firestore.FieldValue.serverTimestamp();

const { itens, anoExercicio, fonte } = JSON.parse(readFileSync(arquivoInventario, 'utf8'));

const CORES = ['bg-blue-500', 'bg-green-500', 'bg-amber-500', 'bg-red-500', 'bg-purple-500',
  'bg-pink-500', 'bg-cyan-500', 'bg-orange-500', 'bg-teal-500', 'bg-indigo-500'];

const ROTULO_SECAO = { 'RPMONT': 'RPMont (sede)', '2ºESQ CRATO': '2º Esquadrão – Crato' };
const nomeSecao = (sub) => ROTULO_SECAO[sub] || (sub.includes('RPMONT') ? ROTULO_SECAO.RPMONT : sub);

async function garantir(colecao, nomes, extra) {
  const snap = await db.collection(colecao).get();
  const porNome = new Map(snap.docs.map((d) => [String(d.data().nome).trim().toUpperCase(), d.id]));
  let i = snap.size;
  for (const nome of nomes) {
    if (porNome.has(nome.toUpperCase())) continue;
    const dados = { nome, cor: CORES[i++ % CORES.length], ativa: true, createdAt: new Date(), ...extra(nome) };
    if (APLICAR) {
      const ref = await db.collection(colecao).add(dados);
      porNome.set(nome.toUpperCase(), ref.id);
    } else {
      porNome.set(nome.toUpperCase(), `(nova:${nome})`);
    }
    console.log(`  + ${colecao}: ${nome}`);
  }
  return porNome;
}

async function importarPatrimonio() {
  console.log(`\nInventário: ${fonte} — ${itens.length} itens — exercício ${anoExercicio}`);

  const tombos = new Map();
  for (const it of itens) {
    if (tombos.has(it.tombo)) throw new Error(`Tombo ${it.tombo} aparece duas vezes no arquivo. Corrija antes.`);
    tombos.set(it.tombo, it);
  }

  const categorias = await garantir('patrimonio_categorias',
    [...new Set(itens.map((i) => i.categoria))], () => ({ descricao: 'Criada pela importação do inventário' }));
  const secoes = await garantir('patrimonio_secoes',
    [...new Set(itens.map((i) => nomeSecao(i.subunidade)))],
    (n) => ({ descricao: 'Subunidade administrativa (inventário)', icone: 'Building2' }));

  const existentes = new Map();
  (await db.collection('patrimonio_itens').get()).docs.forEach((d) => {
    const t = String(d.data().numeroTombo || '').replace(/^0+/, '');
    if (!t) return;
    if (existentes.has(t)) console.warn(`  ! Já existem 2 itens no banco com o tombo ${t} (${existentes.get(t)} e ${d.id})`);
    else existentes.set(t, d.id);
  });

  let criados = 0, atualizados = 0;
  let batch = db.batch(), naBatch = 0;
  for (const it of itens) {
    const secao = nomeSecao(it.subunidade);
    const dados = {
      nome: it.nome,
      categoria: it.categoria,
      categoriaId: categorias.get(it.categoria.toUpperCase()) || null,
      secaoNome: secao,
      secaoId: secoes.get(secao.toUpperCase()) || '',
      valor: it.valor,
      numeroTombo: it.tombo,
      estadoConservacao: it.estado,
      unidade: it.unidade,
      subunidade: it.subunidade,
      especificacaoInventario: it.especificacao,
      detalhes: it.detalhes,
      numeroSerie: it.detalhes?.numeroSerie || it.detalhes?.placa || null,
      alertasImportacao: it.alertas || null,
      inventario: { anoExercicio, fonte, situacao: 'CONSTA_NO_INVENTARIO' },
      updatedAt: new Date(),
    };
    const id = existentes.get(it.tombo.replace(/^0+/, ''));
    if (id) {
      atualizados++;
      if (APLICAR) batch.set(db.collection('patrimonio_itens').doc(id), dados, { merge: true });
    } else {
      criados++;
      if (APLICAR) batch.set(db.collection('patrimonio_itens').doc(), { ...dados, descricao: it.especificacao, observacoes: null, createdAt: new Date() });
    }
    if (APLICAR && ++naBatch === 400) { await batch.commit(); batch = db.batch(); naBatch = 0; }
  }
  if (APLICAR && naBatch) await batch.commit();
  console.log(`\nPatrimônio: ${criados} a criar, ${atualizados} a atualizar (pelo tombo).`);

  const nosDoisMasForaDoArquivo = [...existentes.keys()].filter((t) => !tombos.has(t));
  if (nosDoisMasForaDoArquivo.length) {
    console.log(`Itens no sistema que NÃO estão neste inventário (não foram mexidos): ${nosDoisMasForaDoArquivo.join(', ')}`);
  }
}

async function atualizarCavalhada() {
  if (!arquivoCruzamento) { console.log('\n--cavalhada precisa do cruzamento_cavalhada.json.'); return; }
  const cruz = JSON.parse(readFileSync(arquivoCruzamento, 'utf8'));
  const idDoRegistro = (r) => r.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let feitos = 0;
  console.log('\nCavalhada (só animais sem tombo, casados com segurança):');
  for (const c of cruz) {
    if (!c.registro_cavalhada || !c.situacao.startsWith('Atualizar')) continue;
    const ref = db.collection('solipedes').doc(idDoRegistro(c.registro_cavalhada));
    const snap = await ref.get();
    if (!snap.exists) { console.log(`  ? ${c.registro_cavalhada} ${c.nome_cavalhada}: não existe no banco`); continue; }
    const atual = snap.data();
    if (/TOMBO/i.test(atual.documentoCarga || '')) continue;
    const doc = `TOMBO Nº ${c.tombo.padStart(6, '0')}`;
    const antes = { situacaoCarga: atual.situacaoCarga ?? null, documentoCarga: atual.documentoCarga ?? null };
    const depois = { situacaoCarga: 'CARGA_TOMBO', documentoCarga: doc };
    const obs = atual.documentoCarga && atual.documentoCarga !== doc
      ? `${atual.observacoes ? atual.observacoes + ' | ' : ''}Carga anterior: ${atual.documentoCarga}` : atual.observacoes;
    console.log(`  ${c.registro_cavalhada} ${c.nome_cavalhada}: ${antes.documentoCarga || '-'} → ${doc}${c.diferencas ? `   (conferir: ${c.diferencas})` : ''}`);
    feitos++;
    if (!APLICAR) continue;
    const b = db.batch();
    b.update(ref, { ...depois, ...(obs ? { observacoes: obs } : {}), atualizadoEm: agora });
    b.set(db.collection('solipedes_historico').doc(), {
      solipedeId: ref.id, registro: atual.registro, nome: atual.nome, tipo: 'EDICAO',
      descricao: `Tombo incluído a partir do inventário ${anoExercicio}`, documento: fonte,
      antes, depois, autor: AUTOR, criadoEm: agora,
    });
    await b.commit();
  }
  console.log(`  ${feitos} animais a atualizar.`);
}

await importarPatrimonio();
if (CAVALHADA) await atualizarCavalhada();
console.log(APLICAR ? '\nConcluído (gravado no banco).' : '\nSimulação: nada foi gravado. Rode de novo com --aplicar para gravar.');
