"""Command line: `cnp fetch` and `cnp plan`."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

from .catalog import catalog_age_days, fetch_catalog, load_catalog
from .config import load_config
from .planner import NightPlan, plan_night


def _local(t, tz: ZoneInfo) -> str:
    return t.to_datetime(timezone=dt.timezone.utc).astimezone(tz).strftime("%H:%M")


def _min_alt(cfg: dict) -> float:
    return cfg["horizon"]["min_altitude_deg"]


def cmd_fetch(args, cfg) -> int:
    path = Path(cfg["catalog"]["path"])
    age = catalog_age_days(path)
    if age is not None and age < cfg["catalog"]["max_age_days"] and not args.force:
        print(f"Catalogue is {age:.1f} days old ({path}); use --force to refresh.")
        return 0
    print("Fetching transiting planets from the NASA Exoplanet Archive…")
    n = fetch_catalog(path, cfg["site"]["latitude"], _min_alt(cfg))
    print(f"Saved {n} planets to {path}")
    return 0


def print_plan(plan: NightPlan, cfg: dict, top_n: int, verbose: bool) -> None:
    tz = ZoneInfo(cfg["site"]["timezone"])
    night = plan.night
    print(f"\n=== Night of {plan.local_date:%a %d %b %Y} — {cfg['site']['name']} ===")
    if night.dark_start is None:
        print("No darkness (Sun never below limit).")
        return
    print(f"Dark (Sun < {cfg['night']['sun_max_altitude_deg']}°): "
          f"{_local(night.dark_start, tz)} → {_local(night.dark_end, tz)} {tz.key}")
    if not plan.events:
        print("No observable transits.")
    else:
        hdr = (f"{'#':>2}  {'Planet':<16}{'V':>5}{'Dep':>6}{'Window':>14}{'Ingr–Egr':>13}"
               f"{'±Tc':>6}{'Stale':>7}{'SNR':>6}{'MinAlt':>7}{'Flip':>8}{'Score':>7}")
        print(hdr)
        print("-" * len(hdr))
        for i, e in enumerate(plan.events[:top_n], 1):
            flip = {"none": "-", "in_baseline": "base", "conflict": "X"}[e.flip.status]
            print(f"{i:>2}  {e.planet.name[:15]:<16}{e.planet.vmag:>5.1f}{e.planet.depth_ppt:>6.1f}"
                  f"{_local(e.obs_start, tz):>8}–{_local(e.obs_end, tz):<5}"
                  f"{_local(e.pred.ingress, tz):>7}–{_local(e.pred.egress, tz):<5}"
                  f"{e.pred.sigma_min:>6.1f}{e.pred.staleness:>7.3f}{e.snr:>6.0f}"
                  f"{e.min_alt:>7.0f}{flip:>8}{e.score:>7.1f}")
            if verbose and e.warnings:
                print(f"      ! {'; '.join(e.warnings)}")
        if plan.schedule:
            print("\nSuggested non-overlapping plan:")
            for e in plan.schedule:
                extra = f"  (flip {_local(e.flip.flip_utc, tz)})" if e.flip.flip_utc is not None else ""
                print(f"  {_local(e.obs_start, tz)}–{_local(e.obs_end, tz)}  {e.planet.name}"
                      f"  score {e.score}{extra}")
    if verbose and plan.rejected:
        print("\nRejected:", ", ".join(f"{k}: {v}" for k, v in plan.rejected.most_common()))


def cmd_plan(args, cfg) -> int:
    path = Path(args.catalog or cfg["catalog"]["path"])
    if not path.exists():
        print(f"No catalogue at {path}. Run `cnp fetch` first.", file=sys.stderr)
        return 2
    age = catalog_age_days(path)
    if age is not None and age > cfg["catalog"]["max_age_days"]:
        print(f"Note: catalogue is {age:.0f} days old; consider `cnp fetch`.", file=sys.stderr)
    planets, skipped = load_catalog(path)
    if args.verbose:
        print(f"Loaded {len(planets)} planets ({len(skipped)} skipped for missing data).")
    tz = ZoneInfo(cfg["site"]["timezone"])
    start = (dt.date.fromisoformat(args.night) if args.night
             else dt.datetime.now(tz).date())
    top_n = args.top or cfg["output"]["top_n"]
    all_nights = []
    for k in range(args.nights):
        plan = plan_night(planets, start + dt.timedelta(days=k), cfg)
        print_plan(plan, cfg, top_n, args.verbose)
        all_nights.append({
            "night": plan.local_date.isoformat(),
            "dark_start_utc": plan.night.dark_start.isot[:19] + "Z" if plan.night.dark_start else None,
            "dark_end_utc": plan.night.dark_end.isot[:19] + "Z" if plan.night.dark_end else None,
            "events": [e.to_dict() for e in plan.events],
            "schedule": [e.planet.name for e in plan.schedule],
            "rejected": dict(plan.rejected),
        })
    if args.json:
        Path(args.json).write_text(json.dumps({"site": cfg["site"], "nights": all_nights}, indent=2))
        print(f"\nWrote {args.json}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="cnp", description="Clear Night Planner – transit timing targets")
    ap.add_argument("-c", "--config", default="config.yaml")
    sub = ap.add_subparsers(dest="cmd", required=True)

    f = sub.add_parser("fetch", help="download/refresh the transiting-planet catalogue")
    f.add_argument("--force", action="store_true")

    p = sub.add_parser("plan", help="rank observable transits for a night")
    p.add_argument("--night", help="local date of the evening, YYYY-MM-DD (default: today)")
    p.add_argument("--nights", type=int, default=1, help="plan this many consecutive nights")
    p.add_argument("--top", type=int, help="rows to show per night")
    p.add_argument("--json", help="also write full results to this JSON file")
    p.add_argument("--catalog", help="override catalogue CSV path")
    p.add_argument("-v", "--verbose", action="store_true")

    args = ap.parse_args(argv)
    cfg = load_config(args.config)
    return {"fetch": cmd_fetch, "plan": cmd_plan}[args.cmd](args, cfg)


if __name__ == "__main__":
    raise SystemExit(main())
