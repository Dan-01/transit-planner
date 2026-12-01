"""Transit prediction with propagated timing uncertainty."""
from __future__ import annotations

import math
from dataclasses import dataclass

import astropy.units as u
from astropy.coordinates import EarthLocation, SkyCoord
from astropy.time import Time

from .catalog import Planet


@dataclass
class TransitPrediction:
    planet: Planet
    epoch: int              # cycles since catalogue reference epoch
    tc_utc: Time            # predicted mid-transit, UTC at the observer
    sigma_min: float        # 1-sigma uncertainty on tc, minutes
    duration_min: float     # T14, minutes

    @property
    def ingress(self) -> Time:
        return self.tc_utc - (self.duration_min / 2) * u.min

    @property
    def egress(self) -> Time:
        return self.tc_utc + (self.duration_min / 2) * u.min

    @property
    def staleness(self) -> float:
        """sigma(Tc) / T14. ExoClock aims for < 1/12; > 0.5 is badly stale."""
        return self.sigma_min / self.duration_min


def propagated_sigma_days(t0_err: float, period_err: float, epoch: int) -> float:
    """1-sigma mid-transit uncertainty after `epoch` orbits (linear ephemeris)."""
    return math.sqrt(t0_err ** 2 + (epoch * period_err) ** 2)


def bjd_tdb_to_utc(bjd_tdb: float, coord: SkyCoord, location: EarthLocation) -> Time:
    """Convert a barycentric (BJD_TDB) time to the UTC time the event is seen at `location`.

    The barycentric light-travel correction is up to ~8.3 min, so this matters for scheduling.
    One fixed-point iteration is plenty (ltt changes by < 1 s over that interval).
    """
    t_bary = Time(bjd_tdb, format="jd", scale="tdb", location=location)
    t_guess = t_bary
    for _ in range(2):
        ltt = t_guess.light_travel_time(coord, kind="barycentric", location=location)
        t_guess = t_bary - ltt
    return t_guess.utc


def predict_transits(planet: Planet, start_utc: Time, end_utc: Time,
                     location: EarthLocation) -> list[TransitPrediction]:
    """All mid-transits of `planet` whose UTC time falls in [start, end]."""
    coord = SkyCoord(planet.ra * u.deg, planet.dec * u.deg)
    pad = 0.01  # days, covers the barycentric correction before we apply it exactly
    # Treat start/end as roughly BJD for epoch-finding; refine after conversion.
    j_start = start_utc.tdb.jd - pad
    j_end = end_utc.tdb.jd + pad
    n_first = math.ceil((j_start - planet.t0_bjd) / planet.period)
    n_last = math.floor((j_end - planet.t0_bjd) / planet.period)
    out: list[TransitPrediction] = []
    for n in range(n_first, n_last + 1):
        tc_bjd = planet.t0_bjd + n * planet.period
        tc_utc = bjd_tdb_to_utc(tc_bjd, coord, location)
        if not (start_utc <= tc_utc <= end_utc):
            continue
        sigma_d = propagated_sigma_days(planet.t0_err, planet.period_err, n)
        out.append(TransitPrediction(
            planet=planet, epoch=n, tc_utc=tc_utc,
            sigma_min=sigma_d * 1440.0, duration_min=planet.duration_h * 60.0,
        ))
    return out
