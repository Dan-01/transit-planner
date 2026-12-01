"""Noise model and value scoring.

The noise model is deliberately simple and should be calibrated against your
first real light curves (set photometry.ref_ppt_per_min / noise_floor_ppt_per_min).
"""
from __future__ import annotations

import math


def scintillation_ppt_per_min(aperture_cm: float, airmass: float, elevation_m: float) -> float:
    """Young (1967) scintillation with the common 1.5x empirical correction
    (Osborn et al. 2015), for 60 s of integration."""
    sigma = (1.5 * 0.09 * aperture_cm ** (-2.0 / 3.0) * airmass ** 1.75
             * math.exp(-elevation_m / 8000.0) / math.sqrt(2 * 60.0))
    return sigma * 1000.0


def noise_ppt_per_min(vmag: float, airmass: float, cfg: dict) -> float:
    p = cfg["photometry"]
    photon = p["ref_ppt_per_min"] * 10 ** (0.2 * (vmag - p["ref_vmag"]))
    scint = scintillation_ppt_per_min(p["aperture_cm"], airmass, cfg["site"]["elevation_m"])
    floor = p["noise_floor_ppt_per_min"]
    return math.sqrt(photon ** 2 + scint ** 2 + floor ** 2)


def transit_snr(depth_ppt: float, duration_min: float, noise_per_min: float) -> float:
    return depth_ppt / noise_per_min * math.sqrt(duration_min)


def timing_value(staleness: float) -> float:
    """How much a new timing is worth. 1.0 at ExoClock's target (sigma = T14/12),
    rising slowly for staler ephemerides; floored so well-known planets keep some value."""
    return max(0.25, math.log2(1 + 12 * staleness))


def score(staleness: float, snr: float, pre_min: float, post_min: float,
          moon_up: bool, moon_illum: float, cfg: dict) -> dict:
    ideal = cfg["transit"]["baseline_ideal_min"]
    tv = timing_value(staleness)
    quality = min(snr / 40.0, 1.0)
    baseline = 0.5 + 0.5 * min(min(pre_min, post_min) / ideal, 1.0)
    moon = 1.0 - (0.3 * moon_illum if moon_up else 0.0)
    total = 100.0 * tv * quality * baseline * moon
    return {"score": round(total, 1), "timing_value": round(tv, 2),
            "quality": round(quality, 2), "baseline_factor": round(baseline, 2),
            "moon_factor": round(moon, 2)}
