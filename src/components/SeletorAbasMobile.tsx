interface Props {
  rotulo: string;
  valor: string;
  onChange: (valor: string) => void;
  abas: { valor: string; nome: string }[];
}

/** No celular, telas com muitas abas usam uma lista de escolha no lugar da fileira de abas. */
const SeletorAbasMobile = ({ rotulo, valor, onChange, abas }: Props) => (
  <label data-abas className="mb-4 block md:hidden">
    <span className="mb-1 block text-sm text-muted-foreground">{rotulo}</span>
    <select
      className="h-12 w-full rounded-md border border-input bg-background px-3 text-base font-semibold text-foreground [color-scheme:dark]"
      value={valor} onChange={(e) => onChange(e.target.value)}
    >
      {abas.map((a) => <option key={a.valor} value={a.valor}>{a.nome}</option>)}
    </select>
  </label>
);

export default SeletorAbasMobile;
