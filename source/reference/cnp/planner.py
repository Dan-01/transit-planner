"""Turn the catalogue into a ranked list of observable transits for a night."""
from __future__ import annotations

import datetime as dt
from collections import Counter
from dataclasses import dataclass, field

import astropy.units as u
import numpy as np
from astropy.coordinates import SkyCoord
from astropy.time import Time

from .catalog import Planet
from .ephemeris import TransitPrediction, predict_transits
from .observability import (FlipPlan, NightGrid, build_night, index_of, plan_meridian_flip,
                            site_location, track_target)
from .scoring import noise_ppt_per_min, score, transit_snr

MAX_SIGMA_PAD_MIN = 90  # cap on how far a stale ephemeris widens the protected window


@dataclass
class Event:
    planet: Planet
    pred: TransitPrediction
    obs_start: Time
    obs_end: Time
    pre_baseline_min: float
    post_baseline_min: float
    min_alt: float
    max_airmass: float
    moon_sep_min: float
    moon_up: bool
    moon_illum: float
    flip: FlipPlan
    noise_ppt_per_min: float
    snr: float
    scores: dict
    warnings: list[str] = field(default_factory=list)

    @property
    def score(self) -> float:
        return self.scores["score"]

    def to_dict(self) -> dict:
        p, pr = self.planet, self.pred
        iso = lambda t: t.utc.isot[:19] + "Z" if t is not None else None  # noqa: E731
        return {
            "planet": p.name, "host": p.host, "ra_deg": p.ra, "dec_deg": p.dec, "vmag": p.vmag,
            "depth_ppt": round(p.depth_ppt, 2) if p.depth_ppt else None,
            "epoch": pr.epoch,
            "tc_utc": iso(pr.tc_utc), "ingress_utc": iso(pr.ingress), "egress_utc": iso(pr.egress),
            "tc_sigma_min": round(pr.sigma_min, 1), "duration_min": round(pr.duration_min, 1),
            "staleness": round(pr.staleness, 3),
            "obs_start_utc": iso(self.obs_start), "obs_end_utc": iso(self.obs_end),
            "pre_baseline_min": round(self.pre_baseline_min), "post_baseline_min": round(self.post_baseline_min),
            "min_alt_deg": round(self.min_alt, 1), "max_airmass": round(self.max_airmass, 2),
            "moon_sep_min_deg": round(self.moon_sep_min, 1), "moon_up": self.moon_up,
            "moon_illum": round(self.moon_illum, 2),
            "meridian_flip": {"status": self.flip.status, "flip_utc": iso(self.flip.flip_utc),
                              "meridian_utc": iso(self.flip.meridian_utc), "note": self.flip.note},
            "noise_ppt_per_min": round(self.noise_ppt_per_min, 2), "snr": round(self.snr, 1),
            **self.scores, "warnings": self.warnings,
        }


@dataclass
class NightPlan:
    local_date: dt.date
    night: NightGrid
    events: list[Event]
    rejected: Counter
    schedule: list[Event]       # greedy non-overlapping pick


def _contiguous_usable(usable: np.ndarray, start_idx: int, direction: int, max_steps: int) -> int:
    """Count usable samples walking from start_idx (exclusive) in `direction`."""
    n = 0
    i = start_idx + direction
    while 0 <= i < usable.size and n < max_steps and usable[i]:
        n += 1
        i += direction
    return n


def evaluate(pred: TransitPrediction, night: NightGrid, cfg: dict, location) -> Event | str:
    """Return an Event, or a short rejection reason."""
    p = pred.planet
    tcfg, pcfg = cfg["transit"], cfg["photometry"]
    step_min = cfg["night"]["sample_minutes"]

    if p.vmag is None:
        return "no V magnitude"
    if p.vmag < pcfg["vmag_bright_limit"]:
        return "too bright"
    if p.vmag > pcfg["vmag_faint_limit"]:
        return "too faint"
    if not p.depth_ppt:
        return "no depth"
    # Cheap optimistic SNR check before any coordinate transforms.
    if transit_snr(p.depth_ppt, pred.duration_min,
                   noise_ppt_per_min(p.vmag, 1.1, cfg)) < pcfg["min_transit_snr"]:
        return "SNR too low"

    pad = min(pred.sigma_min, MAX_SIGMA_PAD_MIN) * u.min
    prot_start, prot_end = pred.ingress - pad, pred.egress + pad
    i0, i1 = index_of(night, prot_start), index_of(night, prot_end)
    if i0 < 0 or i1 >= night.times.size:
        return "outside night grid"

    coord = SkyCoord(p.ra * u.deg, p.dec * u.deg)
    tr = track_target(coord, night, cfg)
    seg = tr.usable[i0:i1 + 1]
    if not seg.all():
        dark_ok = night.dark[i0:i1 + 1].all()
        return "transit not fully above horizon" if dark_ok else "transit not fully in darkness"

    ideal_steps = int(tcfg["baseline_ideal_min"] / step_min)
    pre = _contiguous_usable(tr.usable, i0, -1, ideal_steps) * step_min
    post = _contiguous_usable(tr.usable, i1, +1, ideal_steps) * step_min
    if min(pre, post) < tcfg["baseline_min_min"]:
        return "insufficient baseline"

    w0, w1 = i0 - int(pre / step_min), i1 + int(post / step_min)
    guard = tcfg["flip_guard_min"] * u.min
    flip = plan_meridian_flip(tr, night, w0, w1, pred.ingress - pad - guard,
                              pred.egress + pad + guard, cfg)
    if flip.status == "conflict":
        return "meridian flip inside transit"

    win = slice(w0, w1 + 1)
    moon_up_arr = night.moon_alt[win] > 0
    moon_sep = float(np.min(np.where(moon_up_arr, tr.moon_sep[win], 180.0)))
    moon_up = bool(moon_up_arr.any())
    if moon_up and moon_sep < cfg["moon"]["min_separation_deg"]:
        return "too close to Moon"
    moon_illum = float(night.moon_illum[index_of(night, pred.tc_utc)])

    min_alt = float(tr.alt[win].min())
    max_airmass = 1.0 / np.sin(np.radians(min_alt))
    mid_airmass = 1.0 / np.sin(np.radians(float(tr.alt[index_of(night, pred.tc_utc)])))
    noise = noise_ppt_per_min(p.vmag, mid_airmass, cfg)
    snr = transit_snr(p.depth_ppt, pred.duration_min, noise)
    if snr < pcfg["min_transit_snr"]:
        return "SNR too low"

    warns = []
    if flip.status == "in_baseline":
        warns.append("meridian flip in baseline")
    if pred.sigma_min > MAX_SIGMA_PAD_MIN:
        warns.append(f"very stale ephemeris (±{pred.sigma_min:.0f} min) – transit may fall outside window")
    if min(pre, post) < tcfg["baseline_ideal_min"]:
        warns.append("short baseline")

    sc = score(pred.staleness, snr, pre, post, moon_up, moon_illum, cfg)
    return Event(p, pred, night.times[w0], night.times[w1], pre, post, min_alt, max_airmass,
                 moon_sep, moon_up, moon_illum, flip, noise, snr, sc, warns)


def greedy_schedule(events: list[Event]) -> list[Event]:
    chosen: list[Event] = []
    for ev in sorted(events, key=lambda e: e.score, reverse=True):
        if all(ev.obs_end <= c.obs_start or ev.obs_start >= c.obs_end for c in chosen):
            chosen.append(ev)
    return sorted(chosen, key=lambda e: e.obs_start.jd)


def plan_night(planets: list[Planet], local_date: dt.date, cfg: dict) -> NightPlan:
    location = site_location(cfg)
    night = build_night(local_date, cfg, location)
    rejected: Counter = Counter()
    events: list[Event] = []
    if night.dark_start is None:
        return NightPlan(local_date, night, [], Counter({"no darkness tonight": 1}), [])

    lat = cfg["site"]["latitude"]
    min_alt = cfg["horizon"]["min_altitude_deg"]
    for p in planets:
        if 90 - abs(lat - p.dec) < min_alt:
            rejected["never high enough"] += 1
            continue
        for pred in predict_transits(p, night.dark_start, night.dark_end, location):
            res = evaluate(pred, night, cfg, location)
            if isinstance(res, str):
                rejected[res] += 1
            else:
                events.append(res)
    events.sort(key=lambda e: e.score, reverse=True)
    return NightPlan(local_date, night, events, rejected, greedy_schedule(events))
