# Importar o inventário de bens móveis

Leva o PDF do inventário anual (Comissão de Gestão Patrimonial) para o módulo **Patrimônio**
e coloca o tombo no cadastro dos animais da **cavalhada** (DMV).

> **Os dados ficam FORA do repositório.** O PDF, o JSON, a planilha e a chave de serviço
> do Firebase têm nº de série de armamento e placa de viatura descaracterizada.
> Guarde tudo numa pasta fora deste projeto. O `.gitignore` bloqueia os nomes padrão,
> mas não conte só com ele.

## 1. PDF → planilha/JSON

Precisa de Python com `pdfplumber` e `openpyxl`.

```bash
python3 -I scripts/inventario/parse_inventario.py \
  ~/patrimonio/inventario.pdf ~/patrimonio/cavalhada.json ~/patrimonio/saida
```

`cavalhada.json` é a lista de animais no mesmo formato de `src/data/cavalhada-*.ts`
(branch `feat/dmv-cavalhada`), usada para cruzar os equinos pelo RG/registro e pelo nome.

Saída:

- `inventario_rpmont_2026_revisao.xlsx`: abas **Resumo**, **Inventário** (linhas com alerta em amarelo),
  **Pendências** e **Cruzamento cavalhada**. **Revise esta planilha antes de importar.**
- `inventario_rpmont_2026.json`: o que o importador lê.
- `inventario_rpmont_2026.csv`: o mesmo conteúdo, separado por `;`.
- `cruzamento_cavalhada.json`: o casamento tombo ↔ animal.

## 2. JSON → Firestore

```bash
cd functions && npm install && cd ..
export GOOGLE_APPLICATION_CREDENTIALS=~/patrimonio/chave-servico.json   # fora do repo!

# simulação (não grava nada)
node scripts/inventario/importar-inventario.mjs ~/patrimonio/saida/inventario_rpmont_2026.json \
     ~/patrimonio/saida/cruzamento_cavalhada.json --cavalhada

# gravando de verdade
node scripts/inventario/importar-inventario.mjs ~/patrimonio/saida/inventario_rpmont_2026.json \
     ~/patrimonio/saida/cruzamento_cavalhada.json --cavalhada --aplicar --autor "SD PM 35917 MARCELO"
```

O que ele faz:

- **Patrimônio (`patrimonio_itens`)**: usa o **tombo** como chave. Se já existir item com aquele tombo
  (inclusive com zeros à esquerda), atualiza; se não, cria. Pode rodar de novo no ano seguinte sem duplicar.
  Cria as categorias e as seções (uma por subunidade: sede e 2º Esq. Crato) que faltarem.
  Itens que estão no sistema mas não no PDF **não são apagados**; só aparecem na lista do final.
- **Cavalhada (`solipedes`)** com `--cavalhada`: só para os animais que ainda estão **sem tombo**,
  grava `documentoCarga = "TOMBO Nº 0xxxxx"`, guarda o documento antigo (BCG) em observações e registra
  o evento no histórico do animal. Não mexe em quem já tem tombo nem em casamento duvidoso.

A chave de serviço dá acesso total ao banco: use só na sua máquina e apague depois.
