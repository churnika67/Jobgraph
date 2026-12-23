"""
Builds data/h1b_fy2026.jsonl.gz from the US Department of Labor's public LCA disclosure files.

A Labor Condition Application (LCA) is the first step of an H-1B petition: employers file one for
each role and location they want to hire into. Certified LCAs are a strong public signal of which
employers sponsor, for which kinds of roles, and at what wage level.

Usage (needs openpyxl):
  curl -O https://www.dol.gov/media/LCA_Disclosure_Data_FY2026_Q{1,2,3,4}.xlsx
  python3 scripts/h1b/build.py LCA_Disclosure_Data_FY2026_Q*.xlsx
"""
import gzip, json, re, statistics, sys
from collections import Counter, defaultdict

import openpyxl

FISCAL_YEAR = 2026
OUT = "data/h1b_fy2026.jsonl.gz"
SUFFIX = {"INC", "LLC", "L L C", "CORP", "CORPORATION", "LTD", "LIMITED", "CO", "COMPANY", "LP", "LLP", "PBC", "PC", "PLLC", "INCORPORATED"}

def key(name: str) -> str:
    """Normalizes an employer name: "Stripe, Inc." and "STRIPE, LLC" both become "STRIPE". Mirrored in src/h1b.ts."""
    words = re.sub(r"[^A-Z0-9& ]+", " ", (name or "").upper().replace("&AMP;", "&")).split()
    while words and words[-1] in SUFFIX:
        words.pop()
    return " ".join(words)

# Standard occupation titles grouped into JobGraph's job families.
SOC = [
    ("DATA_AI", r"data scien|statistic|database|business intelligence|computer and information research|operations research|data warehous|mathematic"),
    ("ENGINEERING", r"software|computer programmer|computer systems engineer|computer hardware|web developer|network and computer|information security|computer network architect|computer occupations|electronics engineer|electrical engineer|mechanical engineer|aerospace|robotics"),
    ("DESIGN", r"designer|interface"),
    ("PRODUCT", r"project manage|product manage|computer and information systems managers"),
    ("SALES_MARKETING", r"sales|market research|marketing|advertising"),
    ("OPERATIONS", r"account|financ|management analyst|human resources|logistic|compliance|operations specialist|budget|tax"),
]
def family(soc: str) -> str:
    s = (soc or "").lower()
    for fam, pat in SOC:
        if re.search(pat, s):
            return fam
    return "OTHER"

PER = {"Year": 1, "Hour": 2080, "Month": 12, "Week": 52, "Bi-Weekly": 26}
def yearly(amount, unit):
    try:
        v = float(str(amount).replace("$", "").replace(",", "")) * PER.get(str(unit), 0)
    except ValueError:
        return None
    return v if 15_000 <= v <= 2_000_000 else None

WANT = ["CASE_STATUS", "VISA_CLASS", "EMPLOYER_NAME", "JOB_TITLE", "SOC_TITLE", "WAGE_RATE_OF_PAY_FROM", "WAGE_UNIT_OF_PAY", "PW_WAGE_LEVEL", "TOTAL_WORKER_POSITIONS"]

agg = defaultdict(lambda: {"names": Counter(), "filings": 0, "positions": 0, "entry": 0, "titles": Counter(),
                           "fam": defaultdict(lambda: {"n": 0, "entry": 0, "wages": []})})
for path in sys.argv[1:]:
    ws = openpyxl.load_workbook(path, read_only=True).worksheets[0]
    rows = ws.iter_rows(values_only=True)
    head = [str(h).strip() if h else "" for h in next(rows)]
    ix = {w: head.index(w) for w in WANT}
    for r in rows:
        if r[ix["VISA_CLASS"]] != "H-1B" or r[ix["CASE_STATUS"]] != "Certified":
            continue  # withdrawn and denied applications don't show intent to hire
        k = key(r[ix["EMPLOYER_NAME"]])
        if not k:
            continue
        a = agg[k]
        a["names"][r[ix["EMPLOYER_NAME"]]] += 1
        a["filings"] += 1
        try:
            a["positions"] += int(r[ix["TOTAL_WORKER_POSITIONS"]] or 1)
        except ValueError:
            a["positions"] += 1
        level_one = str(r[ix["PW_WAGE_LEVEL"]]).strip() == "I"
        a["entry"] += level_one
        a["titles"][str(r[ix["JOB_TITLE"]] or "").strip().title()] += 1
        f = a["fam"][family(r[ix["SOC_TITLE"]])]
        f["n"] += 1
        f["entry"] += level_one
        w = yearly(r[ix["WAGE_RATE_OF_PAY_FROM"]], r[ix["WAGE_UNIT_OF_PAY"]])
        if w:
            f["wages"].append(w)
    print(path, len(agg), file=sys.stderr)

with gzip.open(OUT, "wt") as out:
    for k, a in sorted(agg.items()):
        out.write(json.dumps({
            "key": k, "name": a["names"].most_common(1)[0][0].strip(), "fy": FISCAL_YEAR,
            "filings": a["filings"], "positions": a["positions"], "entry": a["entry"],
            "titles": [t for t, _ in a["titles"].most_common(3)],
            "families": {fam: {"n": f["n"], "entry": f["entry"], "medianWage": round(statistics.median(f["wages"])) if f["wages"] else None}
                         for fam, f in a["fam"].items()},
        }, separators=(",", ":")) + "\n")
print(f"wrote {OUT}: {len(agg)} employers", file=sys.stderr)
