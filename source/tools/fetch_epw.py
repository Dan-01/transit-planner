"""Fetch Exoplanet Watch results and write a slim epw.json (repo root) for the app's mirror.
Keeps name, host, observation count and the fitted ephemeris; drops per-observation detail (~4 MB → ~60 KB)."""
import json, sys, urllib.request
from pathlib import Path

URL = "https://epw.ipac.caltech.edu/results/datasets/exoplanet_watch_results.json"
j = json.loads(urllib.request.urlopen(URL, timeout=180).read().decode())
targets = j.get("targets") or []
if len(targets) < 50:
    sys.exit(f"Unexpected response ({len(targets)} targets) – not overwriting epw.json")
slim = {"timestamp": j.get("timestamp"), "source": URL, "targets": [
    {"name": t.get("name"), "host": t.get("host"), "observation_count": t.get("observation_count"),
     "ephemeris": {k: (t.get("ephemeris") or {}).get(k) for k in ("Tc", "Tc_err", "Period", "Period_err")}}
    for t in targets]}
out = Path(__file__).resolve().parents[2] / "epw.json"
out.write_text(json.dumps(slim, separators=(",", ":")))
print(f"wrote {len(targets)} targets to {out}")
