"""Night windows, altitude/horizon checks, Moon, and meridian-flip logic."""
from __future__ import annotations

import datetime as dt
import warnings
from dataclasses import dataclass
from zoneinfo import ZoneInfo

import astropy.units as u
import numpy as np
from astropy.coordinates import AltAz, EarthLocation, SkyCoord, get_body, get_sun
from astropy.time import Time
from astropy.utils import iers

# Sub-second UT1 accuracy is irrelevant for planning; never block on IERS downloads.
iers.conf.auto_download = False
iers.conf.auto_max_age = None
warnings.filterwarnings("ignore", module="astropy.utils.iers")
warnings.filterwarnings("ignore", message=".*IERS.*")
warnings.filterwarnings("ignore", message=".*polar motion.*")
warnings.filterwarnings("ignore", message=".*dubious year.*")


def site_location(cfg: dict) -> EarthLocation:
    s = cfg["site"]
    return EarthLocation(lat=s["latitude"] * u.deg, lon=s["longitude"] * u.deg,
                         height=s["elevation_m"] * u.m)


def horizon_limit(az_deg: np.ndarray, cfg: dict) -> np.ndarray:
    """Minimum usable altitude at each azimuth: the all-round minimum, raised by the mask."""
    h = cfg["horizon"]
    mask = h.get("mask") or []
    if not mask:
        return np.full_like(az_deg, float(h["min_altitude_deg"]), dtype=float)
    pts = sorted((a % 360.0, alt) for a, alt in mask)
    az_pts = np.array([p[0] for p in pts])
    alt_pts = np.array([p[1] for p in pts])
    # wrap so interpolation is periodic
    az_ext = np.concatenate([az_pts - 360, az_pts, az_pts + 360])
    alt_ext = np.concatenate([alt_pts, alt_pts, alt_pts])
    return np.maximum(float(h["min_altitude_deg"]), np.interp(np.asarray(az_deg) % 360.0, az_ext, alt_ext))


@dataclass
class NightGrid:
    """Time grid spanning local noon → next local noon, with Sun/Moon precomputed."""
    local_date: dt.date
    times: Time
    frame: AltAz
    sun_alt: np.ndarray
    moon: SkyCoord              # topocentric AltAz Moon positions on the grid
    moon_alt: np.ndarray
    moon_illum: np.ndarray
    lst_deg: np.ndarray
    dark: np.ndarray            # bool: sun below limit
    dark_start: Time | None
    dark_end: Time | None


def build_night(local_date: dt.date, cfg: dict, location: EarthLocation) -> NightGrid:
    tz = ZoneInfo(cfg["site"]["timezone"])
    noon = dt.datetime.combine(local_date, dt.time(12, 0), tzinfo=tz)
    start = Time(noon.astimezone(dt.timezone.utc))
    step = cfg["night"]["sample_minutes"]
    n = int(24 * 60 / step) + 1
    times = start + np.arange(n) * step * u.min
    frame = AltAz(obstime=times, location=location)
    sun = get_sun(times)
    sun_alt = sun.transform_to(frame).alt.deg
    moon = get_body("moon", times, location)
    moon = moon.transform_to(frame)
    moon_alt = moon.alt.deg
    elong = sun.transform_to(frame).separation(moon).rad
    moon_illum = (1 - np.cos(elong)) / 2
    lst_deg = times.sidereal_time("apparent", longitude=location.lon).deg
    dark = sun_alt <= cfg["night"]["sun_max_altitude_deg"]
    idx = np.flatnonzero(dark)
    dark_start = times[idx[0]] if idx.size else None
    dark_end = times[idx[-1]] if idx.size else None
    return NightGrid(local_date, times, frame, sun_alt, moon, moon_alt, moon_illum,
                     lst_deg, dark, dark_start, dark_end)


@dataclass
class TargetTrack:
    alt: np.ndarray
    az: np.ndarray
    hour_angle_h: np.ndarray    # -12..+12
    usable: np.ndarray          # dark & above horizon
    moon_sep: np.ndarray


def track_target(coord: SkyCoord, night: NightGrid, cfg: dict) -> TargetTrack:
    aa = coord.transform_to(night.frame)
    alt, az = aa.alt.deg, aa.az.deg
    ha = ((night.lst_deg - coord.ra.deg + 180.0) % 360.0 - 180.0) / 15.0
    usable = night.dark & (alt >= horizon_limit(az, cfg))
    moon_sep = aa.separation(night.moon).deg
    return TargetTrack(alt, az, ha, usable, moon_sep)


def index_of(night: NightGrid, t: Time) -> int:
    step = night.times[1] - night.times[0]
    return int(round(((t - night.times[0]) / step).decompose().value))


@dataclass
class FlipPlan:
    status: str                 # "none" | "in_baseline" | "conflict"
    meridian_utc: Time | None = None
    flip_utc: Time | None = None
    note: str = ""


def plan_meridian_flip(track: TargetTrack, night: NightGrid, win_start: int, win_end: int,
                       protect_start: Time, protect_end: Time, cfg: dict) -> FlipPlan:
    """Decide whether the HEQ5 must flip during [win_start, win_end] and whether it can
    do so outside the protected (transit ± guard) interval."""
    m = cfg["mount"]
    ha = track.hour_angle_h[win_start:win_end + 1]
    crossings = np.flatnonzero((ha[:-1] < 0) & (ha[1:] >= 0))
    if crossings.size == 0:
        return FlipPlan("none", note="no meridian crossing in window")
    i = win_start + int(crossings[0]) + 1
    t_mer = night.times[i]
    win_end_t = night.times[win_end]
    earliest = t_mer + m["flip_minutes_after_meridian_min"] * u.min
    latest = t_mer + m["flip_minutes_after_meridian_max"] * u.min
    if win_end_t <= latest:
        return FlipPlan("none", t_mer, note="mount can track past meridian to end of window")
    dur = m["flip_duration_min"] * u.min
    # NINA flips at the first exposure boundary after `earliest` and no later than `latest`; the moment
    # can't be chosen, so the whole span it might use (plus the flip itself) must avoid the transit.
    if latest + dur <= protect_start or earliest >= protect_end:
        return FlipPlan("in_baseline", t_mer, earliest,
                        note=f"flip from {earliest.to_datetime().strftime('%H:%M')} UTC, outside transit")
    return FlipPlan("conflict", t_mer, None,
                    note="meridian flip would fall inside the transit")
