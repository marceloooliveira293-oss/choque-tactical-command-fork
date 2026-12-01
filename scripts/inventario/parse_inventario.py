"""Converte o PDF do inventário de bens móveis em CSV/JSON/XLSX estruturado.

Uso: python3 -I parse_inventario.py <inventario.pdf> <cavalhada.json> <pasta_saida>
"""
import csv
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict

import pdfplumber
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

PDF, CAVALHADA, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
ANO_EXERCICIO = 2026


def sem_acento(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def norm(s):
    return re.sub(r"\s+", " ", sem_acento(s or "").upper()).strip()


def valor(v):
    v = v.replace("R$", "").strip().replace(".", "").replace(",", ".")
    return float(v)


def limpa(s):
    return re.sub(r"\s+", " ", (s or "").replace("\n", " ")).strip()


# ------------------------------------------------------------------ leitura
linhas = []
with pdfplumber.open(PDF) as pdf:
    for pnum, page in enumerate(pdf.pages, 1):
        for tabela in page.extract_tables():
            for r in tabela:
                if not r or not r[0] or not re.match(r"^\d+$", r[0].strip()):
                    continue
                linhas.append({
                    "pagina": pnum,
                    "tombo": r[0].strip(),
                    "unidade": limpa(r[1]),
                    "subunidade": limpa(r[2]),
                    "especificacao": limpa(r[3]),
                    "estado": limpa(r[4]),
                    "valor": valor(r[5]),
                })

# ------------------------------------------------------------------ categorias
REGRAS = [
    ("Semovente - Equino", r"^EQUINO"),
    ("Armamento - Pistola", r"^PISTOLA"),
    ("Armamento - Fuzil/Carabina", r"^(FUZIL|CARABINA|FAMAE|CTT?\.40)"),
    ("Armamento - Espingarda", r"^ESPINGARDA"),
    ("Armamento - Submetralhadora", r"^SUBMETRALHADORA"),
    ("Armamento - Arma de incapacitação", r"^SPARK"),
    ("Proteção balística", r"^(COLETE|ESCUDO BAL)"),
    ("Viatura / Motocicleta", r"(PLACA:|^MP ?\d)"),
    ("Máquinas e implementos agrícolas", r"^(TL - 75|RETRO ESCAV|ROCADEIRA|ROÇADEIRA|ARADO|PLAINA|CONCHA|RISCADOR|CORTADOR DE GRAMA)"),
    ("Informática", r"^(MICROCOMPUTADOR|DESKTOP|MONITOR|ESTABILIZADOR|PROJETOR|PORTA CPU)"),
    ("Climatização", r"^(AR[ -]CONDICIONADO|CENTRAL DE AR|UNIDADE (CONDENSADORA|EVAPORADORA))"),
    ("Eletrodomésticos e eletrônicos", r"^(TV|TELEVIS|BEBEDOURO|REFRIGERADOR|BOTIJ)"),
    ("Material de academia", r"^(CANELEIRA|HALTER|KIT (FAIXA|MINI)|OVERBALL|DISCO DE EQUIL|ANEL DE PILATES|TATAME|BLOCO E\.V\.A|BOLA |ROLO DE ESPUMA|CAMA EL)"),
    ("Equitação / selaria", r"^(MASCARA HIPICA|APOIO DE CELA|CELA ANTIGA|CABEÇADA|CAPACETE POMON|APOIO DE MANEQUIN)"),
    ("Ferramentas / oficina", r"^(BIGORNA|TORNO|ESMERIL)"),
    ("Material histórico / decorativo", r"^(ESPADA|GALERIA|QUADRO (DECORATIVO|DOURADO|GRANDE|RETANGULAR)|QUADROS|PORTA RETRATOS|POSTER|FLÂMULA)"),
]


def categoria(esp):
    e = esp.upper()
    for nome, rx in REGRAS:
        if re.search(rx, e):
            return nome
    return "Mobiliário e material de escritório"


# ------------------------------------------------------------------ detalhes
def serie(esp):
    m = re.search(r"N[º°]?\s*(?:DE\s*)?S[ÉE]RIE:?\s*([A-Z0-9./-]+)", esp, re.I)
    if not m:
        m = re.search(r"N[º°]\s*([A-Z]{2}\d+)", esp)
    if not m:
        m = re.search(r"CAL\. 12 MAGTECH, N[º°] (\d+)", esp)
    if not m:
        m = re.search(r"(ANI\d+)", esp)
    return m.group(1).rstrip(".-") if m else ""


def det_equino(esp):
    d = {}
    m = re.search(r"NOME ([^,]+?)(?:,|$)", esp)
    d["nome"] = m.group(1).strip() if m else ""
    m = re.search(r"RAÇA ([A-ZÇÃÉÍ]+)", esp)
    d["raca"] = ("MESTIÇO" if m and m.group(1).startswith("MESTI") else (m.group(1) if m else ""))
    d["sexo"] = "FEMEA" if "FÊMEA" in esp else ("MACHO" if "MACHO" in esp else "")
    m = re.search(r"PELAGEM ([^,]+)", esp)
    d["pelagem"] = m.group(1).strip() if m else ""
    m = re.search(r"NASCIDO EM (\d{2}/\d{2}/\d{4}|\d{4})", esp)
    if m:
        n = m.group(1)
        d["nascimento"] = n
        d["anoNascimento"] = int(n[-4:])
    m = re.search(r"RG (\d+)", esp)
    d["rg"] = m.group(1) if m else ""
    return d


def det_arma(esp):
    d = {"numeroSerie": serie(esp)}
    e = esp.upper()
    for marca in ["SIG SAUER", "TAURUS", "IMBEL", "CBC", "MAGTECH", "BENELLI", "FAMAE", "RADICAL FIRE ARMS", "IWI", "SPARK"]:
        if marca in e or (marca == "IWI" and "I.W.I" in e):
            d["marca"] = "IMBEL" if marca == "FAMAE" and "CT.40" in e else marca
            break
    if "FAMAE" in e:
        d["marca"] = "FAMAE"
    if "CTT.40" in e:
        d["marca"] = "TAURUS"
    for rx, cal in [(r"40S&W|\.40|CT\.40|CTT\.40", ".40 S&W"), (r"9MM", "9mm"), (r"CAL\.? 12", "12"),
                    (r"5[,.]56|5\.5X", "5,56x45mm"), (r"M968|M964", "7,62x51mm")]:
        if re.search(rx, e):
            d["calibre"] = cal
            break
    if "BENELLI" in e and "calibre" not in d:
        d["calibre"] = "12"
    if re.match(r"^ESPINGARDA CBC", e):
        d["calibre"] = "12"
    m = re.search(r"(P320|PT ?100|PT ?840|M3-A1|M968|IA2|ARAD|SMT \.40|586|SPARK 2\.0|CTT?\.40)", e)
    d["modelo"] = m.group(1) if m else ""
    return d


def det_viatura(esp):
    d = {}
    m = re.search(r"PLACA:\s*([A-Z]{3}[\s-]?\d[A-Z0-9]\d{2})", esp)
    d["placa"] = m.group(1).replace(" ", "").replace("-", "") if m else ""
    m = re.search(r"ANO:\s*([\d/]+)", esp)
    d["ano"] = m.group(1) if m else ""
    m = re.search(r"(CAV ?- ?\d+|TA-\d+|RPM - \d+|COD\d+)", esp)
    d["prefixo"] = re.sub(r"\s", "", m.group(1)) if m else ""
    d["descaracterizada"] = "DESCARACTERIZADA" in esp
    m = re.match(r"^(?:MP ?\d+ (?:MODELO: )?)?(.+?)\s+ANO", esp)
    d["modelo"] = m.group(1).strip() if m else ""
    return d


def det_colete(esp):
    d = {"numeroSerie": serie(esp)}
    m = re.search(r"COLETE (\w+)", esp)
    d["marca"] = m.group(1) if m else ""
    m = re.search(r"GÊNERO:\s*([MF])", esp)
    d["genero"] = m.group(1) if m else ""
    m = re.search(r"TAM:\s*([PMG]+)", esp)
    d["tamanho"] = m.group(1) if m else ""
    return d


for l in linhas:
    l["categoria"] = categoria(l["especificacao"])
    c = l["categoria"]
    if c.startswith("Semovente"):
        l["detalhes"] = det_equino(l["especificacao"])
    elif c.startswith("Armamento"):
        l["detalhes"] = det_arma(l["especificacao"])
    elif c == "Viatura / Motocicleta":
        l["detalhes"] = det_viatura(l["especificacao"])
    elif l["especificacao"].startswith("COLETE"):
        l["detalhes"] = det_colete(l["especificacao"])
    else:
        s = serie(l["especificacao"])
        l["detalhes"] = {"numeroSerie": s} if s else {}
    l["nome"] = (l["detalhes"].get("nome") and f"EQUINO {l['detalhes']['nome']}") or \
        re.split(r"\s+(?:N[º°]|-\s*N[º°]|ANO:|N° DE)", l["especificacao"])[0][:80].strip(" -")
    l["alertas"] = []

# ------------------------------------------------------------------ verificações
por_tombo = defaultdict(list)
por_serie = defaultdict(list)
for l in linhas:
    por_tombo[l["tombo"]].append(l)
    s = l["detalhes"].get("numeroSerie")
    if s:
        por_serie[s.upper()].append(l)

for t, ls in por_tombo.items():
    if len(ls) > 1:
        for l in ls:
            l["alertas"].append(f"Tombo repetido ({len(ls)}x)")
for s, ls in por_serie.items():
    if len(ls) > 1:
        tombos = ", ".join(x["tombo"] for x in ls)
        for l in ls:
            l["alertas"].append(f"Nº de série {s} repetido nos tombos {tombos}")

for l in linhas:
    e = l["especificacao"]
    if len(l["tombo"]) > 6:
        l["alertas"].append("Tombo com 7 dígitos (conferir digitação)")
    if l["unidade"] != "RPMONT":
        l["alertas"].append(f"Unidade escrita diferente: '{l['unidade']}'")
    if "5.5X 45" in e:
        l["alertas"].append("Modelo diz 5.5x45; o calibre correto é 5,56x45 (a própria descrição confirma)")
    if "PISTOLA SIG SAUER PISTOLA SIG SAUER" in e:
        l["nome"] = l["nome"].replace("PISTOLA SIG SAUER PISTOLA SIG SAUER", "PISTOLA SIG SAUER")
    if l["categoria"].startswith(("Armamento", "Proteção")) and "COLETE" in e and not l["detalhes"].get("numeroSerie"):
        l["alertas"].append("Sem nº de série")
    if l["categoria"].startswith("Armamento") and not l["detalhes"].get("numeroSerie"):
        l["alertas"].append("Sem nº de série")
    if "TOMBO:" in e:
        l["alertas"].append("Descrição cita outro tombo (" + re.search(r"TOMBO:\s*(\S+)", e).group(1) + ")")
    if l["valor"] <= 100 and l["categoria"] == "Viatura / Motocicleta":
        l["alertas"].append(f"Valor de R$ {l['valor']:.2f} para viatura (conferir)")
    sn = l["detalhes"].get("numeroSerie", "")
    if re.search(r"\.\d+$", sn) and "OC" not in sn:
        l["alertas"].append("Nº de série com ponto (pode estar incompleto)")

# ------------------------------------------------------------------ cruzamento com a cavalhada
cav = json.load(open(CAVALHADA, encoding="utf-8"))


def chave_nome(n):
    n = norm(n)
    n = re.sub(r"\bMOURA BRASIL\b", "MB", n)
    n = n.replace("'", "").replace("’", "").replace("(", " ").replace(")", " ")
    n = re.sub(r"\bDARC\b", "DARK", n)
    n = re.sub(r"\b(MB|FK|SL|CRATO)\b", " ", n)
    return re.sub(r"\s+", " ", n).strip()


cav_por_nome = defaultdict(list)
cav_por_numero = {}
for c in cav:
    cav_por_nome[chave_nome(c["nome"])].append(c)
    cav_por_numero[re.sub(r"\D", "", c["registro"]).lstrip("0")] = c

cruzamento = []
equinos_inv = [l for l in linhas if l["categoria"].startswith("Semovente")]
usados = set()
for l in equinos_inv:
    d = l["detalhes"]
    k = chave_nome(d["nome"])
    # 1º pelo RG (= número do registro EG/CV), 2º pelo nome
    por_rg = cav_por_numero.get(d.get("rg", ""))
    cands = [por_rg] if por_rg else cav_por_nome.get(k, [])
    cands = list({c["registro"]: c for c in cands}.values())
    linha = {"tombo": l["tombo"], "nome_inventario": d["nome"], "registro_cavalhada": "", "nome_cavalhada": "",
             "documento_carga_atual": "", "categoria_cavalhada": "", "situacao": "", "diferencas": ""}
    if len(cands) == 1:
        c = cands[0]
        usados.add(c["registro"])
        linha.update(registro_cavalhada=c["registro"], nome_cavalhada=c["nome"],
                     documento_carga_atual=c.get("documentoCarga", ""), categoria_cavalhada=c.get("categoria", ""))
        dif = []
        if d.get("sexo") and d["sexo"] != c.get("sexo"):
            dif.append(f"sexo {d['sexo']} x {c.get('sexo')}")
        if d.get("anoNascimento") and d["anoNascimento"] != c.get("anoNascimento"):
            dif.append(f"nascimento {d['anoNascimento']} x {c.get('anoNascimento')}")
        if d.get("pelagem") and norm(d["pelagem"]).replace("CASTANHO", "CASTANHA") != norm(c.get("pelagem", "")):
            dif.append(f"pelagem {d['pelagem']} x {c.get('pelagem')}")
        linha["diferencas"] = "; ".join(dif)
        doc = c.get("documentoCarga", "")
        num = re.search(r"TOMBO Nº 0*(\d+)", doc)
        if num and num.group(1) == l["tombo"]:
            linha["situacao"] = "OK - tombo já cadastrado"
        elif num:
            linha["situacao"] = f"TOMBO DIFERENTE (cavalhada tem {num.group(1)})"
        else:
            linha["situacao"] = "Atualizar: cavalhada sem tombo (" + (doc or "sem documento") + ")"
        if c.get("categoria") == "BAIXADO":
            linha["situacao"] += " | animal BAIXADO na cavalhada, mas ainda está no inventário"
    elif len(cands) > 1:
        linha["situacao"] = "Mais de um animal com esse nome: conferir: " + ", ".join(c["registro"] for c in cands)
    else:
        linha["situacao"] = "NÃO ENCONTRADO na relação da cavalhada"
    if linha["situacao"].startswith(("TOMBO DIF", "NÃO", "Mais")) or "BAIXADO" in linha["situacao"] or linha["diferencas"]:
        l["alertas"].append("Cavalhada: " + linha["situacao"] + (f" ({linha['diferencas']})" if linha["diferencas"] else ""))
    cruzamento.append(linha)

# animais da cavalhada com TOMBO que não aparecem no inventário
tombos_inv = {l["tombo"] for l in linhas}
for c in cav:
    num = re.search(r"TOMBO Nº 0*(\d+)", c.get("documentoCarga", ""))
    if c["registro"] in usados:
        continue
    if num or c.get("situacaoCarga") in ("CARGA_TOMBO", "CARGA_BCG"):
        cruzamento.append({"tombo": num.group(1) if num else "", "nome_inventario": "",
                           "registro_cavalhada": c["registro"], "nome_cavalhada": c["nome"],
                           "documento_carga_atual": c.get("documentoCarga", ""),
                           "categoria_cavalhada": c.get("categoria", ""),
                           "situacao": "Em carga na cavalhada, mas NÃO está no inventário"
                           + (" (tombo existe no inventário com outro bem)" if num and num.group(1) in tombos_inv else ""),
                           "diferencas": ""})

# ------------------------------------------------------------------ saída
for l in linhas:
    l["alertas"] = " | ".join(dict.fromkeys(l["alertas"]))

CAMPOS = ["tombo", "categoria", "nome", "especificacao", "unidade", "subunidade", "estado", "valor",
          "numeroSerie", "marca", "modelo", "calibre", "placa", "prefixo", "ano", "genero", "tamanho",
          "nomeEquino", "raca", "sexo", "pelagem", "nascimento", "rg", "alertas", "pagina"]


def plano(l):
    d = l["detalhes"]
    return {
        "tombo": l["tombo"], "categoria": l["categoria"], "nome": l["nome"], "especificacao": l["especificacao"],
        "unidade": l["unidade"], "subunidade": l["subunidade"], "estado": l["estado"], "valor": l["valor"],
        "numeroSerie": d.get("numeroSerie", ""), "marca": d.get("marca", ""), "modelo": d.get("modelo", ""),
        "calibre": d.get("calibre", ""), "placa": d.get("placa", ""), "prefixo": d.get("prefixo", ""),
        "ano": d.get("ano", ""), "genero": d.get("genero", ""), "tamanho": d.get("tamanho", ""),
        "nomeEquino": d.get("nome", ""), "raca": d.get("raca", ""), "sexo": d.get("sexo", ""),
        "pelagem": d.get("pelagem", ""), "nascimento": d.get("nascimento", ""), "rg": d.get("rg", ""),
        "alertas": l["alertas"], "pagina": l["pagina"],
    }


with open(f"{OUT}/inventario_rpmont_2026.csv", "w", newline="", encoding="utf-8-sig") as f:
    w = csv.DictWriter(f, fieldnames=CAMPOS, delimiter=";")
    w.writeheader()
    for l in linhas:
        r = plano(l)
        r["valor"] = f"{l['valor']:.2f}".replace(".", ",")
        w.writerow(r)

json.dump({"anoExercicio": ANO_EXERCICIO, "fonte": "INVENTÁRIO 2027 - 5ºBPCHOQUE-RPMONT (23/11/2026)",
           "itens": [{k: v for k, v in l.items() if k != "pagina"} for l in linhas]},
          open(f"{OUT}/inventario_rpmont_2026.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)

# XLSX para revisão
wb = Workbook()
ws = wb.active
ws.title = "Inventário"
amarelo = PatternFill("solid", fgColor="FFF2CC")
ws.append(CAMPOS)
for c in ws[1]:
    c.font = Font(bold=True)
for l in linhas:
    ws.append([plano(l)[k] for k in CAMPOS])
    if l["alertas"]:
        for c in ws[ws.max_row]:
            c.fill = amarelo
for row in ws.iter_rows(min_row=2, min_col=8, max_col=8):
    for c in row:
        c.number_format = '"R$" #,##0.00'
ws.freeze_panes = "B2"
ws.auto_filter.ref = ws.dimensions
larg = {"tombo": 9, "categoria": 30, "nome": 34, "especificacao": 60, "alertas": 60}
for i, k in enumerate(CAMPOS, 1):
    ws.column_dimensions[get_column_letter(i)].width = larg.get(k, 13)

ws2 = wb.create_sheet("Pendências")
ws2.append(["tombo", "categoria", "nome", "alertas"])
for c in ws2[1]:
    c.font = Font(bold=True)
for l in linhas:
    if l["alertas"]:
        ws2.append([l["tombo"], l["categoria"], l["nome"], l["alertas"]])
ws2.column_dimensions["B"].width = 30
ws2.column_dimensions["C"].width = 40
ws2.column_dimensions["D"].width = 110

ws3 = wb.create_sheet("Cruzamento cavalhada")
cc = ["tombo", "nome_inventario", "registro_cavalhada", "nome_cavalhada", "documento_carga_atual",
      "categoria_cavalhada", "situacao", "diferencas"]
ws3.append(cc)
for c in ws3[1]:
    c.font = Font(bold=True)
for r in cruzamento:
    ws3.append([r[k] for k in cc])
    if not r["situacao"].startswith("OK"):
        for c in ws3[ws3.max_row]:
            c.fill = amarelo
for col, w_ in zip("ABCDEFGH", [9, 26, 12, 26, 22, 20, 60, 50]):
    ws3.column_dimensions[col].width = w_

ws4 = wb.create_sheet("Resumo")
ws4.append(["categoria", "quantidade", "valor total"])
for c in ws4[1]:
    c.font = Font(bold=True)
q, v = Counter(), Counter()
for l in linhas:
    q[l["categoria"]] += 1
    v[l["categoria"]] += l["valor"]
for k, n in q.most_common():
    ws4.append([k, n, round(v[k], 2)])
ws4.append(["TOTAL", len(linhas), round(sum(v.values()), 2)])
ws4[ws4.max_row][0].font = Font(bold=True)
for row in ws4.iter_rows(min_row=2, min_col=3, max_col=3):
    for c in row:
        c.number_format = '"R$" #,##0.00'
ws4.column_dimensions["A"].width = 36
ws4.column_dimensions["C"].width = 18
wb.move_sheet("Resumo", offset=-3)
wb.save(f"{OUT}/inventario_rpmont_2026_revisao.xlsx")

json.dump(cruzamento, open(f"{OUT}/cruzamento_cavalhada.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print("itens:", len(linhas), "| valor total:", round(sum(l["valor"] for l in linhas), 2))
for k, n in q.most_common():
    print(f"  {n:4d}  {k}")
print("com alertas:", sum(1 for l in linhas if l["alertas"]))
print("cruzamento:", Counter(r["situacao"].split(" (")[0].split(":")[0] for r in cruzamento))
