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


// ---------------------------------------------------------------- project target lists
{
  const FX = path.join(__dirname, 'fixtures');
  ok(C.normName('WASP-12 b') === C.normName('WASP-12b') && C.normName('HAT-P-7 Ab') === 'hatp7b' && C.normName('WASP-40 b') === 'hatp27b' && C.normName('WASP-400 b') === 'wasp400b', 'name matching incl. aliases');
  const epw = C.parseEPW(fs.readFileSync(path.join(FX, 'epw_sample.json'), 'utf8'));
  const hd = epw.list.find((x) => x.name === 'HD 80606 b');
  ok(hd && hd.obsCount === 16 && Math.abs(hd.ephem.t0 - 2459556.840878566) < 1e-9 && Math.abs(hd.ephem.period - 111.44097616646718) < 1e-9, 'Exoplanet Watch JSON parsed (published structure)');
  const slim = C.parseEPW(JSON.stringify(C.slimEPW(fs.readFileSync(path.join(FX, 'epw_sample.json'), 'utf8'))));
  ok(slim.list.length === epw.list.length && slim.list[1].ephem.t0 === epw.list[1].ephem.t0, 'slim mirror format round-trips');
  const ecCsv = C.parseExoClock(fs.readFileSync(path.join(FX, 'exoclock_sample.csv'), 'utf8'));
  ok(ecCsv.list.length === 100 && ecCsv.list[0].ephem && ecCsv.list[0].priority === 'high', `ExoClock CSV: ${ecCsv.list.length} planets, columns ${JSON.stringify(ecCsv.columns)}`);
  const ecHtml = C.parseExoClock(fs.readFileSync(path.join(FX, 'exoclock_sample.html'), 'utf8'));
  ok(ecHtml.list.length === 30 && ecHtml.list[0].ephem && Math.abs(ecHtml.list[0].ephem.t0Err - 0.00025) < 1e-12, 'ExoClock HTML table with "±" cells, non-targets skipped');
  const ecNames = C.parseExoClock('Planet\tPriority\nWASP-12b\tHigh\nHAT-P-7b\tLow\n');
  ok(ecNames.list.length === 2 && ecNames.list[0].ephem === null, 'ExoClock pasted names + priorities only');
  let threw = false; try { C.parseExoClock('a,b\n1,2'); } catch { threw = true; }
  ok(threw, 'unrecognised table gives a clear error');

  const { planets: P2, stats } = C.applyProjects(cat.planets, { exoclock: ecCsv.list, epw: epw.list }, cfg);
  ok(stats.exoclock.matched === 100 && stats.epw.matched === 100 && stats.epw.unmatched.includes('HD 80606 b'), `matching: ExoClock ${stats.exoclock.matched}/${stats.exoclock.total}, EPW ${stats.epw.matched}/${stats.epw.total}`);
  const q = P2.find((x) => x.exoclock && x.inEPW);
  const qe = ecCsv.list.find((x) => C.normName(x.name) === C.normName(q.name));
  ok(q.ephemSource === 'exoclock' && q.t0 === qe.ephem.t0 && q.ephems.nasa.t0 !== q.t0, 'ExoClock ephemeris preferred, NASA kept for comparison');
  const onlyEpw = P2.find((x) => !x.exoclock && x.inEPW);
  ok(onlyEpw.ephemSource === 'epw' && onlyEpw.projectWeight === 1, 'Exoplanet Watch ephemeris used when no ExoClock entry');
  ok(P2.filter((x) => x.wanted).length === new Set([...ecCsv.list, ...epw.list.filter((x) => x.name !== 'HD 80606 b')].map((x) => C.normName(x.name))).size, 'wanted = in either list');

  let best = null;
  for (const d of ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']) {
    const all = C.planNight(P2, d, C.mergeConfig(cfg, { projects: { show: 'all' } }));
    const wanted = C.planNight(P2, d, cfg);
    const ecOnly = C.planNight(P2, d, C.mergeConfig(cfg, { projects: { show: 'exoclock' } }));
    if (!(wanted.events.every((e) => e.planet.wanted) && ecOnly.events.every((e) => e.planet.exoclock) && all.events.length >= wanted.events.length && wanted.events.length >= ecOnly.events.length)) { best = 'filter'; break; }
    const ev = all.events.find((e) => e.planet.exoclock && e.alts.length);
    if (ev && !best) best = ev;
  }
  ok(best !== 'filter', 'show filter: all ⊇ wanted ⊇ ExoClock');
  ok(best && best !== 'filter', 'found an ExoClock target with alternative predictions');
  if (best && best !== 'filter') {
    ok(best.project_weight === cfg.projects.exoclock_weight[best.planet.exoclock] && best.alts.some((a) => a.source === 'nasa'), `${best.planet.exoclock} target weighted ×${best.project_weight} with NASA comparison (Δ ${best.alts.map((a) => a.deltaMin.toFixed(1) + ' min').join(', ')})`);
    const j = C.eventToJSON(best);
    ok(j.exoclock_priority === best.planet.exoclock && j.ephemeris_source === 'exoclock' && j.other_predictions.length >= 1, 'JSON export carries project fields');
  }
  // deliberately inconsistent EPW ephemeris (+40 min) is flagged
  const shifted = epw.list.find((x) => C.normName(x.name) === C.normName(cat.planets[0].name));
  const pS = C.applyProjects([cat.planets[0]], { epw: [shifted] }, cfg).planets[0];
  const pred = C.predictTransits(pS, 2461380, 2461400)[0];
  const alt = C.altPrediction(pS.ephems.nasa, pS, pred.tc);
  ok(Math.abs((alt.tc - pred.tc) * 1440 + 40) < 1, `alternative prediction Δ ${((alt.tc - pred.tc) * 1440).toFixed(1)} min for a 40-min ephemeris offset`);
}

process.exit(fail ? 1 : 0);
