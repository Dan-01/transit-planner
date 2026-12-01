/* Transit Planner – core: self-contained astronomy + transit planning.
   No dependencies. Works in the browser (window.Core) and Node (module.exports).
   Accuracy targets (checked against astropy in test/run.js): Sun alt ±0.05°, Moon ±0.3°,
   star alt ±0.05°, predicted mid-transit ±10 s. Plenty for scheduling. */
(function (root) {
  "use strict";
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const TT_MINUS_UTC = 69.184;          // seconds (no leap seconds since 2017)
  const AU_LIGHT_SEC = 499.00478384;    // light time for 1 AU
  const MS_PER_DAY = 86400000, JD_UNIX = 2440587.5;
  const MAX_SIGMA_PAD_MIN = 90;
  const SOURCE_NAMES = { exoclock: "ExoClock", epw: "Exoplanet Watch", nasa: "NASA Archive", scheduler: "ExoClock scheduler" };

  const sin = (d) => Math.sin(d * D2R), cos = (d) => Math.cos(d * D2R);
  const norm360 = (d) => ((d % 360) + 360) % 360;
  const norm180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

  // ------------------------------------------------------------------ time
  const jdFromMs = (ms) => ms / MS_PER_DAY + JD_UNIX;
  const msFromJd = (jd) => (jd - JD_UNIX) * MS_PER_DAY;
  const ttFromUtc = (jd) => jd + TT_MINUS_UTC / 86400;
  const utcFromTt = (jd) => jd - TT_MINUS_UTC / 86400;

  /** Greenwich mean sidereal time, degrees (Meeus 12.4). jd in UT. */
  function gmstDeg(jdUT) {
    const T = (jdUT - 2451545.0) / 36525;
    return norm360(280.46061837 + 360.98564736629 * (jdUT - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000);
  }
  const lstDeg = (jdUT, lonDeg) => norm360(gmstDeg(jdUT) + lonDeg);

  function obliquityDeg(T) { return 23.439291111 - 0.0130041667 * T - 1.6389e-7 * T * T + 5.0361e-7 * T * T * T; }

  function eclToEq(lamDeg, betDeg, epsDeg) {
    const ra = Math.atan2(sin(lamDeg) * cos(epsDeg) - Math.tan(betDeg * D2R) * sin(epsDeg), cos(lamDeg)) * R2D;
    const dec = Math.asin(sin(betDeg) * cos(epsDeg) + cos(betDeg) * sin(epsDeg) * sin(lamDeg)) * R2D;
    return { ra: norm360(ra), dec };
  }

  /** Apparent geocentric Sun (Meeus ch. 25, ~0.01°). jd in TT. */
  function sunPosition(jdTT) {
    const T = (jdTT - 2451545.0) / 36525;
    const L0 = norm360(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
    const M = norm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
    const e = 0.016708634 - 0.000042037 * T - 0.0000001267 * T * T;
    const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(M) + (0.019993 - 0.000101 * T) * sin(2 * M) + 0.000289 * sin(3 * M);
    const trueLon = L0 + C, v = M + C;
    const R = (1.000001018 * (1 - e * e)) / (1 + e * cos(v));
    const omega = 125.04 - 1934.136 * T;
    const lam = trueLon - 0.00569 - 0.00478 * sin(omega);
    const eps = obliquityDeg(T) + 0.00256 * cos(omega);
    const eq = eclToEq(lam, 0, eps);
    return { ra: eq.ra, dec: eq.dec, lam: norm360(lam), R, eps, trueLon };
  }

  // Moon: main periodic terms of Meeus ch. 47 (Table 47.A/B, largest terms).
  const MOON_LR = [ // D, M, M', F, sumL (1e-6 deg), sumR (km*1e-3 → we use km)
    [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
    [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
    [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
    [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
    [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
    [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
    [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
    [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
    [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
    [0, 1, -2, 0, -2689, -7003], [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056],
  ];
  const MOON_B = [
    [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
    [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
    [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
    [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211],
  ];
  /** Geocentric Moon (~0.1°). jd in TT. Returns ra/dec of date and distance km. */
  function moonPosition(jdTT) {
    const T = (jdTT - 2451545.0) / 36525;
    const Lp = norm360(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T);
    const D = norm360(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T);
    const M = norm360(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T);
    const Mp = norm360(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T);
    const F = norm360(93.272095 + 483202.0175233 * T - 0.0036539 * T * T);
    const E = 1 - 0.002516 * T - 0.0000074 * T * T;
    let sl = 0, sr = 0, sb = 0;
    for (const [d, m, mp, f, l, r] of MOON_LR) {
      const arg = d * D + m * M + mp * Mp + f * F;
      const ef = Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1;
      sl += l * ef * sin(arg); sr += r * ef * cos(arg);
    }
    for (const [d, m, mp, f, b] of MOON_B) {
      const ef = Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1;
      sb += b * ef * sin(d * D + m * M + mp * Mp + f * F);
    }
    const A1 = 119.75 + 131.849 * T, A2 = 53.09 + 479264.29 * T, A3 = 313.45 + 481266.484 * T;
    sl += 3958 * sin(A1) + 1962 * sin(Lp - F) + 318 * sin(A2);
    sb += -2235 * sin(Lp) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F) + 127 * sin(Lp - Mp) - 115 * sin(Lp + Mp);
    const lam = Lp + sl / 1e6, bet = sb / 1e6, dist = 385000.56 + sr / 1000;
    const eq = eclToEq(lam, bet, obliquityDeg(T));
    return { ra: eq.ra, dec: eq.dec, dist };
  }

  /** Precess J2000 RA/Dec (deg) to the equinox of date (Meeus 21.2). */
  function precess(raDeg, decDeg, jdTT) {
    const T = (jdTT - 2451545.0) / 36525;
    const z1 = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T * T * T) / 3600;
    const z2 = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T * T * T) / 3600;
    const th = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T * T * T) / 3600;
    const A = cos(decDeg) * sin(raDeg + z1);
    const B = cos(th) * cos(decDeg) * cos(raDeg + z1) - sin(th) * sin(decDeg);
    const C = sin(th) * cos(decDeg) * cos(raDeg + z1) + cos(th) * sin(decDeg);
    return { ra: norm360(Math.atan2(A, B) * R2D + z2), dec: Math.asin(Math.max(-1, Math.min(1, C))) * R2D };
  }

  function altAz(raDeg, decDeg, lst, latDeg) {
    const H = lst - raDeg;
    const sa = sin(latDeg) * sin(decDeg) + cos(latDeg) * cos(decDeg) * cos(H);
    const alt = Math.asin(Math.max(-1, Math.min(1, sa))) * R2D;
    const az = Math.atan2(-cos(decDeg) * sin(H), cos(latDeg) * sin(decDeg) - sin(latDeg) * cos(decDeg) * cos(H)) * R2D;
    return { alt, az: norm360(az), ha: norm180(H) / 15 };
  }

  function angSep(ra1, dec1, ra2, dec2) {
    const c = sin(dec1) * sin(dec2) + cos(dec1) * cos(dec2) * cos(ra1 - ra2);
    return Math.acos(Math.max(-1, Math.min(1, c))) * R2D;
  }

  /** BJD_TDB of an event → JD(UTC) when it is seen at Earth. Earth position from the
      Sun's apparent position (heliocentric ≈ barycentric to a few seconds). */
  function bjdToUtcJd(bjd, raJ2000, decJ2000) {
    let jdTT = bjd;
    for (let i = 0; i < 2; i++) {
      const s = sunPosition(jdTT);
      const t = precess(raJ2000, decJ2000, jdTT);
      // Earth's heliocentric unit vector points away from the Sun's geocentric direction.
      const ex = -cos(s.dec) * cos(s.ra), ey = -cos(s.dec) * sin(s.ra), ez = -sin(s.dec);
      const nx = cos(t.dec) * cos(t.ra), ny = cos(t.dec) * sin(t.ra), nz = sin(t.dec);
      const ltt = AU_LIGHT_SEC * s.R * (ex * nx + ey * ny + ez * nz);
      jdTT = bjd - ltt / 86400;
    }
    return utcFromTt(jdTT);
  }

  /** JD(UTC) of an event seen at Earth → BJD_TDB (inverse of bjdToUtcJd, same accuracy). */
  function utcJdToBjd(jdUTC, raJ2000, decJ2000) {
    const jdTT = ttFromUtc(jdUTC), s = sunPosition(jdTT), t = precess(raJ2000, decJ2000, jdTT);
    const ex = -cos(s.dec) * cos(s.ra), ey = -cos(s.dec) * sin(s.ra), ez = -sin(s.dec);
    const nx = cos(t.dec) * cos(t.ra), ny = cos(t.dec) * sin(t.ra), nz = sin(t.dec);
    return jdTT + (AU_LIGHT_SEC * s.R * (ex * nx + ey * ny + ez * nz)) / 86400;
  }
  /** Sun altitude (deg) at a site, now or at jdUTC. */
  function sunAltAt(jdUTC, lat, lon) { const s = sunPosition(ttFromUtc(jdUTC)); return altAz(s.ra, s.dec, lstDeg(jdUTC, lon), lat).alt; }
  /** Moon illumination 0..1 and whether it is waxing, at jdUTC. */
  function moonPhase(jdUTC) {
    const f = (jd) => { const tt = ttFromUtc(jd), s = sunPosition(tt), m = moonPosition(tt); return { illum: (1 - cos(angSep(s.ra, s.dec, m.ra, m.dec))) / 2 }; };
    const a = f(jdUTC), b = f(jdUTC + 0.25);
    return { illum: a.illum, waxing: b.illum > a.illum };
  }

  // ------------------------------------------------------------------ transit light-curve model (for previews)
  /** Area of overlap of a unit circle and a circle of radius k whose centres are z apart. */
  function overlapArea(z, k) {
    if (z >= 1 + k) return 0;
    if (z <= 1 - k) return Math.PI * k * k;
    if (z <= k - 1) return Math.PI;
    const a = Math.acos(Math.max(-1, Math.min(1, (z * z + k * k - 1) / (2 * z * k))));
    const b = Math.acos(Math.max(-1, Math.min(1, (z * z + 1 - k * k) / (2 * z))));
    return k * k * a + b - 0.5 * Math.sqrt(Math.max(0, (-z + k + 1) * (z + k - 1) * (z - k + 1) * (z + k + 1)));
  }
  /** Relative flux at time t (days) for a transit centred on tc with total duration T14 (days), radius ratio k
      and impact parameter b, on a straight chord, with quadratic limb darkening (small-planet approximation:
      the blocked area is weighted by the surface brightness under the planet's centre). Good enough to preview
      shape and depth; not for fitting. */
  function transitFlux(t, tc, T14, k, b, u1 = 0.4, u2 = 0.25) {
    const bb = Math.min(b, 1 + k - 1e-6), half = Math.sqrt(Math.max(1e-9, (1 + k) ** 2 - bb * bb));
    const x = ((t - tc) / (T14 / 2)) * half, z = Math.sqrt(x * x + bb * bb);
    if (z >= 1 + k) return 1;
    const r = Math.min(z, 1), mu = Math.sqrt(1 - r * r);
    const I = 1 - u1 * (1 - mu) - u2 * (1 - mu) ** 2, Imean = 1 - u1 / 3 - u2 / 6;
    return 1 - (overlapArea(z, k) / Math.PI) * (I / Imean);
  }

  // ------------------------------------------------------------------ time zones
  function tzOffsetMs(ms, tz) {
    const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return asUTC - Math.floor(ms / 1000) * 1000;
  }
  /** UTC ms of local wall-clock time in tz. */
  function localToUtcMs(y, mo, d, h, mi, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    let ms = guess - tzOffsetMs(guess, tz);
    ms = guess - tzOffsetMs(ms, tz);
    return ms;
  }
  function fmtLocal(jd, tz, withDate) {
    const o = { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    if (withDate) Object.assign(o, { weekday: "short", day: "2-digit", month: "short" });
    return new Intl.DateTimeFormat("en-GB", o).format(new Date(Math.round(msFromJd(jd) / 60000) * 60000)); // round, don't truncate
  }
  const isoUTC = (jd) => (jd == null ? null : new Date(Math.round(msFromJd(jd) / 1000) * 1000).toISOString().replace(".000Z", "Z"));
  function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  function todayIn(tz) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }

  // ------------------------------------------------------------------ config
  const DEFAULTS = {
    site: { name: "Garden", latitude: null, longitude: null, elevation_m: 50, timezone: "Europe/London" },
    horizon: { min_altitude_deg: 40, mask: [] },
    night: { sun_max_altitude_deg: -12, sample_minutes: 2 },
    transit: { baseline_ideal_min: 60, baseline_min_min: 30, flip_guard_min: 15 },
    mount: { flip_minutes_after_meridian_min: 5, flip_minutes_after_meridian_max: 15, flip_duration_min: 5,
      // Allow a flip during the flat bottom of the transit (between 2nd and 3rd contact). Each half then keeps
      // its own baseline + one contact, so the mid-time is recoverable by fitting the halves with separate baselines.
      allow_flip_in_transit: true, flip_bottom_margin_min: 10, flip_in_transit_penalty: 0.8 },
    moon: { min_separation_deg: 30 },
    photometry: { aperture_cm: 15, ref_vmag: 11.0, ref_ppt_per_min: 2.0, noise_floor_ppt_per_min: 0.8, min_transit_snr: 15, vmag_bright_limit: 7.0, vmag_faint_limit: 14.0 },
    // Which transits the projects want. Only applies once a project list has been loaded.
    projects: {
      show: "wanted",                     // "wanted" = ExoClock targets or Exoplanet Watch targets · "exoclock" · "all"
      ephemeris_order: ["exoclock", "epw", "nasa"],
      exoclock_weight: { alert: 2.0, high: 1.5, medium: 1.0, low: 0.6, ttv: 1.2, other: 0.8 },
      epw_weight: 1.0,                    // in Exoplanet Watch's results but not an ExoClock target
      none_weight: 0.5,                   // in neither list (only shown when show = "all")
    },
  };
  function mergeConfig(base, over) {
    const out = JSON.parse(JSON.stringify(base));
    for (const [k, v] of Object.entries(over || {})) {
      if (v && typeof v === "object" && !Array.isArray(v) && typeof out[k] === "object" && out[k] && !Array.isArray(out[k])) out[k] = mergeConfig(out[k], v);
      else out[k] = v;
    }
    return out;
  }

  // ------------------------------------------------------------------ catalogue
  const COLUMNS = ["pl_name", "hostname", "ra", "dec", "sy_vmag", "pl_orbper", "pl_orbpererr1", "pl_orbpererr2", "pl_tranmid", "pl_tranmiderr1", "pl_tranmiderr2", "pl_trandur", "pl_trandep", "pl_ratror", "pl_rade", "st_rad", "pl_imppar"];
  function tapQuery(minDec) {
    return `select ${COLUMNS.join(", ")} from pscomppars where tran_flag = 1 and pl_tranmid is not null and pl_orbper is not null and dec > ${minDec.toFixed(1)}`;
  }
  function tapURL(minDec) {
    return "https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=" + encodeURIComponent(tapQuery(minDec)) + "&format=csv";
  }
  function parseCSVLine(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
    }
    out.push(cur); return out;
  }
  const num = (v) => { if (v == null) return null; const s = String(v).trim(); if (s === "") return null; const x = Number(s); return Number.isFinite(x) ? x : null; };
  const symErr = (a, b) => { const v = [a, b].filter((x) => x != null).map(Math.abs); return v.length ? Math.max(...v) : null; };
  function depthPpt(r) {
    const dep = num(r.pl_trandep);
    if (dep != null && dep > 0) return dep * 10;
    let k = num(r.pl_ratror);
    if (k == null) { const rp = num(r.pl_rade), rs = num(r.st_rad); if (rp && rs) k = (rp * 6371.0) / (rs * 695700.0); }
    return k ? k * k * 1000 : null;
  }
  /** Parse Exoplanet Archive CSV. Returns { planets, skipped }. */
  function parseCatalog(text) {
    const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) return { planets: [], skipped: [] };
    const hdr = parseCSVLine(lines[0]).map((h) => h.trim());
    const planets = [], skipped = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = parseCSVLine(lines[i]); const r = {};
      hdr.forEach((h, j) => (r[h] = cells[j]));
      const name = r.pl_name || "?";
      const ra = num(r.ra), dec = num(r.dec), per = num(r.pl_orbper), t0 = num(r.pl_tranmid), dur = num(r.pl_trandur);
      const perErr = symErr(num(r.pl_orbpererr1), num(r.pl_orbpererr2)), t0Err = symErr(num(r.pl_tranmiderr1), num(r.pl_tranmiderr2));
      if ([ra, dec, per, t0, dur].some((x) => x == null)) { skipped.push(`${name}: missing ephemeris/coords/duration`); continue; }
      if (perErr == null || t0Err == null) { skipped.push(`${name}: missing ephemeris uncertainties`); continue; }
      planets.push({ name, host: r.hostname || "", ra, dec, vmag: num(r.sy_vmag), period: per, periodErr: perErr, t0: t0, t0Err, durationH: dur, depthPpt: depthPpt(r), impact: num(r.pl_imppar) });
    }
    return { planets, skipped };
  }

  /** Seeded synthetic catalogue for demo mode (clearly named DEMO-n b). */
  function demoCatalog(n = 1500, seed = 7) {
    let s = seed >>> 0; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const u = (a, b) => a + (b - a) * rnd();
    const rows = [COLUMNS.join(",")];
    for (let i = 0; i < n; i++) {
      const P = u(0.8, 10);
      rows.push([`DEMO-${i + 1} b`, `DEMO-${i + 1}`, u(0, 360).toFixed(5), u(-10, 89).toFixed(5), u(8, 15).toFixed(2), P.toFixed(7),
        (10 ** u(-7, -4)).toExponential(3), "", (2459000 + u(0, P)).toFixed(6), (10 ** u(-4, -2.5)).toExponential(3), "",
        u(1.2, 4).toFixed(3), (10 ** u(-1.5, 0.4)).toFixed(4), "", "", ""].join(","));
    }
    return rows.join("\n");
  }

  // ------------------------------------------------------------------ horizon, noise, scoring
  /** Usable altitude at azimuth: the all-round minimum, raised wherever the obstruction
      mask (az/alt points, interpolated, wrapping at 360°) is higher. */
  function horizonLimit(az, cfg) {
    const floor = cfg.horizon.min_altitude_deg;
    const mask = (cfg.horizon.mask || []).filter((p) => p && p.length === 2);
    if (!mask.length) return floor;
    return Math.max(floor, maskAt(az, mask));
  }
  function maskAt(az, mask) {
    const pts = mask.map(([a, h]) => [norm360(a), h]).sort((x, y) => x[0] - y[0]);
    const ext = [...pts.map(([a, h]) => [a - 360, h]), ...pts, ...pts.map(([a, h]) => [a + 360, h])];
    const a = norm360(az);
    for (let i = 0; i < ext.length - 1; i++) {
      const [a0, h0] = ext[i], [a1, h1] = ext[i + 1];
      if (a >= a0 && a <= a1) return a1 === a0 ? h0 : h0 + ((h1 - h0) * (a - a0)) / (a1 - a0);
    }
    return pts[0][1];
  }
  const minHorizon = (cfg) => cfg.horizon.min_altitude_deg;

  function scintPptPerMin(apertureCm, airmass, elevM) {
    return 1000 * (1.5 * 0.09 * apertureCm ** (-2 / 3) * airmass ** 1.75 * Math.exp(-elevM / 8000)) / Math.sqrt(120);
  }
  function noisePptPerMin(vmag, airmass, cfg) {
    const p = cfg.photometry;
    const photon = p.ref_ppt_per_min * 10 ** (0.2 * (vmag - p.ref_vmag));
    const sc = scintPptPerMin(p.aperture_cm, airmass, cfg.site.elevation_m);
    return Math.sqrt(photon ** 2 + sc ** 2 + p.noise_floor_ppt_per_min ** 2);
  }
  const transitSNR = (depth, durMin, noise) => (depth / noise) * Math.sqrt(durMin);
  const timingValue = (stale) => Math.max(0.25, Math.log2(1 + 12 * stale));
  function scoreEvent(stale, snr, pre, post, moonUp, moonIllum, cfg) {
    const ideal = cfg.transit.baseline_ideal_min;
    const tv = timingValue(stale), quality = Math.min(snr / 40, 1);
    const baseline = 0.5 + 0.5 * Math.min(Math.min(pre, post) / ideal, 1);
    const moon = 1 - (moonUp ? 0.3 * moonIllum : 0);
    const r2 = (x) => Math.round(x * 100) / 100;
    return { score: Math.round(1000 * tv * quality * baseline * moon) / 10, timing_value: r2(tv), quality: r2(quality), baseline_factor: r2(baseline), moon_factor: r2(moon) };
  }

  // ------------------------------------------------------------------ night grid
  /** Grid from local noon on `dateStr` to next local noon. */
  function buildNight(dateStr, cfg) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const startMs = localToUtcMs(y, m, d, 12, 0, cfg.site.timezone);
    const step = cfg.night.sample_minutes, n = Math.floor((24 * 60) / step) + 1;
    const lat = cfg.site.latitude, lon = cfg.site.longitude;
    const jd = new Float64Array(n), sunAlt = new Float64Array(n), moonAlt = new Float64Array(n), moonRa = new Float64Array(n), moonDec = new Float64Array(n), moonIllum = new Float64Array(n), lst = new Float64Array(n);
    const dark = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      jd[i] = jdFromMs(startMs) + (i * step) / 1440;
      const tt = ttFromUtc(jd[i]); lst[i] = lstDeg(jd[i], lon);
      const s = sunPosition(tt), mo = moonPosition(tt);
      sunAlt[i] = altAz(s.ra, s.dec, lst[i], lat).alt;
      const ma = altAz(mo.ra, mo.dec, lst[i], lat).alt;
      moonAlt[i] = ma - Math.asin(6378.14 / mo.dist) * R2D * cos(ma); // topocentric parallax
      moonRa[i] = mo.ra; moonDec[i] = mo.dec;
      moonIllum[i] = (1 - cos(angSep(s.ra, s.dec, mo.ra, mo.dec))) / 2;
      dark[i] = sunAlt[i] <= cfg.night.sun_max_altitude_deg ? 1 : 0;
    }
    let a = -1, b = -1;
    for (let i = 0; i < n; i++) if (dark[i]) { if (a < 0) a = i; b = i; }
    return { dateStr, jd, step, n, sunAlt, moonAlt, moonRa, moonDec, moonIllum, lst, dark, darkStart: a >= 0 ? jd[a] : null, darkEnd: b >= 0 ? jd[b] : null };
  }
  const indexOf = (night, jd) => Math.round(((jd - night.jd[0]) * 1440) / night.step);

  function trackTarget(planet, night, cfg) {
    const n = night.n, lat = cfg.site.latitude;
    const alt = new Float64Array(n), az = new Float64Array(n), ha = new Float64Array(n), moonSep = new Float64Array(n), usable = new Uint8Array(n);
    const pd = precess(planet.ra, planet.dec, ttFromUtc(night.jd[Math.floor(n / 2)]));
    for (let i = 0; i < n; i++) {
      const p = altAz(pd.ra, pd.dec, night.lst[i], lat);
      alt[i] = p.alt; az[i] = p.az; ha[i] = p.ha;
      usable[i] = night.dark[i] && p.alt >= horizonLimit(p.az, cfg) ? 1 : 0;
      moonSep[i] = angSep(pd.ra, pd.dec, night.moonRa[i], night.moonDec[i]);
    }
    return { alt, az, ha, usable, moonSep, raDate: pd.ra, decDate: pd.dec };
  }

  // ------------------------------------------------------------------ ephemeris
  const propagatedSigmaDays = (t0Err, perErr, epoch) => Math.sqrt(t0Err ** 2 + (epoch * perErr) ** 2);
  function predictTransits(planet, jdStartUTC, jdEndUTC) {
    const pad = 0.01, out = [];
    if (planet.fixedEvents) {
      for (const ev of planet.schedEvents || []) {
        if (ev.tMid < jdStartUTC || ev.tMid > jdEndUTC) continue;
        const durMin = (ev.durationH ?? planet.durationH) * 60;
        // No ephemeris uncertainty is published with the schedule; the minute rounding is the floor.
        // Staleness unknown: set it to ExoClock's target (T14/12) so the timing value is neutral (1.0) and priority decides.
        out.push({ planet, epoch: null, tc: ev.tMid, sigmaMin: 0.5, durMin, ingress: ev.tMid - durMin / 2880, egress: ev.tMid + durMin / 2880, staleness: 1 / 12, fromSchedule: true });
      }
      return out;
    }
    const a = ttFromUtc(jdStartUTC) - pad, b = ttFromUtc(jdEndUTC) + pad;
    const n0 = Math.ceil((a - planet.t0) / planet.period), n1 = Math.floor((b - planet.t0) / planet.period);
    for (let n = n0; n <= n1; n++) {
      const tc = bjdToUtcJd(planet.t0 + n * planet.period, planet.ra, planet.dec);
      if (tc < jdStartUTC || tc > jdEndUTC) continue;
      const sigmaMin = propagatedSigmaDays(planet.t0Err, planet.periodErr, n) * 1440, durMin = planet.durationH * 60;
      out.push({ planet, epoch: n, tc, sigmaMin, durMin, ingress: tc - durMin / 2880, egress: tc + durMin / 2880, staleness: sigmaMin / durMin });
    }
    return out;
  }

  /** Ingress/egress duration (T12) in minutes from T14, k = Rp/R* (from depth; limb darkening makes this
      slightly large, which errs safe) and the impact parameter b (Seager & Mallén-Ornelas 2003):
      T23/T14 = sqrt(((1-k)² - b²) / ((1+k)² - b²)). Returns null if b is unknown or the transit is grazing. */
  function ingressMin(pred) {
    const p = pred.planet, b = p.impact;
    if (b == null || !p.depthPpt) return null;
    const k = Math.sqrt(p.depthPpt / 1000), inner = (1 - k) ** 2 - b * b, outer = (1 + k) ** 2 - b * b;
    if (inner <= 0 || outer <= 0) return null;
    return (pred.durMin * (1 - Math.sqrt(inner / outer))) / 2;
  }
  function planFlip(tr, night, w0, w1, protStart, protEnd, cfg, pred) {
    const m = cfg.mount; let cross = -1;
    for (let i = w0; i < w1; i++) if (tr.ha[i] < 0 && tr.ha[i + 1] >= 0) { cross = i + 1; break; }
    if (cross < 0) return { status: "none", meridian: null, flip: null, note: "no meridian crossing in window" };
    const tMer = night.jd[cross], tEnd = night.jd[w1];
    const earliest = tMer + m.flip_minutes_after_meridian_min / 1440, latest = tMer + m.flip_minutes_after_meridian_max / 1440;
    if (tEnd <= latest) return { status: "none", meridian: tMer, flip: null, note: "mount can track past meridian to end of window" };
    // NINA flips at the first exposure boundary after `earliest` and no later than `latest`; we can't choose the
    // moment, so the whole span it might use (plus the flip itself) must be safe.
    const dur = m.flip_duration_min / 1440, spanEnd = latest + dur;
    if (spanEnd <= protStart || earliest >= protEnd)
      return { status: "in_baseline", meridian: tMer, flip: earliest, flipLatest: latest, note: "flip outside transit" };
    const tauMin = pred ? ingressMin(pred) : null;
    if (m.allow_flip_in_transit && pred && tauMin != null) {
      // Flat bottom, shrunk by the timing uncertainty and a margin so each half keeps some in-transit data.
      const pad = Math.min(pred.sigmaMin, MAX_SIGMA_PAD_MIN) / 1440, tau = tauMin / 1440, mg = (m.flip_bottom_margin_min ?? 10) / 1440;
      const bottomStart = pred.ingress + tau + pad + mg, bottomEnd = pred.egress - tau - pad - mg;
      if (earliest >= bottomStart && spanEnd <= bottomEnd)
        return { status: "in_transit", meridian: tMer, flip: earliest, flipLatest: latest, note: "flip during the flat bottom of the transit – fit each half with its own baseline", bottomStart, bottomEnd };
    }
    return { status: "conflict", meridian: tMer, flip: null, note: "meridian flip would fall inside the transit",
      why: !m.allow_flip_in_transit ? "off" : tauMin == null ? (pred && pred.planet.impact == null ? "no_impact" : "grazing") : "edges" };
  }

  function contiguousUsable(usable, from, dir, maxSteps) {
    let n = 0, i = from + dir;
    while (i >= 0 && i < usable.length && n < maxSteps && usable[i]) { n++; i += dir; }
    return n;
  }

  /** Evaluate one predicted transit. Returns an event object or a rejection string. */
  function evaluate(pred, night, cfg) {
    const p = pred.planet, tc = cfg.transit, pc = cfg.photometry, step = night.step;
    if (p.vmag == null) return "no V magnitude";
    if (p.vmag < pc.vmag_bright_limit) return "too bright";
    if (p.vmag > pc.vmag_faint_limit) return "too faint";
    if (!p.depthPpt) return "no depth";
    const apIn = cfg.photometry.aperture_cm / 2.54;
    if (p.minAperture != null && p.minAperture > apIn + 1e-9) return `needs ${p.minAperture.toFixed(1)}″ aperture (ExoClock)`;
    if (transitSNR(p.depthPpt, pred.durMin, noisePptPerMin(p.vmag, 1.1, cfg)) < pc.min_transit_snr) return "SNR too low";
    const pad = Math.min(pred.sigmaMin, MAX_SIGMA_PAD_MIN) / 1440;
    const protStart = pred.ingress - pad, protEnd = pred.egress + pad;
    const i0 = indexOf(night, protStart), i1 = indexOf(night, protEnd);
    if (i0 < 0 || i1 >= night.n) return "outside night grid";
    const tr = trackTarget(p, night, cfg);
    let allUsable = true, allDark = true;
    for (let i = i0; i <= i1; i++) { if (!tr.usable[i]) allUsable = false; if (!night.dark[i]) allDark = false; }
    if (!allUsable) return allDark ? "transit not fully above horizon" : "transit not fully in darkness";
    const idealSteps = Math.floor(tc.baseline_ideal_min / step);
    const pre = contiguousUsable(tr.usable, i0, -1, idealSteps) * step, post = contiguousUsable(tr.usable, i1, 1, idealSteps) * step;
    if (Math.min(pre, post) < tc.baseline_min_min) return "insufficient baseline";
    const w0 = i0 - Math.floor(pre / step), w1 = i1 + Math.floor(post / step);
    const guard = tc.flip_guard_min / 1440;
    const flip = planFlip(tr, night, w0, w1, pred.ingress - pad - guard, pred.egress + pad + guard, cfg, pred);
    if (flip.status === "conflict") {
      // How far past the meridian the mount would have to track to flip after the protected window.
      evaluate.lastDetail = { needMaxAfterMin: Math.ceil((pred.egress + pad + guard - flip.meridian) * 1440), why: flip.why };
      return "meridian flip inside transit";
    }
    let moonUp = false, moonSep = 180, minAlt = 90;
    for (let i = w0; i <= w1; i++) {
      if (night.moonAlt[i] > 0) { moonUp = true; moonSep = Math.min(moonSep, tr.moonSep[i]); }
      minAlt = Math.min(minAlt, tr.alt[i]);
    }
    if (moonUp && moonSep < cfg.moon.min_separation_deg) return "too close to Moon";
    const ic = indexOf(night, pred.tc);
    const moonIllum = night.moonIllum[ic];
    const midAirmass = 1 / sin(tr.alt[ic]);
    const noise = noisePptPerMin(p.vmag, midAirmass, cfg);
    const snr = transitSNR(p.depthPpt, pred.durMin, noise);
    if (snr < pc.min_transit_snr) return "SNR too low";
    const warnings = [];
    if (flip.status === "in_baseline") warnings.push("meridian flip in baseline");
    if (flip.status === "in_transit") warnings.push("meridian flip mid-transit (flat bottom): reduce the two halves with separate baselines/normalisation before fitting");
    if (pred.sigmaMin > MAX_SIGMA_PAD_MIN) warnings.push(`very stale ephemeris (±${pred.sigmaMin.toFixed(0)} min) – transit may fall outside window`);
    if (Math.min(pre, post) < tc.baseline_ideal_min) warnings.push("short baseline");
    const sc = scoreEvent(pred.staleness, snr, pre, post, moonUp, moonIllum, cfg);
    if (flip.status === "in_transit") { sc.flip_penalty = cfg.mount.flip_in_transit_penalty ?? 0.8; sc.score = Math.round(sc.score * sc.flip_penalty * 10) / 10; }
    if (p.projectWeight != null) { sc.project_weight = p.projectWeight; sc.score = Math.round(sc.score * p.projectWeight * 10) / 10; }
    const alts = [];
    let sched = null;
    if (p.schedEvents) {
      const tol = Math.max(60, 3 * pred.sigmaMin) / 1440;
      const m = p.schedEvents.filter((x) => Math.abs(x.tMid - pred.tc) <= tol).sort((a, b) => Math.abs(a.tMid - pred.tc) - Math.abs(b.tMid - pred.tc))[0];
      if (m) {
        sched = m;
        if (!pred.fromSchedule) {
          const d = (m.tMid - pred.tc) * 1440;
          alts.push({ source: "scheduler", tc: m.tMid, sigmaMin: null, deltaMin: d });
          if (Math.abs(d) > Math.max(3, 2 * pred.sigmaMin + 1)) warnings.push(`ExoClock's scheduler puts mid-transit ${d > 0 ? "+" : ""}${d.toFixed(0)} min from this prediction`);
        }
      }
    }
    if (p.ephems) for (const [src, eph] of Object.entries(p.ephems)) {
      if (!eph || src === p.ephemSource) continue;
      const a = altPrediction(eph, p, pred.tc);
      alts.push({ source: src, tc: a.tc, sigmaMin: a.sigmaMin, deltaMin: (a.tc - pred.tc) * 1440 });
      if (Math.abs((a.tc - pred.tc) * 1440) > 2 * Math.hypot(a.sigmaMin, pred.sigmaMin) + 1)
        warnings.push(`${SOURCE_NAMES[src]} predicts mid-transit ${((a.tc - pred.tc) * 1440).toFixed(0)} min different – more than the uncertainties allow`);
    }
    return { planet: p, pred, obsStart: night.jd[w0], obsEnd: night.jd[w1], i0: w0, i1: w1, pre, post, protStart, protEnd,
      minAlt, maxAirmass: 1 / sin(minAlt), moonSep, moonUp, moonIllum, flip, noise, snr, ...sc, warnings, alts, sched, track: tr };
  }

  /** For every scheduler transit with mid-time inside tonight's grid: what did we decide, and why? */
  function reconcile(planets, night, events, predReasons, cfg) {
    const out = [], t0 = night.jd[0], t1 = night.jd[night.n - 1];
    const byKey = new Map(planets.filter((p) => p.schedEvents).map((p) => [normName(p.name), p]));
    const lat = cfg.site.latitude;
    for (const p of byKey.values()) for (const ev of p.schedEvents) {
      if (ev.tMid < t0 || ev.tMid > t1) continue;
      const tol = 60 / 1440;
      const e = events.find((x) => x.planet === p && x.sched === ev);
      let verdict, reason = null, ourTc = null, delta = null;
      if (e) { verdict = "ok"; ourTc = e.pred.tc; }
      else {
        const r = predReasons.filter((x) => x.planet === p && Math.abs(x.tc - ev.tMid) <= tol)[0];
        if (r) {
          verdict = "rejected"; reason = r.reason; ourTc = r.tc;
          if (r.detail && r.detail.needMaxAfterMin != null) {
            const why = { edges: "meridian flip would land in ingress/egress, where the timing information is",
              no_impact: "meridian flip inside transit; impact parameter unknown, so the flat part can't be located (load the NASA catalogue)",
              grazing: "meridian flip inside a grazing transit (no flat bottom)" }[r.detail.why] || reason;
            reason = why + ` – or track ${r.detail.needMaxAfterMin} min past the meridian`;
          }
        }
        else if (90 - Math.abs(lat - p.dec) < minHorizon(cfg)) { verdict = "rejected"; reason = "never high enough"; }
        else if (night.darkStart == null || ev.tMid < night.darkStart || ev.tMid > night.darkEnd) { verdict = "rejected"; reason = "mid-transit outside dark hours"; }
        else { verdict = "missing"; reason = "no transit predicted near this time – ephemerides disagree"; }
      }
      if (ourTc != null) delta = (ev.tMid - ourTc) * 1440;
      out.push({ planet: p, sched: ev, event: e || null, verdict, reason, ourTc, deltaMin: delta });
    }
    return out.sort((a, b) => a.sched.tMid - b.sched.tMid);
  }

  function greedySchedule(events) {
    const chosen = [];
    for (const e of [...events].sort((a, b) => b.score - a.score))
      if (chosen.every((c) => e.obsEnd <= c.obsStart || e.obsStart >= c.obsEnd)) chosen.push(e);
    return chosen.sort((a, b) => a.obsStart - b.obsStart);
  }

  /** Plan one night. dateStr = local date of the evening (YYYY-MM-DD). */
  function planNight(planets, dateStr, cfg) {
    const night = buildNight(dateStr, cfg);
    const rejected = {}, events = [];
    const rej = (k) => (rejected[k] = (rejected[k] || 0) + 1);
    if (night.darkStart == null) return { night, events, rejected: { "no darkness tonight": 1 }, schedule: [] };
    const lat = cfg.site.latitude, minAlt = minHorizon(cfg);
    const listsLoaded = planets.some((p) => p.ephemSource);
    const predReasons = [];
    const show = (cfg.projects || DEFAULTS.projects).show;
    for (const p of planets) {
      if (listsLoaded && show !== "all" && !(show === "exoclock" ? p.exoclock : show === "scheduled" ? p.schedEvents : p.wanted)) { rej("not wanted by the projects"); continue; }
      if (90 - Math.abs(lat - p.dec) < minAlt) { rej("never high enough"); continue; }
      for (const pred of predictTransits(p, night.darkStart, night.darkEnd)) {
        const r = evaluate(pred, night, cfg);
        if (typeof r === "string") { rej(r); predReasons.push({ planet: p, tc: pred.tc, reason: r, detail: r === "meridian flip inside transit" ? evaluate.lastDetail : null }); }
        else if (show === "scheduled" && listsLoaded && !r.sched) rej("not in the scheduler's list for tonight");
        else events.push(r);
      }
    }
    events.sort((a, b) => b.score - a.score);
    return { night, events, rejected, schedule: greedySchedule(events), reconcile: reconcile(planets, night, events, predReasons, cfg) };
  }

  /** Every transit of one planet over `nNights` nights from `startDate`, with the planner's verdict for each
      (an event object, or the reason it's left out). Ignores the project filter: the planet was asked for. */
  function planetNights(planet, startDate, nNights, cfg) {
    const out = [], lat = cfg.site.latitude;
    if (90 - Math.abs(lat - planet.dec) < minHorizon(cfg)) return { neverHigh: true, nights: [] };
    for (let k = 0; k < nNights; k++) {
      const d = addDays(startDate, k), night = buildNight(d, cfg);
      for (const pred of predictTransits(planet, night.jd[0], night.jd[night.n - 1])) {
        let event = null, reason = null;
        if (night.darkStart == null || pred.tc < night.darkStart || pred.tc > night.darkEnd) reason = "mid-transit in daylight or twilight";
        else {
          evaluate.lastDetail = null;
          const r = evaluate(pred, night, cfg);
          if (typeof r === "string") {
            reason = r;
            if (r === "meridian flip inside transit" && evaluate.lastDetail) {
              const why = { edges: "meridian flip would land in ingress/egress", no_impact: "meridian flip inside transit (impact parameter unknown)", grazing: "meridian flip inside a grazing transit" }[evaluate.lastDetail.why];
              if (why) reason = why;
            }
          } else event = r;
        }
        out.push({ date: d, night, pred, event, reason });
      }
    }
    return { neverHigh: false, nights: out };
  }

  /** Lightweight per-target track for charting (any planet, any night). */
  function chartTrack(planet, night, cfg) { return trackTarget(planet, night, cfg); }

  function eventToJSON(e) {
    const p = e.planet, pr = e.pred, r = (x, k = 1) => Math.round(x * 10 ** k) / 10 ** k;
    return {
      planet: p.name, host: p.host, ra_deg: p.ra, dec_deg: p.dec, vmag: p.vmag, depth_ppt: p.depthPpt ? r(p.depthPpt, 2) : null,
      epoch: pr.epoch, tc_utc: isoUTC(pr.tc), ingress_utc: isoUTC(pr.ingress), egress_utc: isoUTC(pr.egress),
      tc_sigma_min: r(pr.sigmaMin), duration_min: r(pr.durMin), staleness: r(pr.staleness, 3),
      obs_start_utc: isoUTC(e.obsStart), obs_end_utc: isoUTC(e.obsEnd), pre_baseline_min: Math.round(e.pre), post_baseline_min: Math.round(e.post),
      min_alt_deg: r(e.minAlt), max_airmass: r(e.maxAirmass, 2), moon_sep_min_deg: r(e.moonSep), moon_up: e.moonUp, moon_illum: r(e.moonIllum, 2),
      meridian_flip: { status: e.flip.status, flip_utc: isoUTC(e.flip.flip), flip_latest_utc: isoUTC(e.flip.flipLatest), meridian_utc: isoUTC(e.flip.meridian), note: e.flip.note },
      noise_ppt_per_min: r(e.noise, 2), snr: r(e.snr), score: e.score, timing_value: e.timing_value, quality: e.quality,
      baseline_factor: e.baseline_factor, moon_factor: e.moon_factor, project_weight: e.project_weight ?? null,
      exoclock_priority: p.exoclock ?? null, epw_observations: p.epwObs ?? null, ephemeris_source: p.ephemSource || "nasa",
      scheduler_tc_utc: e.sched ? isoUTC(e.sched.tMid) : null, min_aperture_in: p.minAperture ?? null,
      other_predictions: (e.alts || []).map((a) => ({ source: a.source, tc_utc: isoUTC(a.tc), tc_sigma_min: a.sigmaMin == null ? null : r(a.sigmaMin), delta_min: r(a.deltaMin) })),
      warnings: e.warnings,
    };
  }

  // ------------------------------------------------------------------ project target lists
  const ALIASES = [["cancri", "cnc"], ["hatp10", "wasp11"], ["wasp40", "hatp27"], ["wasp51", "hatp30"], ["wasp86", "kelt12"], ["kelt22", "wasp173"]];
  /** Name key for matching across catalogues: "WASP-12 b", "WASP-12b", "wasp12b" → "wasp12b". */
  function normName(n) {
    let k = String(n || "").toLowerCase().replace(/[\s\-_]+/g, "").replace(/^(.*?)(a)?([b-i])$/, "$1$3");
    const m = k.match(/^(.*?)([b-i])$/);
    if (m) for (const [a, b] of ALIASES) if (m[1] === a) return b + m[2];
    return k;
  }

  /** Exoplanet Watch results JSON (epw.ipac.caltech.edu/results/datasets/exoplanet_watch_results.json),
      full or the slimmed mirror. Times are BJD_TDB. */
  function parseEPW(text) {
    const j = typeof text === "string" ? JSON.parse(text) : text;
    const out = [];
    for (const t of j.targets || []) {
      const e = t.ephemeris || {};
      const t0 = num(e.Tc), P = num(e.Period), t0Err = num(e.Tc_err), PErr = num(e.Period_err);
      out.push({ name: t.name, host: t.host || "", obsCount: num(t.observation_count) || 0, updated: t.timestamp || j.timestamp || null,
        ephem: t0 != null && P != null && t0Err != null && PErr != null ? { t0, t0Err, period: P, periodErr: PErr } : null });
    }
    return { list: out, updated: j.timestamp || null };
  }
  function slimEPW(text) {
    const j = typeof text === "string" ? JSON.parse(text) : text;
    return { timestamp: j.timestamp, targets: (j.targets || []).map((t) => ({ name: t.name, host: t.host, observation_count: t.observation_count,
      ephemeris: t.ephemeris ? { Tc: t.ephemeris.Tc, Tc_err: t.ephemeris.Tc_err, Period: t.ephemeris.Period, Period_err: t.ephemeris.Period_err } : null })) };
  }

  const stripTags = (h) => h.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&plusmn;/g, "±").replace(/\s+/g, " ").trim();
  /** Rows of the first table that looks like data, from HTML, CSV, TSV or pasted text. */
  function parseTable(text) {
    if (/<table/i.test(text)) {
      let best = [];
      for (const tbl of text.match(/<table[\s\S]*?<\/table>/gi) || []) {
        const rows = (tbl.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((tr) => (tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) || []).map(stripTags));
        if (rows.length > best.length) best = rows;
      }
      return best.filter((r) => r.length);
    }
    const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
    const delim = lines.length && lines[0].includes("\t") ? "\t" : ",";
    return lines.map((l) => (delim === "\t" ? l.split("\t").map((c) => c.trim()) : parseCSVLine(l).map((c) => c.trim())));
  }
  const PRIORITIES = ["alert", "high", "medium", "low", "ttv"];
  function normPriority(p) {
    const s = String(p || "").toLowerCase();
    if (/not an? exoclock target/.test(s)) return null;
    for (const k of PRIORITIES) if (s.includes(k)) return k;
    return s.trim() ? "other" : null;
  }
  /** ExoClock planet list exported/saved from exoclock.space (HTML page, CSV, or pasted table).
      Columns are found by header name, so the exact layout doesn't matter. */
  function parseExoClock(text) {
    const rows = parseTable(text);
    const hi = rows.findIndex((r) => r.some((c) => /planet|name/i.test(c)) && r.some((c) => /priority|status/i.test(c)));
    if (hi < 0) throw new Error("Couldn't find a table with planet name and priority columns.");
    const hdr = rows[hi].map((h) => h.toLowerCase());
    const col = (re, not) => hdr.findIndex((h) => re.test(h) && !(not && not.test(h)));
    const c = {
      name: col(/planet|name/, /host|star|tic|toi/), priority: col(/priority|status/),
      t0: col(/\bt0\b|t_?0|mid.?time|tmid|epoch|\btc\b/, /unc|err|±|\+\/-/), t0Err: col(/(t0|t_?0|mid|tmid|epoch|\btc\b).*(unc|err)|^(t0|tc).*±/),
      period: col(/period/, /unc|err|±|\+\/-/), periodErr: col(/period.*(unc|err|±)/),
    };
    const list = [];
    for (const r of rows.slice(hi + 1)) {
      const name = r[c.name]; if (!name) continue;
      const pr = normPriority(r[c.priority]); if (!pr) continue;
      let ephem = null;
      if (c.t0 >= 0 && c.period >= 0) {
        // Values may be "2454237.53616 ± 3e-05" in one cell, or split across columns.
        const split = (v) => { const m = String(v || "").split(/±|\+\/-/).map((x) => num(x)); return m; };
        const [t0, t0e1] = split(r[c.t0]), [P, pe1] = split(r[c.period]);
        const t0Err = c.t0Err >= 0 ? num(r[c.t0Err]) : t0e1, PErr = c.periodErr >= 0 ? num(r[c.periodErr]) : pe1;
        if (t0 != null && P != null && t0Err != null && PErr != null && t0 > 2400000) ephem = { t0, t0Err, period: P, periodErr: PErr };
      }
      list.push({ name: name.replace(/\s*\(.*$/, "").trim(), priority: pr, ephem });
    }
    if (!list.length) throw new Error("Found the table but no rows with a priority.");
    return { list, columns: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v >= 0 ? rows[hi][v] : null])) };
  }

  // ExoWorlds Spies scheduler CSV (www.exoworldsspies.com/en/scheduler, recommended by ExoClock)
  function sexa(v, hours) {
    const m = String(v || "").trim().match(/^([+-]?)(\d+):(\d+):([\d.]+)$/);
    if (!m) return num(v);
    const x = +m[2] + +m[3] / 60 + +m[4] / 3600;
    return (m[1] === "-" ? -x : x) * (hours ? 15 : 1);
  }
  /** Parse the scheduler's CSV export. Columns are found by header text; the time-zone offset is
      read from headers like "transit mid time (UTC+0.0)". Times are returned as JD(UTC). */
  function parseSchedule(text) {
    const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
    if (lines.length < 2) throw new Error("The file is empty.");
    const hdr = parseCSVLine(lines[0]).map((h) => h.trim().toLowerCase());
    const col = (re) => hdr.findIndex((h) => re.test(h));
    const need = { planet: col(/^planet/), priority: col(/^priority/), ra: col(/^ra\b/), dec: col(/^dec\b/),
      midDate: col(/transit mid date/), midTime: col(/transit mid time/), startDate: col(/transit start date/), startTime: col(/transit start time/),
      endDate: col(/transit end date/), endTime: col(/transit end time/) };
    const missing = Object.entries(need).filter(([, v]) => v < 0).map(([k]) => k);
    if (missing.length) throw new Error(`This doesn't look like an ExoWorlds Spies schedule export (missing: ${missing.join(", ")}).`);
    const opt = { minAp: col(/minimum aperture/), mag: col(/^mag/), depth: col(/^depth/), dur: col(/^duration/),
      midAlt: col(/transit mid altitude/), obsStartDate: col(/observation start date/), obsStartTime: col(/observation start time/),
      obsEndDate: col(/observation end date/), obsEndTime: col(/observation end time/), pre: col(/pre-transit/), post: col(/post-transit/) };
    const tzm = lines[0].match(/utc\s*([+-]\s*\d+(?:\.\d+)?)/i), tz = tzm ? Number(tzm[1].replace(/\s/g, "")) : 0;
    const jd = (d, t) => {
      const dm = String(d || "").trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/), tm = String(t || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (!dm || !tm) return null;
      return jdFromMs(Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2], +(tm[3] || 0)) - tz * 3600000);
    };
    const events = [];
    for (const l of lines.slice(1)) {
      const r = parseCSVLine(l).map((c) => c.trim());
      const tMid = jd(r[need.midDate], r[need.midTime]); if (tMid == null || !r[need.planet]) continue;
      const g = (i) => (i >= 0 ? r[i] : null);
      events.push({ name: r[need.planet], priority: normPriority(r[need.priority]) || "other", minAperture: num(g(opt.minAp)),
        ra: sexa(r[need.ra], true), dec: sexa(r[need.dec], false), mag: num(g(opt.mag)), depthMmag: num(g(opt.depth)), durationH: num(g(opt.dur)),
        tStart: jd(r[need.startDate], r[need.startTime]), tMid, tEnd: jd(r[need.endDate], r[need.endTime]),
        obsStart: jd(g(opt.obsStartDate), g(opt.obsStartTime)), obsEnd: jd(g(opt.obsEndDate), g(opt.obsEndTime)),
        midAlt: num(g(opt.midAlt)), preOK: /true/i.test(g(opt.pre) || ""), postOK: /true/i.test(g(opt.post) || "") });
    }
    if (!events.length) throw new Error("No transits found in the file.");
    events.sort((a, b) => a.tMid - b.tMid);
    return { events, tzOffsetH: tz, first: events[0].tMid, last: events[events.length - 1].tMid };
  }
  const mmagToPpt = (m) => 1000 * (1 - 10 ** (-m / 2500));

  /** Attach project information to catalogue planets. Returns { planets, stats }. Planets keep their
      NASA ephemeris in .nasa and use the first available source in cfg.projects.ephemeris_order. */
  function applyProjects(planets, lists, cfg) {
    const pc = cfg.projects || DEFAULTS.projects, order = pc.ephemeris_order || ["exoclock", "epw", "nasa"];
    const ec = new Map((lists.exoclock || []).map((x) => [normName(x.name), x]));
    const ep = new Map((lists.epw || []).map((x) => [normName(x.name), x]));
    const sc = new Map();
    for (const ev of lists.schedule || []) { const k = normName(ev.name); if (!sc.has(k)) sc.set(k, []); sc.get(k).push(ev); }
    const seen = { exoclock: new Set(), epw: new Set(), schedule: new Set() };
    const out = planets.map((p) => {
      const k = normName(p.name), w = ep.get(k), sev = sc.get(k);
      // The scheduler's priority is ExoClock's; use it when the ExoClock list wasn't imported.
      const e = ec.get(k) || (sev ? { name: p.name, priority: sev[0].priority, ephem: null } : undefined);
      if (ec.get(k)) seen.exoclock.add(k); if (w) seen.epw.add(k); if (sev) seen.schedule.add(k);
      const nasa = { t0: p.t0, t0Err: p.t0Err, period: p.period, periodErr: p.periodErr };
      const eph = { exoclock: e && e.ephem, epw: w && w.ephem, nasa };
      const src = order.find((s) => eph[s]) || "nasa";
      const q = { ...p, ...eph[src], ephemSource: src, ephems: eph,
        exoclock: e ? e.priority : null, epwObs: w ? w.obsCount : null, inEPW: !!w,
        schedEvents: sev || null, minAperture: sev ? sev[0].minAperture : null };
      q.projectWeight = e ? pc.exoclock_weight[e.priority] ?? pc.exoclock_weight.other : w ? pc.epw_weight : pc.none_weight;
      q.wanted = !!(e || w);
      return q;
    });
    // Scheduled planets missing from the NASA catalogue are planned from the scheduler's own times.
    for (const [k, evs] of sc) {
      if (seen.schedule.has(k)) continue;
      const f = evs[0], depth = f.depthMmag != null ? mmagToPpt(f.depthMmag) : null;
      out.push({ name: f.name, host: f.name.replace(/\s*[b-i]$/, ""), ra: f.ra, dec: f.dec, vmag: f.mag, period: null, periodErr: null, t0: null, t0Err: null,
        durationH: f.durationH, depthPpt: depth, ephemSource: "scheduler", ephems: {}, exoclock: (ec.get(k) || f).priority, epwObs: ep.get(k)?.obsCount ?? null,
        inEPW: !!ep.get(k), schedEvents: evs, minAperture: f.minAperture, fixedEvents: true, wanted: true,
        projectWeight: pc.exoclock_weight[(ec.get(k) || f).priority] ?? pc.exoclock_weight.other });
    }
    const unmatched = (m, s) => [...m.keys()].filter((k) => !s.has(k)).map((k) => (Array.isArray(m.get(k)) ? m.get(k)[0] : m.get(k)).name);
    return { planets: out, stats: {
      schedule: { total: sc.size, matched: seen.schedule.size, unmatched: unmatched(sc, seen.schedule) }, exoclock: { total: ec.size, matched: seen.exoclock.size, unmatched: unmatched(ec, seen.exoclock) },
      epw: { total: ep.size, matched: seen.epw.size, unmatched: unmatched(ep, seen.epw) } } };
  }

  /** Mid-transit predicted by another ephemeris for the transit nearest `tcUTC`. */
  function altPrediction(eph, planet, tcUTC) {
    const tcTT = ttFromUtc(tcUTC), n = Math.round((tcTT - eph.t0) / eph.period);
    return { tc: bjdToUtcJd(eph.t0 + n * eph.period, planet.ra, planet.dec), sigmaMin: propagatedSigmaDays(eph.t0Err, eph.periodErr, n) * 1440 };
  }

  // ------------------------------------------------------------------ cloud forecast (Open-Meteo, several models)
  // Best-match at Open-Meteo uses DWD ICON for the UK and excludes the Met Office models, so each model is
  // requested explicitly (one request per model, so one unknown/failed model can't break the rest).
  const WEATHER_MODELS = [["ukmo_seamless", "Met Office"], ["ecmwf_ifs025", "ECMWF"], ["icon_seamless", "DWD ICON"], ["gfs_seamless", "NOAA GFS"]];
  /** Coordinates are rounded to 0.01° (~1 km) before leaving the device. */
  function forecastURL(lat, lon, model, base) {
    return `${base || "https://api.open-meteo.com/v1/forecast"}?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
      `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high&forecast_days=16&timeformat=unixtime&timezone=GMT&models=${model}`;
  }
  /** Open-Meteo hourly JSON → { t: JD(UTC)[], total, low, mid, high } (null where the model has no data). */
  function parseForecast(json) {
    const j = typeof json === "string" ? JSON.parse(json) : json;
    if (j.error) throw new Error(j.reason || "forecast error");
    const h = j.hourly || {}, times = h.time || [];
    const pick = (k) => { const key = Object.keys(h).find((x) => x === k || x.startsWith(k + "_") && !/_(low|mid|high)(_|$)/.test(x.slice(k.length))); return key ? h[key] : []; };
    const v = (arr, i) => (arr[i] == null ? null : +arr[i]);
    const total = pick("cloud_cover"), low = h.cloud_cover_low || [], mid = h.cloud_cover_mid || [], high = h.cloud_cover_high || [];
    const out = { t: [], total: [], low: [], mid: [], high: [] };
    times.forEach((ts, i) => {
      out.t.push(typeof ts === "number" ? jdFromMs(ts * 1000) : jdFromMs(Date.parse(ts + (String(ts).endsWith("Z") ? "" : "Z"))));
      out.total.push(v(total, i)); out.low.push(v(low, i)); out.mid.push(v(mid, i)); out.high.push(v(high, i));
    });
    if (!out.t.length || out.total.every((x) => x == null)) throw new Error("no cloud data in the response");
    return out;
  }
  /** Combine per-model forecasts on the hour: mean, min, max and per-model values. */
  function combineForecasts(models) {
    const hours = new Map();
    for (const m of models) m.fc.t.forEach((jd, i) => {
      const v = m.fc.total[i]; if (v == null) return;
      const k = Math.round(jd * 24); if (!hours.has(k)) hours.set(k, {});
      hours.get(k)[m.model] = v;
    });
    const ks = [...hours.keys()].sort((a, b) => a - b);
    return { models: models.map((m) => ({ model: m.model, label: m.label })), hours: ks.map((k) => {
      const vals = Object.values(hours.get(k));
      return { jd: k / 24, per: hours.get(k), mean: vals.reduce((a, b) => a + b, 0) / vals.length, min: Math.min(...vals), max: Math.max(...vals), n: vals.length };
    }) };
  }
  /** Cloud summary over [j0, j1]: mean of the model-mean, worst hour, model spread. null if no data. */
  function cloudWindow(comb, j0, j1) {
    if (!comb) return null;
    const hs = comb.hours.filter((h) => h.jd >= j0 - 1 / 48 && h.jd <= j1 + 1 / 48);
    if (!hs.length) return null;
    const mean = hs.reduce((a, h) => a + h.mean, 0) / hs.length;
    const perModel = {};
    for (const m of comb.models) { const v = hs.map((h) => h.per[m.model]).filter((x) => x != null); if (v.length) perModel[m.model] = v.reduce((a, b) => a + b, 0) / v.length; }
    const pm = Object.values(perModel);
    return { mean, worst: Math.max(...hs.map((h) => h.mean)), spread: pm.length > 1 ? Math.max(...pm) - Math.min(...pm) : 0, perModel, nModels: pm.length, hours: hs.length };
  }
  const cloudClass = (c) => (c == null ? "" : c < 25 ? "clear" : c < 60 ? "mixed" : "cloudy");

  // ------------------------------------------------------------------ observation log
  const logKey = (planetName, tcJD) => `${normName(planetName)}@${Math.round(tcJD * 144)}`; // 10-minute bins

  const Core = {
    D2R, R2D, TT_MINUS_UTC, DEFAULTS, COLUMNS, MAX_SIGMA_PAD_MIN,
    jdFromMs, msFromJd, ttFromUtc, utcFromTt, gmstDeg, lstDeg, sunPosition, moonPosition, precess, altAz, angSep, bjdToUtcJd,
    tzOffsetMs, localToUtcMs, fmtLocal, isoUTC, addDays, todayIn, mergeConfig,
    tapQuery, tapURL, parseCatalog, demoCatalog, horizonLimit, maskAt, minHorizon,
    scintPptPerMin, noisePptPerMin, transitSNR, timingValue, scoreEvent,
    utcJdToBjd, sunAltAt, moonPhase, overlapArea, transitFlux,
    WEATHER_MODELS, forecastURL, parseForecast, combineForecasts, cloudWindow, cloudClass, logKey,
    ingressMin, SOURCE_NAMES, normName, parseSchedule, mmagToPpt, reconcile, parseEPW, slimEPW, parseTable, normPriority, parseExoClock, applyProjects, altPrediction,
    planetNights, buildNight, indexOf, trackTarget, chartTrack, propagatedSigmaDays, predictTransits, planFlip, evaluate, greedySchedule, planNight, eventToJSON,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof window !== "undefined" ? window : globalThis);
