"""Configuration loading with defaults."""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import yaml

DEFAULTS: dict[str, Any] = {
    "site": {"name": "Garden", "latitude": None, "longitude": None,
             "elevation_m": 50, "timezone": "Europe/London"},
    "horizon": {"min_altitude_deg": 40, "mask": []},
    "night": {"sun_max_altitude_deg": -12, "sample_minutes": 2},
    "transit": {"baseline_ideal_min": 60, "baseline_min_min": 30, "flip_guard_min": 15},
    "mount": {"flip_minutes_after_meridian_min": 5,
              "flip_minutes_after_meridian_max": 15,
              "flip_duration_min": 5},
    "moon": {"min_separation_deg": 30},
    "photometry": {"aperture_cm": 15, "ref_vmag": 11.0, "ref_ppt_per_min": 2.0,
                   "noise_floor_ppt_per_min": 0.8, "min_transit_snr": 15,
                   "vmag_bright_limit": 7.0, "vmag_faint_limit": 14.0},
    "catalog": {"path": "data/transiting_planets.csv", "max_age_days": 7},
    "output": {"top_n": 10},
}


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(path: str | Path | None) -> dict[str, Any]:
    user: dict = {}
    if path:
        p = Path(path)
        if not p.exists():
            raise FileNotFoundError(f"Config not found: {p}. Copy config.example.yaml to config.yaml.")
        user = yaml.safe_load(p.read_text()) or {}
    cfg = _merge(DEFAULTS, user)
    site = cfg["site"]
    if site["latitude"] is None or site["longitude"] is None:
        raise ValueError("site.latitude and site.longitude must be set in config.yaml")
    return cfg
