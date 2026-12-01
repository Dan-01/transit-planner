"""Tests use synthetic planets placed at known times/positions (no network)."""
import sys, pathlib; sys.path.insert(0, str(pathlib.Path(__file__).parent.parent / "reference"))
import csv
import datetime as dt

import astropy.units as u
import numpy as np
import pytest
from astropy.coordinates import EarthLocation, SkyCoord
from astropy.time import Time

from cnp.catalog import COLUMNS, load_catalog
from cnp.config import load_config
from cnp.ephemeris import bjd_tdb_to_utc, propagated_sigma_days
from cnp.observability import horizon_limit
from cnp.planner import plan_night
from cnp.scoring import timing_value

NIGHT = dt.date(2026, 12, 5)
LAT, LON = 51.5, -0.1


@pytest.fixture
def cfg(tmp_path):
    p = tmp_path / "config.yaml"
    p.write_text(f"site: {{latitude: {LAT}, longitude: {LON}}}\n")
    return load_config(p)


def loc():
    return EarthLocation(lat=LAT * u.deg, lon=LON * u.deg, height=50 * u.m)


def ra_on_meridian(t_utc: Time) -> float:
    return t_utc.sidereal_time("apparent", longitude=LON * u.deg).deg


def planet_row(name, ra, dec, tc_utc: Time, period=3.0, dur_h=2.0, depth_pct=1.5,
               vmag=11.0, t0_err=0.0005, per_err=0.000001):
    # Put the reference epoch 100 orbits earlier so uncertainty propagation is exercised.
    t0 = tc_utc.tdb.jd - 100 * period
    return {"pl_name": name, "hostname": name[:-2], "ra": ra, "dec": dec, "sy_vmag": vmag,
            "pl_orbper": period, "pl_orbpererr1": per_err, "pl_orbpererr2": -per_err,
            "pl_tranmid": t0, "pl_tranmiderr1": t0_err, "pl_tranmiderr2": -t0_err,
            "pl_trandur": dur_h, "pl_trandep": depth_pct, "pl_ratror": "", "pl_rade": "",
            "st_rad": ""}


def write_csv(path, rows):
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)


def utc(h, m=0, day=NIGHT):
    return Time(dt.datetime(day.year, day.month, day.day, h, m, tzinfo=dt.timezone.utc))


# ---------------------------------------------------------------- unit tests

def test_sigma_propagation():
    assert propagated_sigma_days(0.001, 0.0, 500) == pytest.approx(0.001)
    assert propagated_sigma_days(0.0, 0.0001, 100) == pytest.approx(0.01)
    assert propagated_sigma_days(0.003, 0.0004, 10) == pytest.approx(0.005)


def test_bjd_conversion_within_barycentric_range():
    coord = SkyCoord(90 * u.deg, 50 * u.deg)
    t = utc(22)
    out = bjd_tdb_to_utc(t.tdb.jd, coord, loc())
    diff_min = abs((out - t).to(u.min).value)
    assert 0.5 < diff_min < 10.0  # TDB-UTC (~1.2 min) ± barycentric (≤ 8.3 min)


def test_horizon_mask_wraps(cfg):
    cfg["horizon"]["min_altitude_deg"] = 0
    cfg["horizon"]["mask"] = [[350, 20], [10, 40]]
    lim = horizon_limit(np.array([0.0, 350.0, 10.0]), cfg)
    assert lim[0] == pytest.approx(30.0)
    assert lim[1] == pytest.approx(20.0) and lim[2] == pytest.approx(40.0)


def test_timing_value_monotonic():
    vals = [timing_value(s) for s in (0.0, 1 / 12, 0.25, 1.0)]
    assert vals[0] == 0.25 and vals[1] == pytest.approx(1.0)
    assert vals == sorted(vals)


def test_loader_skips_missing_uncertainty(tmp_path):
    row = planet_row("X-1 b", 10, 50, utc(22))
    row["pl_tranmiderr1"] = row["pl_tranmiderr2"] = ""
    write_csv(tmp_path / "c.csv", [row, planet_row("Y-1 b", 10, 50, utc(22))])
    planets, skipped = load_catalog(tmp_path / "c.csv")
    assert [p.name for p in planets] == ["Y-1 b"]
    assert "missing ephemeris uncertainties" in skipped[0]


# ---------------------------------------------------------- integration tests

def test_night_plan_constraints(cfg, tmp_path):
    rows = [
        # Good: transit at 22:00, star crosses meridian at 01:00 -> window ends before meridian
        planet_row("GOOD-1 b", ra_on_meridian(utc(1, day=NIGHT + dt.timedelta(days=1))), 50, utc(22)),
        # Flip conflict: star crosses meridian right at mid-transit
        planet_row("FLIP-1 b", ra_on_meridian(utc(22)), 50, utc(22)),
        # Never above 40 deg from lat 51.5
        planet_row("SOUTH-1 b", ra_on_meridian(utc(22)), -30, utc(22)),
        # Too shallow for a 150 mm
        planet_row("SHALLOW-1 b", ra_on_meridian(utc(2, day=NIGHT + dt.timedelta(days=1))), 50,
                   utc(22), depth_pct=0.02),
        # Stale ephemeris: big period error -> high staleness, should outrank GOOD
        planet_row("STALE-1 b", ra_on_meridian(utc(2, day=NIGHT + dt.timedelta(days=1))), 55,
                   utc(23), per_err=0.0002),
    ]
    write_csv(tmp_path / "c.csv", rows)
    planets, _ = load_catalog(tmp_path / "c.csv")
    plan = plan_night(planets, NIGHT, cfg)
    names = [e.planet.name for e in plan.events]
    assert "GOOD-1 b" in names
    assert "STALE-1 b" in names
    assert "FLIP-1 b" not in names
    assert plan.rejected["meridian flip inside transit"] == 1
    assert plan.rejected["never high enough"] == 1
    assert plan.rejected["SNR too low"] == 1

    good = next(e for e in plan.events if e.planet.name == "GOOD-1 b")
    stale = next(e for e in plan.events if e.planet.name == "STALE-1 b")
    assert abs((good.pred.tc_utc - utc(22)).to(u.min).value) < 10
    assert good.flip.status == "none"
    assert good.pre_baseline_min == good.post_baseline_min == 60
    assert stale.pred.staleness > good.pred.staleness
    assert stale.score > good.score
    # overlapping windows -> greedy plan keeps only the better one
    assert [e.planet.name for e in plan.schedule] == ["STALE-1 b"]


def test_flip_scheduled_in_baseline(cfg, tmp_path):
    # 2h transit at 22:00 -> ingress 21:00. Meridian ~20:15-20:20 (J2000 vs date) so the whole possible flip span
    # (20:25-20:35, +5 min to flip) ends before the ingress-15 min guard.
    rows = [planet_row("BASE-1 b", ra_on_meridian(utc(20, 15)), 50, utc(22), t0_err=0.00005)]
    write_csv(tmp_path / "c.csv", rows)
    planets, _ = load_catalog(tmp_path / "c.csv")
    plan = plan_night(planets, NIGHT, cfg)
    assert len(plan.events) == 1
    ev = plan.events[0]
    assert ev.flip.status == "in_baseline"
    assert ev.flip.flip_utc < ev.pred.ingress
    assert "meridian flip in baseline" in ev.warnings


def test_daytime_transit_not_predicted(cfg, tmp_path):
    rows = [planet_row("DAY-1 b", 0, 50, utc(12, 30), period=10.0)]
    write_csv(tmp_path / "c.csv", rows)
    planets, _ = load_catalog(tmp_path / "c.csv")
    plan = plan_night(planets, NIGHT, cfg)
    assert plan.events == []
