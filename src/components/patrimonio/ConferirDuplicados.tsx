import { useState } from 'react';
import { collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import { AlertTriangle, CheckCircle2, Copy, Loader2, Search, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { db } from '@/firebase';
import { toast } from '@/hooks/use-toast';
import { carregarCadastrosExistentes, categoriaDeOutroModulo, ondeJaConsta } from '@/lib/inventarioDuplicados';

// Confere os itens que já estão no Patrimônio contra a Reserva de Armamento e a Frota.
// Mostra quais bens do inventário repetem um cadastro que já existe e deixa tirar do Patrimônio.

interface Linha {
  id: string;
  tombo: string;
  nome: string;
  categoria: string;
  serie: string;
  onde: string | null; // onde já consta (null = categoria de armamento/colete/viatura sem par achado)
}

export default function ConferirDuplicados({ onUpdate }: { onUpdate: () => void }) {
  const [carregando, setCarregando] = useState(false);
  const [linhas, setLinhas] = useState<Linha[] | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [confirmar, setConfirmar] = useState(false);
  const [removendo, setRemovendo] = useState(false);

  const conferir = async () => {
    setCarregando(true);
    try {
      const [cadastros, patrimonio] = await Promise.all([
        carregarCadastrosExistentes(),
        getDocs(collection(db, 'patrimonio_itens')),
      ]);
      const achados: Linha[] = [];
      patrimonio.docs.forEach((d) => {
        const p = d.data();
        const onde = ondeJaConsta(p.detalhes, p.numeroSerie, cadastros);
        if (!onde && !categoriaDeOutroModulo(p.categoria)) return;
        achados.push({
          id: d.id,
          tombo: String(p.numeroTombo ?? ''),
          nome: String(p.nome ?? ''),
          categoria: String(p.categoria ?? ''),
          serie: String(p.detalhes?.placa || p.numeroSerie || p.detalhes?.numeroSerie || ''),
          onde: onde ? `${onde.modulo}: ${onde.descricao}` : null,
        });
      });
      // primeiro os que têm par certo, depois os que só pela categoria deveriam estar em outro módulo
      achados.sort((a, b) => Number(!a.onde) - Number(!b.onde) || a.categoria.localeCompare(b.categoria)
        || a.tombo.localeCompare(b.tombo));
      setLinhas(achados);
      setMarcados(new Set(achados.filter((l) => l.onde).map((l) => l.id)));
    } catch (e) {
      console.error('Erro ao conferir duplicados:', e);
      toast({ title: 'Não deu para conferir', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setCarregando(false);
    }
  };

  const alternar = (id: string, v: boolean) => setMarcados((s) => {
    const n = new Set(s);
    if (v) n.add(id); else n.delete(id);
    return n;
  });

  const remover = async () => {
    setRemovendo(true);
    try {
      const ids = [...marcados];
      for (let i = 0; i < ids.length; i += 400) {
        const batch = writeBatch(db);
        ids.slice(i, i + 400).forEach((id) => batch.delete(doc(db, 'patrimonio_itens', id)));
        await batch.commit();
      }
      toast({ title: 'Patrimônio ajustado', description: `${ids.length} itens repetidos saíram do Patrimônio.` });
      setLinhas((ls) => ls?.filter((l) => !marcados.has(l.id)) ?? null);
      setMarcados(new Set());
      onUpdate();
    } catch (e) {
      console.error('Erro ao remover duplicados:', e);
      toast({ title: 'Não deu para remover', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setRemovendo(false);
      setConfirmar(false);
    }
  };

  const comPar = linhas?.filter((l) => l.onde).length ?? 0;
  const semPar = (linhas?.length ?? 0) - comPar;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Copy className="h-5 w-5" /> Conferir itens repetidos</CardTitle>
        <CardDescription>
          Armamento e colete já ficam na Reserva de Armamento, e viaturas na Frota. Aqui aparecem os itens do
          Patrimônio que repetem esses cadastros (pelo nº de série ou pela placa).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button onClick={conferir} disabled={carregando || removendo} variant="outline">
          {carregando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}
          Conferir agora
        </Button>

        {linhas && linhas.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-green-600">
            <CheckCircle2 className="h-4 w-4" /> Nenhum item repetido no Patrimônio.
          </p>
        )}

        {linhas && linhas.length > 0 && (
          <div className="space-y-3">
            <p className="text-sm">
              <strong>{comPar}</strong> itens já constam na Reserva de Armamento ou na Frota (já vêm marcados).
              {semPar > 0 && (
                <span className="text-amber-600">
                  {' '}Outros <strong>{semPar}</strong> são armamento, colete ou viatura, mas o nº de série/placa não bateu
                  com nenhum cadastro: confira um a um antes de marcar.
                </span>
              )}
            </p>
            <div className="max-h-[480px] overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10" />
                    <TableHead>Tombo</TableHead>
                    <TableHead>Item</TableHead>
                    <TableHead>Nº série / placa</TableHead>
                    <TableHead>Já consta em</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {linhas.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <Checkbox
                          checked={marcados.has(l.id)}
                          onCheckedChange={(v) => alternar(l.id, v === true)}
                          aria-label={`Marcar tombo ${l.tombo}`}
                        />
                      </TableCell>
                      <TableCell className="tabular-nums">{l.tombo}</TableCell>
                      <TableCell>
                        <div>{l.nome}</div>
                        <div className="text-xs text-muted-foreground">{l.categoria}</div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{l.serie || '—'}</TableCell>
                      <TableCell className="text-sm">
                        {l.onde ?? (
                          <span className="flex items-center gap-1 text-amber-600">
                            <AlertTriangle className="h-3.5 w-3.5" /> Não achei o par
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Button variant="destructive" disabled={!marcados.size || removendo} onClick={() => setConfirmar(true)}>
              {removendo ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              Tirar {marcados.size} itens do Patrimônio
            </Button>
          </div>
        )}

        <AlertDialog open={confirmar} onOpenChange={setConfirmar}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Tirar {marcados.size} itens do Patrimônio?</AlertDialogTitle>
              <AlertDialogDescription>
                Eles saem só do Patrimônio. O cadastro na Reserva de Armamento e na Frota continua como está.
                Não dá para desfazer.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={removendo}>Cancelar</AlertDialogCancel>
              <AlertDialogAction onClick={(e) => { e.preventDefault(); remover(); }} disabled={removendo}>
                Tirar do Patrimônio
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
