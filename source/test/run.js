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
// Parity with the Python reference, which never allows a mid-transit flip.
const cfg = C.mergeConfig(C.DEFAULTS, { site: { latitude: 51.5, longitude: -0.1, elevation_m: 50, timezone: 'Europe/London' }, mount: { allow_flip_in_transit: false } });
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

// ---------------------------------------------------------------- ExoClock scheduler (ExoWorlds Spies CSV)
{
  const FX = path.join(__dirname, 'fixtures');
  const S = C.parseSchedule(fs.readFileSync(path.join(FX, 'schedule_sample.csv'), 'utf8'));
  ok(S.events.length === 10 && S.tzOffsetH === 0, `scheduler CSV parsed: ${S.events.length} transits`);
  const f = S.events.find((e) => e.name === 'FAKE-1b');
  ok(f && Math.abs(f.ra - 45) < 1e-6 && Math.abs(f.dec - 70) < 1e-6 && C.isoUTC(f.tMid) === '2026-12-05T23:15:00Z' && f.priority === 'high', 'sexagesimal coords, UTC times and priority');
  const tzShift = C.parseSchedule(fs.readFileSync(path.join(FX, 'schedule_sample.csv'), 'utf8').replace(/UTC\+0\.0/g, 'UTC+1.0'));
  ok(Math.abs((tzShift.events[0].tMid - S.events[0].tMid) * 24 + 1) < 1e-6, 'time-zone offset read from the header');
  let threw = false; try { C.parseSchedule('planet,foo\nx,1'); } catch (e) { threw = /ExoWorlds/.test(e.message); }
  ok(threw, 'non-scheduler CSV rejected with a clear message');
  const cfgS = C.mergeConfig(cfg, {});
  const { planets: PS, stats } = C.applyProjects(cat.planets, { schedule: S.events }, cfgS);
  ok(stats.schedule.matched === 8 && stats.schedule.unmatched.includes('FAKE-1b'), `scheduler planets matched ${stats.schedule.matched}/${stats.schedule.total}`);
  const plan = C.planNight(PS, '2026-12-05', cfgS);
  const rec = plan.reconcile;
  ok(rec.length === 10, `reconciliation covers every scheduled transit (${rec.length})`);
  const shifted = rec.find((r) => r.verdict === 'ok' && r.deltaMin != null && Math.abs(r.deltaMin - 20) < 1.5);
  const warned = shifted && shifted.event.warnings.some((w) => /scheduler puts mid-transit \+2\d min/.test(w));
  const shouldWarn = shifted && Math.abs(shifted.deltaMin) > Math.max(3, 2 * shifted.event.pred.sigmaMin + 1);
  ok(!!shifted && warned === shouldWarn, `20-min scheduler offset reported (Δ ${shifted && shifted.deltaMin.toFixed(1)} min vs ±${shifted && shifted.event.pred.sigmaMin.toFixed(1)} min uncertainty → ${warned ? 'warned' : 'within uncertainty, no warning'})`);
  const tight = C.applyProjects([{ ...shifted.planet.ephems.nasa, ...cat.planets.find((p) => p.name === shifted.planet.name), t0Err: 0.0001, periodErr: 1e-8 }], { schedule: S.events }, cfgS).planets[0];
  const ev2 = C.planNight([tight], '2026-12-05', C.mergeConfig(cfgS, { projects: { show: 'all' } })).events[0];
  ok(ev2 && ev2.warnings.some((w) => /scheduler puts mid-transit/.test(w)), 'same offset on a precise ephemeris is flagged');
  const others = rec.filter((r) => r.verdict === 'ok' && r !== shifted && !r.planet.fixedEvents);
  ok(others.length >= 5 && others.every((r) => Math.abs(r.deltaMin) <= 1), `other scheduled transits agree to the minute (worst ${Math.max(...others.map((r) => Math.abs(r.deltaMin))).toFixed(2)} min)`);
  const big = rec.find((r) => r.sched.name === 'SYN-BIG-1b');
  ok(big && big.verdict === 'rejected' && /9\.5″ aperture/.test(big.reason), 'aperture below ExoClock minimum is rejected');
  const fake = rec.find((r) => r.sched.name === 'FAKE-1b');
  ok(fake && fake.planet.fixedEvents && (fake.verdict === 'ok' || fake.verdict === 'rejected'), `planet missing from catalogue planned from scheduler times (${fake && (fake.reason || 'ok')})`);
  const onlySched = C.planNight(PS, '2026-12-05', C.mergeConfig(cfgS, { projects: { show: 'scheduled' } }));
  ok(onlySched.events.every((e) => e.sched), 'filter: only transits in the schedule');
}

// ---------------------------------------------------------------- meridian flip during the flat bottom
{
  const cfgF = C.mergeConfig(C.DEFAULTS, { site: { latitude: 51.5, longitude: -0.1, elevation_m: 50, timezone: 'Europe/London' } });
  ok(Math.abs(C.ingressMin({ planet: { impact: 0, depthPpt: 10 }, durMin: 180 }) - 16.36) < 0.05, 'ingress duration, central transit (k=0.1, T14=180 min → 16.4 min)');
  ok(C.ingressMin({ planet: { impact: 0.9, depthPpt: 10 }, durMin: 180 }) === null && C.ingressMin({ planet: { impact: null, depthPpt: 10 }, durMin: 180 }) === null, 'grazing or unknown impact parameter → no flat bottom assumed');
  // A planet whose mid-transit is at 22:00 UTC; choose RA so the meridian falls at a chosen time.
  const tc = C.jdFromMs(Date.UTC(2026, 11, 5, 22, 0));
  const raAt = (h, m) => { const jd = C.jdFromMs(Date.UTC(2026, 11, 5, h, m)); const lst = C.lstDeg(jd, -0.1); const p = C.precess(lst, 50, C.ttFromUtc(jd)); return lst - (p.ra - lst); };
  const mk = (name, ra, b) => ({ name, host: name, ra, dec: 50, vmag: 10.5, period: 3, periodErr: 1e-7, t0: C.ttFromUtc(C.bjdToUtcJd(tc, ra, 50)) - (C.bjdToUtcJd(tc, ra, 50) - tc) * 2 - 300 * 3, t0Err: 0.0002, durationH: 4, depthPpt: 15, impact: b });
  // Make t0 consistent: find BJD whose UTC arrival is tc (one fixed-point step is enough).
  const fix = (p) => { let bjd = tc + 69.184 / 86400; for (let i = 0; i < 3; i++) bjd += tc - C.bjdToUtcJd(bjd, p.ra, p.dec); p.t0 = bjd - 300 * p.period; return p; };
  const mid = fix(mk('MID-FLIP b', raAt(22, 0), 0.3)), edge = fix(mk('EDGE-FLIP b', raAt(20, 15), 0.3)), nob = fix(mk('NOB-FLIP b', raAt(22, 0), null));
  const plan = C.planNight([mid, edge, nob], '2026-12-05', cfgF);
  const em = plan.events.find((e) => e.planet === mid);
  ok(em && em.flip.status === 'in_transit' && em.flip.flip >= em.flip.bottomStart && em.flip.flipLatest + 5 / 1440 <= em.flip.bottomEnd, `flip during the flat bottom accepted (flip ${C.isoUTC(em && em.flip.flip)}, bottom ${em && C.isoUTC(em.flip.bottomStart)}–${em && C.isoUTC(em.flip.bottomEnd)})`);
  ok(em && em.flip_penalty === 0.8 && em.warnings.some((w) => /separate baselines/.test(w)), 'mid-transit flip is penalised and flagged for reduction');
  ok(!plan.events.find((e) => e.planet === edge), 'flip that would land in ingress is rejected');
  ok(!plan.events.find((e) => e.planet === nob), 'flip with unknown impact parameter is rejected');
  const off = C.planNight([mid], '2026-12-05', C.mergeConfig(cfgF, { mount: { allow_flip_in_transit: false } }));
  ok(off.events.length === 0, 'setting off → mid-transit flips rejected');
}

// ---------------------------------------------------------------- cloud forecast + log key
{
  const FX = path.join(__dirname, 'fixtures');
  const a = C.parseForecast(fs.readFileSync(path.join(FX, 'openmeteo_a.json'), 'utf8')), b = C.parseForecast(fs.readFileSync(path.join(FX, 'openmeteo_b.json'), 'utf8'));
  ok(a.t.length === 384 && C.isoUTC(a.t[0]) === '2026-12-05T00:00:00Z', 'Open-Meteo unixtime hourly response parsed');
  const iso = C.parseForecast({ hourly: { time: ['2026-12-05T00:00', '2026-12-05T01:00'], cloud_cover: [10, 20] } });
  ok(C.isoUTC(iso.t[1]) === '2026-12-05T01:00:00Z', 'ISO times (timezone GMT) parsed as UTC');
  const sfx = C.parseForecast({ hourly: { time: [1, 2], cloud_cover_ukmo_seamless: [30, 40], cloud_cover_low_ukmo_seamless: [1, 1] } });
  ok(sfx.total[1] === 40, 'model-suffixed keys tolerated');
  let threw = false; try { C.parseForecast({ error: true, reason: 'Cannot initialize model' }); } catch (e) { threw = /initialize/.test(e.message); }
  ok(threw, 'API error reason surfaced');
  const comb = C.combineForecasts([{ model: 'ukmo_seamless', label: 'Met Office', fc: a }, { model: 'ecmwf_ifs025', label: 'ECMWF', fc: b }]);
  const j0 = C.jdFromMs(Date.UTC(2026, 11, 5, 19)), j1 = C.jdFromMs(Date.UTC(2026, 11, 5, 22));
  const w = C.cloudWindow(comb, j0, j1);
  ok(w && w.nModels === 2 && Math.abs(w.perModel.ukmo_seamless - 25) < 1e-9 && Math.abs(w.perModel.ecmwf_ifs025 - 65) < 1e-9 && Math.abs(w.mean - 45) < 1e-9 && Math.abs(w.spread - 40) < 1e-9, `window stats: mean ${w && w.mean}%, spread ${w && w.spread}`);
  ok(C.cloudWindow(comb, C.jdFromMs(Date.UTC(2027, 0, 10)), C.jdFromMs(Date.UTC(2027, 0, 11))) === null, 'beyond the forecast → null');
  ok(C.cloudClass(10) === 'clear' && C.cloudClass(40) === 'mixed' && C.cloudClass(80) === 'cloudy', 'cloud classes');
  const u = C.forecastURL(51.64123, -0.34972, 'ukmo_seamless');
  ok(/latitude=51\.64&longitude=-0\.35&/.test(u) && /models=ukmo_seamless/.test(u) && /timeformat=unixtime/.test(u), 'site rounded to 0.01° in the request');
  const tc = C.jdFromMs(Date.UTC(2026, 11, 5, 21, 49));
  ok(C.logKey('WASP-12 b', tc) === C.logKey('WASP-12b', tc + 2 / 1440) && C.logKey('WASP-12 b', tc) !== C.logKey('WASP-12 b', tc + 1.09), 'log key: same transit across name styles and small time shifts, different transits differ');
}

// ---------------------------------------------------------------- planet search
{
  const p = cat.planets.find((x) => x.name === 'SYN-662 b');
  const r = C.planetNights(p, '2026-12-05', 30, cfg);
  const first = r.nights.find((x) => x.date === '2026-12-05');
  const ev = C.planNight([p], '2026-12-05', C.mergeConfig(cfg, { projects: { show: 'all' } })).events[0];
  ok(first && first.event && ev && Math.abs(first.event.pred.tc - ev.pred.tc) < 1e-9 && first.event.score === ev.score, 'planet search agrees with the night plan');
  ok(r.nights.length >= 6 && r.nights.every((x) => (x.event ? !x.reason : !!x.reason)), `every transit has a verdict (${r.nights.length} in 30 nights)`);
  ok(new Set(r.nights.map((x) => Math.round(x.pred.tc * 1440))).size === r.nights.length, 'no transit listed twice');
  const south = { ...p, name: 'SOUTH b', dec: -40 };
  ok(C.planetNights(south, '2026-12-05', 10, cfg).neverHigh === true, 'never-high planet reported');
}

// ---------------------------------------------------------------- BJD round trip, light-curve model, phases
{
  let worst = 0;
  for (const [ra, dec] of [[10, 60], [200, 20], [300, -10], [85, 85]]) for (const bjd of [2461000.3, 2461100.7, 2461200.1, 2461300.9]) {
    worst = Math.max(worst, Math.abs(C.utcJdToBjd(C.bjdToUtcJd(bjd, ra, dec), ra, dec) - bjd) * 86400);
  }
  ok(worst < 0.5, `UTC → BJD_TDB inverts BJD → UTC (worst ${worst.toFixed(3)} s)`);
  const b = A.bjd[0]; ok(Math.abs((C.utcJdToBjd(b.utc_jd, b.ra, b.dec) - b.bjd) * 86400) < 10, 'UTC → BJD_TDB agrees with astropy');
  ok(Math.abs(C.overlapArea(0, 0.1) - Math.PI * 0.01) < 1e-12 && C.overlapArea(1.2, 0.1) === 0 && Math.abs(C.overlapArea(1, 0.1) - Math.PI * 0.01 / 2) < 2e-3, 'circle overlap area');
  const k = 0.1, T = 0.12, f0 = C.transitFlux(0, 0, T, k, 0, 0, 0), fOut = C.transitFlux(0.07, 0, T, k, 0);
  ok(Math.abs(1 - f0 - k * k) < 1e-9 && fOut === 1, 'uniform-disc depth = k² and flat outside the transit');
  ok(C.transitFlux(0, 0, T, k, 0) < C.transitFlux(0, 0, T, k, 0.8), 'limb darkening: central transit deeper than high-impact');
  const ph = C.moonPhase(C.jdFromMs(Date.UTC(2026, 11, 1, 0)));
  ok(ph.illum >= 0 && ph.illum <= 1 && typeof ph.waxing === 'boolean', `moon phase ${Math.round(ph.illum * 100)}% ${ph.waxing ? 'waxing' : 'waning'}`);
  ok(C.sunAltAt(C.jdFromMs(Date.UTC(2026, 5, 21, 12)), 51.5, -0.1) > 55 && C.sunAltAt(C.jdFromMs(Date.UTC(2026, 11, 21, 0)), 51.5, -0.1) < -50, 'sun altitude noon/midnight');
}

process.exit(fail ? 1 : 0);
