"""flipfix: removes a flip step from a synthetic EXOTIC light curve and keeps the transit intact."""
import math
import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "tools"))
import flipfix  # noqa: E402

TC, T14 = 2461380.5, 0.1          # mid-transit, duration (days)
ING, EGR = TC - T14 / 2, TC + T14 / 2
FLIP0, FLIP1 = TC - 0.004, TC + 0.006
DEPTH, STEP = 0.012, 1.018        # 12 ppt transit; after the flip everything reads 1.8 % high


def synth(noise=0.0008, seed=3):
    rnd = random.Random(seed)
    rows = []
    t = TC - 0.12
    while t < TC + 0.12:
        f = 1 - (DEPTH if ING < t < EGR else 0)
        if t > FLIP1:
            f *= STEP
        if not (FLIP0 <= t <= FLIP1):
            rows.append((t, f + rnd.gauss(0, noise), noise, 1.2 + 0.3 * (t - TC)))
        t += 1 / 1440
    return rows


def test_step_removed_and_depth_kept():
    out, rep = flipfix.fix(synth(), ING, EGR, FLIP0, FLIP1, 15 / 1440)
    assert rep["step_ppt"] == pytest.approx((STEP - 1) * 1000, abs=0.6)
    oot_b = [f for t, f, _, _ in out if t < ING - 0.01]
    oot_a = [f for t, f, _, _ in out if t > EGR + 0.01]
    assert sum(oot_b) / len(oot_b) == pytest.approx(1, abs=4e-4)
    assert sum(oot_a) / len(oot_a) == pytest.approx(1, abs=4e-4)
    inside = [f for t, f, _, _ in out if ING + 0.01 < t < EGR - 0.01]
    assert 1 - sum(inside) / len(inside) == pytest.approx(DEPTH, abs=6e-4)


def test_errors_scaled_with_flux():
    out, _ = flipfix.fix(synth(), ING, EGR, FLIP0, FLIP1, 15 / 1440)
    last = out[-1]
    assert last[2] == pytest.approx(0.0008 / STEP, rel=0.02)


def test_refuses_without_baseline_on_both_sides():
    rows = [r for r in synth() if r[0] > ING - 0.005]       # no pre-transit baseline
    with pytest.raises(ValueError, match="Not enough out-of-transit"):
        flipfix.fix(rows, ING, EGR, FLIP0, FLIP1, 15 / 1440)


def test_cli_roundtrip(tmp_path):
    src = tmp_path / "NormalizedFlux_TEST b_2026-12-05.txt"
    src.write_text("BJD,Norm Flux,Norm Err,AM\n" + "\n".join(f"{t:.8f},{f:.7f},{e:.6f},{a:.2f}" for t, f, e, a in synth()))
    rc = flipfix.main([str(src), "--ingress", str(ING), "--egress", str(EGR), "--flip-start", str(FLIP0), "--flip-end", str(FLIP1)])
    assert rc == 0
    dest = src.with_name(src.stem + "_flipfixed.txt")
    lines = dest.read_text().splitlines()
    assert lines[0] == "BJD,Norm Flux,Norm Err,AM" and len(lines) > 300
    assert all(len(l.split(",")) == 4 for l in lines[1:])
