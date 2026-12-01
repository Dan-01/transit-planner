"""Generate astropy-based reference data for the JS core parity tests.

Writes test/ref/: synthetic.csv, astro.json (Sun/Moon/star positions, BJD->UTC),
plan_<date>.json (full Python planner output). Requires astropy + the reference/cnp package.
"""
import csv, json, sys, warnings
from pathlib import Path
import numpy as np
warnings.filterwarnings("ignore")
HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "reference"))
import astropy.units as u
from astropy.coordinates import AltAz, EarthLocation, SkyCoord, get_body, get_sun
from astropy.time import Time
from cnp.catalog import COLUMNS, load_catalog
from cnp.config import load_config
from cnp.ephemeris import bjd_tdb_to_utc
from cnp.planner import plan_night
import datetime as dt

OUT = HERE / "ref"; OUT.mkdir(exist_ok=True)
LAT, LON, ELEV = 51.5, -0.1, 50
rng = np.random.default_rng(1)
rows = []
for i in range(1200):
    P = rng.uniform(0.8, 10)
    rows.append({"pl_name": f"SYN-{i} b", "hostname": f"SYN-{i}", "ra": round(rng.uniform(0, 360), 5), "dec": round(rng.uniform(-10, 89), 5),
                 "sy_vmag": round(rng.uniform(8, 15), 2), "pl_orbper": round(P, 7), "pl_orbpererr1": float(f"{10**rng.uniform(-7, -4):.3e}"), "pl_orbpererr2": "",
                 "pl_tranmid": round(2459000 + rng.uniform(0, P), 6), "pl_tranmiderr1": float(f"{10**rng.uniform(-4, -2.5):.3e}"), "pl_tranmiderr2": "",
                 "pl_trandur": round(rng.uniform(1.2, 4), 3), "pl_trandep": round(10**rng.uniform(-1.5, 0.4), 4), "pl_ratror": "", "pl_rade": "", "st_rad": ""})
with open(OUT / "synthetic.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=COLUMNS); w.writeheader(); w.writerows(rows)

loc = EarthLocation(lat=LAT * u.deg, lon=LON * u.deg, height=ELEV * u.m)
times = Time("2026-01-01T00:00:00") + np.linspace(0, 730, 97) * u.day + np.linspace(0, 23, 97) * u.hour
fr = AltAz(obstime=times, location=loc)
sun = get_sun(times).transform_to(fr); moon = get_body("moon", times, loc).transform_to(fr)
stars = [(10.0, 60.0), (200.0, 20.0), (300.0, 45.0), (85.0, 85.0)]
astro = {"lat": LAT, "lon": LON, "jd": list(times.utc.jd), "sun_alt": list(sun.alt.deg), "moon_alt": list(moon.alt.deg), "stars": []}
for ra, dec in stars:
    aa = SkyCoord(ra * u.deg, dec * u.deg).transform_to(fr)
    astro["stars"].append({"ra": ra, "dec": dec, "alt": list(aa.alt.deg), "az": list(aa.az.deg)})
bjd = []
for k, (ra, dec) in enumerate(stars):
    for t in (2461000.3, 2461100.7, 2461200.1, 2461300.9):
        bjd.append({"ra": ra, "dec": dec, "bjd": t, "utc_jd": bjd_tdb_to_utc(t, SkyCoord(ra * u.deg, dec * u.deg), loc).jd})
astro["bjd"] = bjd
(OUT / "astro.json").write_text(json.dumps(astro))

cfgp = OUT / "config.yaml"; cfgp.write_text(f"site: {{latitude: {LAT}, longitude: {LON}, elevation_m: {ELEV}}}\n")
cfg = load_config(cfgp)
planets, _ = load_catalog(OUT / "synthetic.csv")
for d in ("2026-01-15", "2026-06-21", "2026-12-05"):
    plan = plan_night(planets, dt.date.fromisoformat(d), cfg)
    (OUT / f"plan_{d}.json").write_text(json.dumps({
        "dark_start": plan.night.dark_start.jd if plan.night.dark_start else None,
        "dark_end": plan.night.dark_end.jd if plan.night.dark_end else None,
        "events": [e.to_dict() for e in plan.events], "rejected": dict(plan.rejected),
        "schedule": [e.planet.name for e in plan.schedule]}))
    print(d, len(plan.events), "events")
print("reference written to", OUT)
