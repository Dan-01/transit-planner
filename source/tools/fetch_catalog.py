"""Fetch transiting planets from the NASA Exoplanet Archive into catalog.csv (repo root).
Run weekly by .github/workflows/catalog.yml so the app has a CORS-friendly mirror.
Northern-observer cut: dec > -30 keeps everything reachable above ~30 deg from the UK."""
import csv, io, sys, urllib.parse, urllib.request
from pathlib import Path

COLUMNS = ["pl_name", "hostname", "ra", "dec", "sy_vmag", "pl_orbper", "pl_orbpererr1", "pl_orbpererr2",
           "pl_tranmid", "pl_tranmiderr1", "pl_tranmiderr2", "pl_trandur", "pl_trandep", "pl_ratror", "pl_rade", "st_rad", "pl_imppar"]
MIN_DEC = float(sys.argv[1]) if len(sys.argv) > 1 else -30.0
q = (f"select {', '.join(COLUMNS)} from pscomppars where tran_flag = 1 and pl_tranmid is not null "
     f"and pl_orbper is not null and dec > {MIN_DEC:.1f}")
url = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync?" + urllib.parse.urlencode({"query": q, "format": "csv"})
text = urllib.request.urlopen(url, timeout=180).read().decode()
rows = list(csv.DictReader(io.StringIO(text)))
if len(rows) < 1000 or "pl_tranmid" not in rows[0]:
    sys.exit(f"Unexpected response ({len(rows)} rows) – not overwriting catalog.csv")
out = Path(__file__).resolve().parents[2] / "catalog.csv"
out.write_text(text)
print(f"wrote {len(rows)} planets to {out}")
