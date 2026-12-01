"""Transiting-planet catalogue: fetch from the NASA Exoplanet Archive and load."""
from __future__ import annotations

import csv
import io
import math
import time
from dataclasses import dataclass
from pathlib import Path

TAP_URL = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"

COLUMNS = [
    "pl_name", "hostname", "ra", "dec", "sy_vmag",
    "pl_orbper", "pl_orbpererr1", "pl_orbpererr2",
    "pl_tranmid", "pl_tranmiderr1", "pl_tranmiderr2",
    "pl_trandur", "pl_trandep", "pl_ratror", "pl_rade", "st_rad", "pl_imppar",
]


def build_query(min_dec: float) -> str:
    return (
        f"select {', '.join(COLUMNS)} from pscomppars "
        f"where tran_flag = 1 and pl_tranmid is not null and pl_orbper is not null "
        f"and dec > {min_dec:.1f}"
    )


def fetch_catalog(dest: str | Path, latitude: float, min_altitude: float, timeout: int = 120) -> int:
    """Download all transiting planets that can reach `min_altitude` from `latitude`.

    Max altitude of a star = 90 - |lat - dec|, so we need dec > lat - (90 - min_alt).
    """
    import requests  # local import so offline use of the planner needs no network libs

    min_dec = latitude - (90.0 - min_altitude)
    resp = requests.get(TAP_URL, params={"query": build_query(min_dec), "format": "csv"},
                        timeout=timeout)
    resp.raise_for_status()
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(resp.text)
    return sum(1 for _ in csv.DictReader(io.StringIO(resp.text)))


def catalog_age_days(path: str | Path) -> float | None:
    p = Path(path)
    if not p.exists():
        return None
    return (time.time() - p.stat().st_mtime) / 86400.0


@dataclass
class Planet:
    name: str
    host: str
    ra: float              # deg
    dec: float             # deg
    vmag: float | None
    period: float          # days
    period_err: float      # days (1 sigma, symmetric)
    t0_bjd: float          # BJD_TDB mid-transit reference epoch
    t0_err: float          # days
    duration_h: float      # T14, hours
    depth_ppt: float | None


def _f(row: dict, key: str) -> float | None:
    v = (row.get(key) or "").strip()
    if v == "":
        return None
    try:
        x = float(v)
    except ValueError:
        return None
    return None if math.isnan(x) else x


def _sym_err(e1: float | None, e2: float | None) -> float | None:
    vals = [abs(e) for e in (e1, e2) if e is not None]
    return max(vals) if vals else None


def _depth_ppt(row: dict) -> float | None:
    dep = _f(row, "pl_trandep")          # percent in pscomppars
    if dep is not None and dep > 0:
        return dep * 10.0
    k = _f(row, "pl_ratror")
    if k is None:
        rp, rs = _f(row, "pl_rade"), _f(row, "st_rad")
        if rp and rs:
            k = (rp * 6371.0) / (rs * 695700.0)
    return (k * k * 1000.0) if k else None


def load_catalog(path: str | Path) -> tuple[list[Planet], list[str]]:
    """Load the CSV. Returns (planets, skipped_reasons)."""
    planets: list[Planet] = []
    skipped: list[str] = []
    with open(path, newline="") as fh:
        for row in csv.DictReader(fh):
            name = row.get("pl_name", "?")
            ra, dec = _f(row, "ra"), _f(row, "dec")
            per, t0, dur = _f(row, "pl_orbper"), _f(row, "pl_tranmid"), _f(row, "pl_trandur")
            per_err = _sym_err(_f(row, "pl_orbpererr1"), _f(row, "pl_orbpererr2"))
            t0_err = _sym_err(_f(row, "pl_tranmiderr1"), _f(row, "pl_tranmiderr2"))
            if None in (ra, dec, per, t0, dur):
                skipped.append(f"{name}: missing ephemeris/coords/duration")
                continue
            if per_err is None or t0_err is None:
                skipped.append(f"{name}: missing ephemeris uncertainties")
                continue
            planets.append(Planet(
                name=name, host=row.get("hostname", ""), ra=ra, dec=dec,
                vmag=_f(row, "sy_vmag"), period=per, period_err=per_err,
                t0_bjd=t0, t0_err=t0_err, duration_h=dur, depth_ppt=_depth_ppt(row),
            ))
    return planets, skipped
