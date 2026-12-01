// Core tests: astronomy accuracy vs astropy, planner parity vs the Python reference, unit checks.
const C = require('../src/core.js'); const fs = require('fs'); const path = require('path');
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const REF = path.join(__dirname, 'ref');
const maxAbs = (a) => Math.max(...a.map(Math.abs));

// ---------------------------------------------------------------- astronomy vs astropy
const A = JSON.parse(fs.readFileSync(path.join(REF, 'astro.json')));
const sunErr = [], moonErr = [], starErr = [], azErr = [];
A.jd.forEach((jd, i) => {
  const tt = C.ttFromUtc(jd), lst = C.lstDeg(jd, A.lon);
  const s = C.sunPosition(tt); sunErr.push(C.altAz(s.ra, s.dec, lst, A.lat).alt - A.sun_alt[i]);
  const m = C.moonPosition(tt); const ma = C.altAz(m.ra, m.dec, lst, A.lat).alt;
  moonErr.push(ma - Math.asin(6378.14 / m.dist) * C.R2D * Math.cos(ma * C.D2R) - A.moon_alt[i]);
  for (const st of A.stars) {
    const p = C.precess(st.ra, st.dec, tt), aa = C.altAz(p.ra, p.dec, lst, A.lat);
    starErr.push(aa.alt - st.alt[i]);
    if (st.alt[i] > 5 && st.alt[i] < 85) azErr.push(((aa.az - st.az[i] + 540) % 360) - 180);
  }
});
ok(maxAbs(sunErr) < 0.05, `Sun altitude max error ${maxAbs(sunErr).toFixed(4)}°`);
ok(maxAbs(moonErr) < 0.3, `Moon altitude max error ${maxAbs(moonErr).toFixed(3)}°`);
ok(maxAbs(starErr) < 0.05, `star altitude max error ${maxAbs(starErr).toFixed(4)}° (2 years, 4 stars)`);
ok(maxAbs(azErr) < 0.1, `star azimuth max error ${maxAbs(azErr).toFixed(4)}°`);
const bErr = A.bjd.map((b) => (C.bjdToUtcJd(b.bjd, b.ra, b.dec) - b.utc_jd) * 86400);
ok(maxAbs(bErr) < 10, `BJD_TDB → UTC max error ${maxAbs(bErr).toFixed(2)} s`);

// ---------------------------------------------------------------- planner parity vs Python
const cat = C.parseCatalog(fs.readFileSync(path.join(REF, 'synthetic.csv'), 'utf8'));
ok(cat.planets.length === 1200 && cat.skipped.length === 0, `catalogue parsed: ${cat.planets.length} planets`);
const cfg = C.mergeConfig(C.DEFAULTS, { site: { latitude: 51.5, longitude: -0.1, elevation_m: 50, timezone: 'Europe/London' } });
for (const d of ['2026-01-15', '2026-06-21', '2026-12-05']) {
  const ref = JSON.parse(fs.readFileSync(path.join(REF, `plan_${d}.json`)));
  const t0 = Date.now(); const plan = C.planNight(cat.planets, d, cfg); const ms = Date.now() - t0;
  if (ref.dark_start) ok(Math.abs(plan.night.darkStart - ref.dark_start) * 1440 <= 2.01 && Math.abs(plan.night.darkEnd - ref.dark_end) * 1440 <= 2.01,
    `${d} dark window matches (${C.isoUTC(plan.night.darkStart)} – ${C.isoUTC(plan.night.darkEnd)})`);
  const js = new Map(plan.events.map((e) => [e.planet.name, e])), py = new Map(ref.events.map((e) => [e.planet, e]));
  const both = [...py.keys()].filter((k) => js.has(k));
  const onlyPy = [...py.keys()].filter((k) => !js.has(k)), onlyJs = [...js.keys()].filter((k) => !py.has(k));
  ok(onlyPy.length + onlyJs.length <= Math.max(1, Math.ceil(0.1 * py.size)), `${d} same events: ${both.length} shared, only-Python [${onlyPy}], only-JS [${onlyJs}] (${ms} ms)`);
  let worstTc = 0, worstScore = 0, flips = 0;
  for (const k of both) {
    const a = js.get(k), b = py.get(k);
    worstTc = Math.max(worstTc, Math.abs(Date.parse(C.isoUTC(a.pred.tc)) - Date.parse(b.tc_utc)) / 1000);
    worstScore = Math.max(worstScore, Math.abs(a.score - b.score) / b.score);
    if (a.flip.status !== b.meridian_flip.status) flips++;
  }
  if (both.length) {
    ok(worstTc <= 10, `${d} mid-transit agreement: worst ${worstTc.toFixed(0)} s`);
    ok(worstScore < 0.05, `${d} score agreement: worst ${(100 * worstScore).toFixed(1)}%`);
    ok(flips === 0, `${d} meridian-flip decisions agree`);
  }
}

// ---------------------------------------------------------------- units
ok(Math.abs(C.propagatedSigmaDays(0.003, 0.0004, 10) - 0.005) < 1e-12, 'sigma propagation');
ok(C.timingValue(0) === 0.25 && Math.abs(C.timingValue(1 / 12) - 1) < 1e-9, 'timing value floor and ExoClock anchor');
const mcfg = C.mergeConfig(cfg, { horizon: { min_altitude_deg: 25, mask: [[350, 20], [10, 40]] } });
ok(Math.abs(C.horizonLimit(0, mcfg) - 30) < 1e-9 && C.horizonLimit(350, mcfg) === 25 && C.horizonLimit(10, mcfg) === 40, 'horizon mask wraps through north; min altitude acts as floor');
ok(C.localToUtcMs(2026, 7, 1, 12, 0, 'Europe/London') === Date.UTC(2026, 6, 1, 11, 0), 'BST local noon → 11:00 UTC');
ok(C.localToUtcMs(2026, 12, 1, 12, 0, 'Europe/London') === Date.UTC(2026, 11, 1, 12, 0), 'GMT local noon → 12:00 UTC');
const demo = C.parseCatalog(C.demoCatalog(300));
ok(demo.planets.length === 300 && demo.planets[0].name.startsWith('DEMO-'), 'demo catalogue generates');
const q = C.parseCatalog('pl_name,ra,dec,pl_orbper,pl_tranmid,pl_trandur,pl_orbpererr1,pl_tranmiderr1\n"WASP-1, b",1,2,3,2459000,2,0.0001,0.001\n');
ok(q.planets[0] && q.planets[0].name === 'WASP-1, b', 'quoted CSV fields');

process.exit(fail ? 1 : 0);
