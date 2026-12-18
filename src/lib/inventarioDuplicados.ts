import { collection, getDocs } from 'firebase/firestore';
import { db } from '@/firebase';

// Armamento e colete já têm cadastro na Reserva de Armamento (materiais_belicos), pelo nº de série,
// e as viaturas na Frota (frota), pela placa. O inventário anual não pode criar esses bens de novo
// no Patrimônio: aqui ficam as funções que acham o "par" de um item do inventário nesses cadastros.

export interface OndeJaConsta {
  modulo: 'Reserva de Armamento' | 'Frota';
  descricao: string;
}

// "SAB-12.345" e "sab12345" são o mesmo nº de série; zeros à esquerda também não contam
export const chaveSerie = (s: unknown) =>
  String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');

const SEM_SERIE = new Set(['', 'ND', 'NA', 'SN', 'SEMSERIE', 'SEMNUMERO']);

export async function carregarCadastrosExistentes() {
  const [belicos, frota] = await Promise.all([
    getDocs(collection(db, 'materiais_belicos')),
    getDocs(collection(db, 'frota')),
  ]);

  const porSerie = new Map<string, OndeJaConsta>();
  belicos.docs.forEach((d) => {
    const m = d.data();
    const k = chaveSerie(m.numeroSerie);
    if (SEM_SERIE.has(k) || porSerie.has(k)) return;
    const desc = [m.categoria, m.nome, m.modelo].filter(Boolean).join(' · ');
    porSerie.set(k, { modulo: 'Reserva de Armamento', descricao: `${desc} (série ${m.numeroSerie})` });
  });

  const porPlaca = new Map<string, OndeJaConsta>();
  frota.docs.forEach((d) => {
    const v = d.data();
    const k = chaveSerie(v.PLACA ?? v.placa);
    if (!k || porPlaca.has(k)) return;
    const desc = [v.CADASTRO, v.MODELO].filter(Boolean).join(' · ');
    porPlaca.set(k, { modulo: 'Frota', descricao: `${desc || 'Viatura'} (placa ${v.PLACA ?? v.placa})` });
  });

  return { porSerie, porPlaca };
}

export type CadastrosExistentes = Awaited<ReturnType<typeof carregarCadastrosExistentes>>;

// detalhes = os detalhes do item do inventário (numeroSerie, placa, ...)
export function ondeJaConsta(
  detalhes: Record<string, unknown> | undefined,
  numeroSerie: unknown,
  { porSerie, porPlaca }: CadastrosExistentes,
): OndeJaConsta | null {
  const placa = chaveSerie(detalhes?.placa);
  if (placa && porPlaca.has(placa)) return porPlaca.get(placa)!;
  for (const s of [detalhes?.numeroSerie, numeroSerie]) {
    const k = chaveSerie(s);
    if (!SEM_SERIE.has(k) && porSerie.has(k)) return porSerie.get(k)!;
  }
  return null;
}

// categorias do inventário que, pela regra, já deveriam estar na Reserva de Armamento ou na Frota
export const categoriaDeOutroModulo = (categoria: unknown) =>
  /^(ARMAMENTO|PROTE[CÇ][AÃ]O BAL|VIATURA)/i.test(String(categoria ?? ''));
