#!/usr/bin/env python3
"""Correct the meridian-flip step in an EXOTIC light curve before fitting.

After a German-equatorial-mount flip the stars land on different pixels, so the
normalised flux usually jumps. When the Transit Planner schedules a flip during the
flat bottom of a transit, each half of the night still contains its own out-of-transit
baseline and one contact (ingress or egress). This script rescales each half by the
median of its own baseline, removing the step, and writes a file EXOTIC can fit with
`exotic -pre inits.json`.

Workflow (times are BJD_TDB; the Transit Planner shows the exact command):
    exotic -phot inits.json                       # photometry only
    python3 flipfix.py "<save dir>/temp/NormalizedFlux_<planet>_<date>.txt" \\
        --ingress 2461380.4361 --egress 2461380.5368 \\
        --flip-start 2461380.4930 --flip-end 2461380.5070
    # set "Pre-reduced File:" in inits.json to the *_flipfixed.txt file, then
    exotic -pre inits.json                        # fit + AAVSO report

Input/output format (EXOTIC's): header "BJD,Norm Flux,Norm Err,AM", then one row per frame.
Only the offset between the halves is removed; EXOTIC still fits the airmass trend.
Requires only Python 3 (numpy is used if present, but not needed).
"""
from __future__ import annotations

import argparse
import statistics
import sys
from pathlib import Path


def read_lc(path: Path):
    rows = []
    for line in path.read_text().splitlines():
        parts = line.strip().split(",")
        if len(parts) < 4:
            continue
        try:
            rows.append(tuple(float(x) for x in parts[:4]))
        except ValueError:
            continue  # header or comment
    if not rows:
        raise SystemExit(f"No data rows found in {path}")
    return rows


def fix(rows, ingress, egress, flip_start, flip_end, margin_days, min_baseline=8):
    """Return (corrected_rows, report dict)."""
    if not (flip_start <= flip_end):
        raise ValueError("flip-start must be before flip-end")
    before = [r for r in rows if r[0] < flip_start]
    after = [r for r in rows if r[0] > flip_end]
    dropped = len(rows) - len(before) - len(after)

    def oot(half):
        return [r for r in half if r[0] < ingress - margin_days or r[0] > egress + margin_days]

    ob, oa = oot(before), oot(after)
    if len(ob) < min_baseline or len(oa) < min_baseline:
        raise ValueError(
            f"Not enough out-of-transit points on each side of the flip (before: {len(ob)}, after: {len(oa)}, "
            f"need {min_baseline}). The flip must fall inside the transit with baseline recorded on both sides.")
    nb, na = statistics.median(r[1] for r in ob), statistics.median(r[1] for r in oa)
    out = [(t, f / nb, e / nb, am) for t, f, e, am in before] + [(t, f / na, e / na, am) for t, f, e, am in after]
    report = {
        "points_before": len(before), "points_after": len(after), "dropped_during_flip": dropped,
        "baseline_before": len(ob), "baseline_after": len(oa),
        "level_before": nb, "level_after": na, "step_ppt": (na / nb - 1) * 1000,
    }
    return out, report


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("lightcurve", type=Path, help="EXOTIC NormalizedFlux_*.txt (BJD,Norm Flux,Norm Err,AM)")
    ap.add_argument("--ingress", type=float, required=True, help="predicted ingress, BJD_TDB")
    ap.add_argument("--egress", type=float, required=True, help="predicted egress, BJD_TDB")
    ap.add_argument("--flip-start", type=float, required=True, help="earliest flip time, BJD_TDB")
    ap.add_argument("--flip-end", type=float, required=True, help="latest flip end (incl. recentring), BJD_TDB")
    ap.add_argument("--margin-min", type=float, default=15.0,
                    help="exclude this many minutes beyond ingress/egress from the baselines (timing uncertainty + safety)")
    ap.add_argument("-o", "--output", type=Path, help="output file (default: <input>_flipfixed.txt)")
    a = ap.parse_args(argv)
    rows = read_lc(a.lightcurve)
    try:
        out, rep = fix(rows, a.ingress, a.egress, a.flip_start, a.flip_end, a.margin_min / 1440.0)
    except ValueError as e:
        print(f"flipfix: {e}", file=sys.stderr)
        return 2
    dest = a.output or a.lightcurve.with_name(a.lightcurve.stem + "_flipfixed.txt")
    with dest.open("w") as fh:
        fh.write("BJD,Norm Flux,Norm Err,AM\n")
        for t, f, e, am in out:
            fh.write(f"{t:.8f},{f:.7f},{e:.6f},{am:.2f}\n")
    print(f"Before flip: {rep['points_before']} points ({rep['baseline_before']} baseline); "
          f"after: {rep['points_after']} ({rep['baseline_after']} baseline); dropped {rep['dropped_during_flip']} during the flip.")
    print(f"Step removed: {rep['step_ppt']:+.2f} ppt. Wrote {dest}")
    print('Next: set "Pre-reduced File:" in inits.json to this file (time format BJD_TDB, units flux) and run: exotic -pre inits.json')
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
