"""Playwright UI test against the built single file and a mock NINA (Advanced API)."""
import asyncio, json, subprocess, sys, time
from pathlib import Path
from playwright.async_api import async_playwright

T = Path(__file__).parent; OUT = Path("/tmp/tp_shots"); OUT.mkdir(exist_ok=True)
URL = (T.parent / "dist/Transit-Planner.html").resolve().as_uri()
LOG = Path("/tmp/tp_nina.log")
FAIL = []
def ok(c, m): print(("PASS " if c else "FAIL ") + m); (None if c else FAIL.append(m))

CORS_SERVER = """
import sys, http.server, functools
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self): self.send_header('Access-Control-Allow-Origin', '*'); super().end_headers()
    def translate_path(self, path):
        if path.startswith('/catalog.csv'): return sys.argv[1] + '/synthetic.csv'
        if path.startswith('/v1/forecast') and 'models=ukmo_seamless' in path: return sys.argv[1] + '/../fixtures/openmeteo_a.json'
        if path.startswith('/v1/forecast') and 'models=ecmwf_ifs025' in path: return sys.argv[1] + '/../fixtures/openmeteo_b.json'
        return sys.argv[1] + '/__none__'
http.server.ThreadingHTTPServer(('127.0.0.1', 18731), H).serve_forever()
"""
AUTO_CONFIRM = """
(() => { const o = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { o.call(this); if (this.id === 'dlgConfirm') setTimeout(() => document.getElementById('btnConfirmOk').click(), 50); }; })();
"""

async def main():
    LOG.write_text("")
    nina = subprocess.Popen([sys.executable, str(T / "nina_mock.py"), "cors", str(LOG)])
    files = subprocess.Popen([sys.executable, "-c", CORS_SERVER, str(T / "ref")]); time.sleep(0.8)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            pg = await b.new_page(viewport={"width": 1600, "height": 1100})
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("console", lambda m: m.type == "error" and "1888" not in m.text and "Failed to load resource" not in m.text and "blocked by CORS policy" not in m.text and errs.append(m.text))
            await pg.add_init_script(AUTO_CONFIRM)
            await pg.goto(URL)
            await pg.wait_for_timeout(800)
            ok(await pg.is_visible("#needSetup"), "fresh start shows setup card")
            ok("connected" in (await pg.inner_text("#ninaText")), "NINA pill shows connected")
            await pg.screenshot(path=OUT / "0_setup.png")

            # Import site + horizon + flip from NINA
            await pg.click("nav button[data-tab=settings]"); await pg.click("#btnNinaImport"); await pg.wait_for_timeout(600)
            cfg = await pg.evaluate("App.S.cfg")
            ok(abs(cfg["site"]["latitude"] - 52.205) < 1e-6 and cfg["mount"]["flip_minutes_after_meridian_max"] == 20, "NINA import: site and flip limits")
            ok(36 <= len(cfg["horizon"]["mask"]) <= 72, f"NINA import: horizon downsampled to {len(cfg['horizon']['mask'])} points")
            ok(await pg.input_value("#f_site_latitude") == "52.205", "settings form refreshed after import")

            # Settings round trip with validation
            await pg.fill("#f_horizon_min_altitude_deg", "35"); await pg.click("#btnSave")
            ok((await pg.evaluate("App.S.cfg.horizon.min_altitude_deg")) == 35, "settings save")
            await pg.fill("#f_site_timezone", "Mars/Olympus"); await pg.click("#btnSave")
            ok((await pg.evaluate("App.S.cfg.site.timezone")) != "Mars/Olympus", "bad time zone rejected")
            await pg.fill("#f_site_timezone", "Europe/London"); await pg.fill("#f_horizon_min_altitude_deg", "40"); await pg.click("#btnSave")

            # Demo catalogue → night plan
            await pg.click("nav button[data-tab=catalog]"); await pg.click("#btnDemo"); await pg.wait_for_timeout(500)
            await pg.fill("#nightDate", "2026-12-05"); await pg.dispatch_event("#nightDate", "change"); await pg.wait_for_timeout(500)
            n = await pg.evaluate("App.S.plan.events.length")
            ok(n > 3, f"demo plan has {n} events")
            ok(await pg.is_visible(".demo-banner"), "demo banner visible")
            rows = await pg.locator("#rankTable tbody tr").count()
            ok(rows == min(n, 60), f"ranked table rows {rows}")
            ok(await pg.is_visible("#altCanvas"), "detail chart shown for default selection")
            await pg.screenshot(path=OUT / "1_night.png", full_page=True)

            # select via table and keyboard
            await pg.click("#rankTable tbody tr:nth-child(3)")
            sel3 = await pg.evaluate("App.S.plan.events.indexOf(App.S.sel)")
            ok(sel3 == 2, "row click selects")
            await pg.keyboard.press("ArrowDown")
            ok((await pg.evaluate("App.S.plan.events.indexOf(App.S.sel)")) == 3, "arrow key moves selection")
            # chart views: light curve, 3D sky dome, 3D orbit – in the full-width chart card
            ok(await pg.evaluate("document.getElementById('chartCard').getBoundingClientRect().width > document.getElementById('detail').getBoundingClientRect().width * 1.5"), "chart card is wider than the detail panel")
            for v, shot in [("alt", "17_altitude"), ("lc", "13_lightcurve"), ("sky", "14_sky"), ("orbit", "15_orbit")]:
                await pg.click(f"#chartCard .vtabs button[data-v={v}]"); await pg.wait_for_timeout(900)
                ok(await pg.evaluate(f"App.S.view === '{v}' && document.querySelector('#chartCard .vtabs button.on').dataset.v === '{v}'"), f"view tab {v}")
                if v in ("sky", "orbit") and await pg.evaluate("App.T3.failed || !window.THREE"):
                    print("SKIP no WebGL here – flat fallback shown")
                elif v in ("sky", "orbit"):
                    ok(await pg.evaluate("!!App.T3.scene && !document.getElementById('glBox').hidden && document.getElementById('altCanvas').hidden"), f"{v}: 3D scene rendered")
                await pg.locator("#chartCard").screenshot(path=OUT / f"{shot}.png")
            if await pg.evaluate("!App.T3.failed && !!window.THREE"):
                await pg.click("#chartCard .vtabs button[data-v=sky]"); await pg.wait_for_timeout(600)
                ok(not await pg.is_hidden("#chartTime"), "sky: time slider shown")
                mn = await pg.evaluate("+document.getElementById('chartSlider').min")
                await pg.evaluate(f"(() => {{ const s = document.getElementById('chartSlider'); s.value = {mn} + 0.1; s.dispatchEvent(new Event('input')); }})()"); await pg.wait_for_timeout(200)
                ok("at" in await pg.inner_text("#skyNow") and ":" in await pg.inner_text("#chartTimeLabel"), "time slider moves the target and updates the readout")
                hit = await pg.evaluate("""(() => { const T = App.T3, r = T.r.domElement.getBoundingClientRect();
                    for (const m of T.pick) { if (m.userData.e === App.S.sel) continue; const p = m.userData.mid.clone().project(T.cam);
                      if (Math.abs(p.x) < 0.9 && Math.abs(p.y) < 0.9) return {x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height, name: m.userData.e.planet.name}; } return null; })()""")
                if hit:
                    await pg.mouse.click(hit["x"], hit["y"]); await pg.wait_for_timeout(600)
                    ok(await pg.evaluate("App.S.sel.planet.name") == hit["name"], "clicking another track in the 3D sky selects it")
                else:
                    print("SKIP no other planned track visible to click")
            await pg.click("#btnChartFull"); await pg.wait_for_timeout(700)
            ok(await pg.evaluate("document.getElementById('chartCard').classList.contains('full') && (App.T3.failed || App.T3.r.getSize(new THREE.Vector2()).y > 500)"), "chart full screen")
            await pg.screenshot(path=OUT / "18_sky_full.png")
            await pg.keyboard.press("Escape"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("!document.getElementById('chartCard').classList.contains('full')"), "Esc leaves full screen")
            ok(await pg.evaluate("localStorage.getItem('tp.view')") == '"sky"', "chosen chart view is remembered")
            await pg.click("#chartCard .vtabs button[data-v=alt]")
            ok(await pg.evaluate("document.querySelector('header').dataset.sky !== undefined"), "header follows the sky colour")
            # EXOTIC hand-off
            await pg.click("#detail details.after summary")
            async with pg.expect_download() as dl:
                await pg.click("#btnInits")
            ini = json.loads(Path(await (await dl.value).path()).read_text())
            sel = await pg.evaluate("({name: App.S.sel.planet.name, P: App.S.sel.planet.period, lat: App.S.cfg.site.latitude})")
            pp, ui = ini["planetary_parameters"], ini["user_info"]
            ok(pp["Planet Name"] == sel["name"] and pp["Orbital Period (days)"] == sel["P"] and len(pp["Target Star RA"].split(":")) == 3 and pp["Target Star Dec"][0] in "+-", "inits.json: planet, period, sexagesimal coordinates")
            ok(abs(float(ui["Obs. Latitude"]) - sel["lat"]) < 1e-3 and ui["Camera Type (CCD or DSLR)"] == "CCD" and ui["Filter Name (aavso.org/filters)"] == "TR" and ui["Comparison Star(s) X & Y Pixel"].startswith("[["), "inits.json: site, camera, filter, EXOTIC pixel format")
            ok("exotic -" in await pg.inner_text("#detail pre.cmd"), "EXOTIC commands shown")

            # NINA actions
            LOG.write_text("")
            await pg.click("#btnFrame"); await pg.wait_for_timeout(300)
            await pg.click("#btnSlew"); await pg.wait_for_timeout(500)
            await pg.click("#btnSeqTarget"); await pg.wait_for_timeout(300)
            calls = [json.loads(l) for l in LOG.read_text().splitlines()]
            paths = [c["path"] for c in calls]
            sel = await pg.evaluate("({ra: App.S.sel.planet.ra, dec: App.S.sel.planet.dec, name: App.S.sel.planet.name})")
            fc = next((c for c in calls if c["path"].endswith("set-coordinates")), {})
            ok(abs(float(fc.get("RAangle", -1)) - sel["ra"]) < 1e-6 and abs(float(fc.get("DecAngle", -99)) - sel["dec"]) < 1e-6, "framing coordinates sent in degrees")
            ok(any(c["path"].endswith("framing/slew") and c.get("slew_option") == "Center" for c in calls), "slew & centre after confirm")
            st = next((c for c in calls if c["path"].endswith("set-target")), {})
            ok(st.get("name") == sel["name"] and st.get("index") == "0", "sequence target set")

            # night navigation + exports
            await pg.click("#btnNext"); await pg.wait_for_timeout(300)
            ok((await pg.input_value("#nightDate")) == "2026-12-06", "next night")
            async with pg.expect_download() as dl:
                await pg.click("#btnExportJSON")
            data = json.loads(Path(await (await dl.value).path()).read_text())
            ok(data["night"] == "2026-12-06" and len(data["events"]) == await pg.evaluate("App.S.plan.events.length") and "tc_utc" in data["events"][0], "plan JSON export")

            # week
            await pg.click("nav button[data-tab=week]"); await pg.click("#btnWeek")
            await pg.wait_for_function("document.querySelectorAll('#weekTable tbody tr').length === 7", timeout=60000)
            ok(await pg.locator("#weekTable .best").count() == 1, "week view marks best night")
            await pg.screenshot(path=OUT / "2_week.png", full_page=True)
            await pg.click("#btnCal")
            await pg.wait_for_function("document.querySelectorAll('#calGrid button.calcell[data-d]').length === 30", timeout=90000)
            ok(await pg.locator("#calGrid .moonico").count() == 30, "30-night calendar with moon phases")
            await pg.locator("#calGrid").screenshot(path=OUT / "16_calendar.png")
            await pg.click("#weekTable tbody tr:nth-child(3)")
            ok((await pg.input_value("#nightDate")) == "2026-12-08", "week row opens that night")

            # night mode
            await pg.click("#btnNight"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("document.documentElement.classList.contains('night')"), "night mode toggles")
            await pg.screenshot(path=OUT / "3_night_mode.png", full_page=True)
            await pg.click("#btnNight")

            # CSV import of a real-format file (persisted) and reload
            await pg.click("nav button[data-tab=catalog]")
            await pg.set_input_files("#fileCSV", str(T / "ref/synthetic.csv")); await pg.wait_for_timeout(600)
            ok((await pg.evaluate("App.S.planets.length")) == 1200 and not await pg.is_visible(".demo-banner"), "CSV import replaces demo")
            # catalogue download: weekly copy first, falls back on failure (served by a local CORS server)
            await pg.click("nav button[data-tab=settings]")
            await pg.fill("#f_app_mirrorURL", "http://127.0.0.1:18731/catalog.csv"); await pg.click("#btnSave")
            await pg.click("nav button[data-tab=catalog]"); await pg.click("#btnFetchMirror")
            await pg.wait_for_function("App.S.catMeta && App.S.catMeta.source.includes('weekly copy')", timeout=15000)
            ok((await pg.evaluate("App.S.basePlanets.length")) == 1200, "Update catalogue loads the weekly copy")
            await pg.click("nav button[data-tab=settings]")
            await pg.fill("#f_app_mirrorURL", "http://127.0.0.1:18731/missing.csv"); await pg.click("#btnSave")
            await pg.click("nav button[data-tab=catalog]"); await pg.click("#btnFetchMirror")
            await pg.wait_for_function("document.getElementById('toast').textContent.includes(\"Couldn't download the catalogue\")", timeout=30000)
            ok((await pg.evaluate("App.S.basePlanets.length")) == 1200, "failed download keeps the existing catalogue and explains both failures")
            # cloud forecast (opt-in) against a mock Open-Meteo: two models answer, two fail
            await pg.click("nav button[data-tab=tonight]")
            await pg.fill("#nightDate", "2026-12-05"); await pg.dispatch_event("#nightDate", "change"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("!App.S.comb && !document.body.classList.contains('wx-on')"), "forecast is off by default (no Cloud column)")
            await pg.evaluate("App.S.app.weatherBase = 'http://127.0.0.1:18731/v1/forecast'")
            ok(await pg.is_visible("#tab-tonight .wxprompt"), "forecast-off prompt shown on the Night plan")
            await pg.click("#tab-tonight .wxprompt button[data-wx=on]")
            await pg.wait_for_function("App.S.comb && App.S.comb.models.length === 2", timeout=15000)
            ok(not await pg.is_visible("#tab-tonight .wxprompt"), "prompt's Turn on enables the forecast and hides itself")
            ok(await pg.evaluate("JSON.stringify(App.S.forecast.failed)") == '["DWD ICON","NOAA GFS"]', "partial forecast failure tolerated and reported")
            ok(await pg.evaluate("App.S.forecast.lat === +App.S.cfg.site.latitude.toFixed(2) && App.S.forecast.lon === +App.S.cfg.site.longitude.toFixed(2)"), "request used the site rounded to 0.01°")
            await pg.click("nav button[data-tab=tonight]"); await pg.wait_for_timeout(300)
            ok(await pg.is_visible("#rankTable th.wx") and await pg.evaluate("App.S.plan.events.some(e => e.cloud && e.cloud.nModels === 2)"), "Cloud column and per-transit cloud shown")
            ok("Met Office" in await pg.inner_text("#wxStatus") and "unavailable: DWD ICON" in await pg.inner_text("#wxStatus"), "forecast source line")
            await pg.click("nav button[data-tab=week]"); await pg.wait_for_timeout(2500)
            ok(await pg.locator("#weekTable td.wx .cl").count() >= 5 and " of " in await pg.inner_text("#weekTable"), "Week ahead shows cloud and expected value")
            await pg.screenshot(path=OUT / "8_week_clouds.png", full_page=True)
            await pg.click("nav button[data-tab=tonight]"); await pg.wait_for_timeout(300)
            await pg.screenshot(path=OUT / "9_night_clouds.png", full_page=True)
            # observation log
            await pg.click("#rankTable tbody tr:nth-child(1)"); await pg.wait_for_timeout(200)
            name = await pg.evaluate("App.S.sel.planet.name")
            await pg.click("#detail button[data-st=observed]"); await pg.wait_for_timeout(200)
            ok("observed" in await pg.inner_text("#rankTable tbody tr:nth-child(1)"), "logged status shows in the table")
            await pg.check("#logAavso"); await pg.wait_for_timeout(200)
            await pg.fill("#logNote", "test note, clear sky"); await pg.dispatch_event("#logNote", "change"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("App.S.log.length === 1 && App.S.log[0].status === 'submitted' && App.S.log[0].aavso && App.S.log[0].note === 'test note, clear sky'"), "AAVSO tick marks it submitted, note saved")
            await pg.click("nav button[data-tab=log]")
            ok(name in await pg.inner_text("#logTable") and "1</b> submitted to AAVSO" in await pg.inner_html("#logSummary"), "Log tab lists the entry and counts it")
            await pg.screenshot(path=OUT / "10_log.png", full_page=True)
            async with pg.expect_download() as dl:
                await pg.click("#btnLogJSON")
            logfile = Path(await (await dl.value).path()); logdata = json.loads(logfile.read_text())
            ok(len(logdata["log"]) == 1, "log export")
            await pg.click("#logTable button[data-del]"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("App.S.log.length") == 0, "delete (after confirm)")
            await pg.set_input_files("#fileLog", str(logfile)); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("App.S.log.length") == 1, "log import restores the entry")
            await pg.click("#logTable tbody tr:nth-child(1) td:nth-child(2)"); await pg.wait_for_timeout(400)
            ok(await pg.evaluate("App.S.date") == "2026-12-05" and await pg.evaluate("App.S.sel && App.S.sel.planet.name") == name, "clicking a log row opens that transit")
            # session view (clock pinned to 19:30 UTC on the test night)
            await pg.evaluate("App.S.nowOverride = Date.UTC(2026, 11, 5, 19, 30)")
            await pg.keyboard.press("s"); await pg.wait_for_timeout(1300)
            ok(await pg.is_visible("#session"), "S opens the session view")
            body = await pg.inner_text("#sessBody")
            first = await pg.evaluate("(() => { const P = App.S.plan; const l = P.schedule.length ? P.schedule : P.events; const now = Date.UTC(2026,11,5,19,30)/86400000 + 2440587.5; return (l.find(e => now >= e.obsStart - 15/1440 && now <= e.obsEnd) || l.filter(e => e.obsStart > now).sort((a,b)=>a.obsStart-b.obsStart)[0]).planet.name; })()")
            ok(first in body and ("Ingress" in body or "Start imaging" in body) and ":" in await pg.inner_text(".sess-big"), f"session follows the plan ({first}) with a countdown")
            ok("19:30:00" in await pg.inner_text("#sessClock"), "session clock")
            await pg.click("#sessAlerts"); await pg.wait_for_timeout(300)
            nxt = await pg.evaluate("(() => { const e = App.S.sessCurrent; const now = Date.UTC(2026,11,5,19,30)/86400000 + 2440587.5; const t = [e.obsStart - 10/1440, e.obsStart, e.pred.ingress, e.pred.egress, e.obsEnd].filter(x => x > now).sort((a,b)=>a-b)[0]; return (t - 2440587.5) * 86400000 + 5000; })()")
            await pg.evaluate(f"App.S.nowOverride = {nxt}"); await pg.wait_for_timeout(1500)
            ok("🔔" in await pg.inner_text("#toast"), "alert fires when a step is reached")
            await pg.click("#sessBody button[data-sa=observed]"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("App.S.log.some(x => x.planet === App.S.sessCurrent.planet.name && x.status === 'observed')"), "Mark observed from the session view")
            ok(await pg.locator("#sessBody .sess-ring").count() == 1, "session countdown ring")
            await pg.screenshot(path=OUT / "11_session.png", full_page=False)
            await pg.keyboard.press("Escape"); await pg.wait_for_timeout(200)
            ok(not await pg.is_visible("#session"), "Esc closes the session view")
            await pg.evaluate("App.S.nowOverride = undefined; App.S.sessAlerts = false")
            # planet search
            await pg.keyboard.press("/"); await pg.wait_for_timeout(200)
            ok(await pg.evaluate("document.activeElement.id") == "findInput", "/ jumps to Find a planet")
            await pg.fill("#findInput", "SYN-662"); await pg.press("#findInput", "Enter"); await pg.wait_for_timeout(800)
            rows = await pg.locator("#findTable tbody tr").count()
            ok(rows >= 4 and "observable" in await pg.inner_text("#findResult"), f"planet search lists {rows} transits with verdicts")
            await pg.screenshot(path=OUT / "12_find.png", full_page=True)
            await pg.click("#findTable tbody tr:not(.zero)"); await pg.wait_for_timeout(500)
            ok(await pg.evaluate("App.S.sel && App.S.sel.planet.name === 'SYN-662 b'") and await pg.is_visible("#tab-tonight"), "clicking a result opens that transit")
            # turn the forecast off again for the remaining steps
            await pg.click("nav button[data-tab=settings]"); await pg.select_option("#f_app_weather", "0"); await pg.click("#btnSave"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("!document.body.classList.contains('wx-on')"), "turning the forecast off hides cloud columns")
            await pg.click("nav button[data-tab=catalog]")
            # project target lists
            await pg.set_input_files("#fileEPW", str(T / "fixtures/epw_sample.json")); await pg.wait_for_timeout(500)
            ok("101" in await pg.inner_text("#epwStatus") and "100" in await pg.inner_text("#epwStatus"), "Exoplanet Watch list imported and matched")
            await pg.set_input_files("#fileEC", str(T / "fixtures/exoclock_sample.csv")); await pg.wait_for_timeout(500)
            ok("100" in await pg.inner_text("#ecStatus") and "Ephemerides for 100" in await pg.inner_text("#ecStatus"), "ExoClock CSV imported with ephemerides")
            await pg.click("#btnEcPaste"); await pg.fill("#pasteText", (T / "fixtures/exoclock_sample.html").read_text()); await pg.click("#btnPasteOk"); await pg.wait_for_timeout(400)
            ok("30" in await pg.inner_text("#ecStatus"), "ExoClock pasted HTML table imported")
            await pg.set_input_files("#fileEC", str(T / "fixtures/exoclock_sample.csv")); await pg.wait_for_timeout(400)
            await pg.click("nav button[data-tab=tonight]")
            found = False
            for d in ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]:
                await pg.fill("#nightDate", d); await pg.dispatch_event("#nightDate", "change"); await pg.wait_for_timeout(300)
                if await pg.evaluate("App.S.plan.events.some(e => e.planet.exoclock)"): found = True; break
            ok(found, "night plan contains ExoClock targets")
            ok(await pg.evaluate("App.S.plan.events.every(e => e.planet.wanted)"), "default view shows only wanted transits")
            ok(await pg.locator("#rankTable tbody .tag.epw, #rankTable tbody [class*='p-']").count() > 0, "Wanted-by badges shown")
            idx = await pg.evaluate("App.S.plan.events.findIndex(e => e.planet.exoclock)")
            await pg.click(f"#rankTable tbody tr[data-i='{idx}']")
            ok(await pg.is_visible("table.preds") and "NASA Archive" in await pg.inner_text("table.preds"), "detail shows each ephemeris source")
            await pg.screenshot(path=OUT / "5_projects.png", full_page=True)
            n_wanted = await pg.evaluate("App.S.plan.events.length")
            await pg.select_option("#showFilter", "all"); await pg.wait_for_timeout(300)
            n_all = await pg.evaluate("App.S.plan.events.length")
            await pg.select_option("#showFilter", "exoclock"); await pg.wait_for_timeout(300)
            n_ec = await pg.evaluate("App.S.plan.events.length")
            ok(n_all >= n_wanted >= n_ec and await pg.evaluate("App.S.plan.events.every(e => e.planet.exoclock)"), f"filter all {n_all} ≥ wanted {n_wanted} ≥ ExoClock {n_ec}")
            await pg.select_option("#showFilter", "wanted")
            # the Week ahead uses (and can change) the same filter
            await pg.click("nav button[data-tab=week]")
            ok(await pg.input_value("#weekFilter") == "wanted", "week view shows the shared filter")
            await pg.select_option("#weekFilter", "exoclock"); await pg.wait_for_timeout(1500)
            ok(await pg.input_value("#showFilter") == "exoclock" and await pg.evaluate("App.S.cfg.projects.show") == "exoclock", "changing it in Week ahead updates the Night plan filter")
            ok(await pg.evaluate("[...App.S.weekCache.values()].every(P => P.events.every(e => e.planet.exoclock))"), "week plans respect the filter")
            await pg.select_option("#weekFilter", "wanted"); await pg.wait_for_timeout(800)
            await pg.click("nav button[data-tab=tonight]")
            await pg.click("nav button[data-tab=settings]"); await pg.select_option("#f_projects_ephemeris_order", "nasa"); await pg.click("#btnSave"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("App.S.planets.filter(p => p.exoclock).every(p => p.ephemSource === 'nasa')"), "ephemeris preference setting applies")
            await pg.select_option("#f_projects_ephemeris_order", "exoclock,epw,nasa"); await pg.click("#btnSave")
            # ExoClock scheduler CSV
            await pg.click("nav button[data-tab=catalog]")
            await pg.set_input_files("#fileSCH", str(T / "fixtures/schedule_sample.csv")); await pg.wait_for_timeout(500)
            ok("10" in await pg.inner_text("#schStatus") and "planned from the scheduler" in await pg.inner_text("#schStatus"), "scheduler CSV imported")
            await pg.click("nav button[data-tab=tonight]")
            await pg.fill("#nightDate", "2026-12-05"); await pg.dispatch_event("#nightDate", "change"); await pg.wait_for_timeout(400)
            ok(await pg.is_visible("#recCard") and await pg.locator("#recTable tbody tr").count() == 10, "schedule reconciliation card lists tonight's scheduled transits")
            ok("aperture" in await pg.inner_text("#recTable") and "past the meridian" in await pg.inner_text("#recTable"), "rejections explained (aperture, flip)")
            ok(await pg.locator("#rankTable tbody .tag.sch").count() > 0, "Sched badges on matching transits")
            await pg.click("#recTable tbody tr:nth-child(1)"); await pg.wait_for_timeout(200)
            ok("ExoClock scheduler" in await pg.inner_text("#detail"), "detail compares with the scheduler's mid-time")
            await pg.select_option("#showFilter", "scheduled"); await pg.wait_for_timeout(300)
            ok(await pg.evaluate("App.S.plan.events.length > 0 && App.S.plan.events.every(e => e.sched)"), "filter: in ExoClock's schedule")
            await pg.screenshot(path=OUT / "6_scheduler.png", full_page=True)
            await pg.select_option("#showFilter", "wanted")
            await pg.reload(); await pg.wait_for_timeout(800)
            ok(await pg.evaluate("!!App.S.lists.schedule"), "schedule persists across reload")
            ok(await pg.evaluate("!!App.S.lists.exoclock && !!App.S.lists.epw && App.S.planets.some(p => p.exoclock)"), "target lists persist across reload")
            ok((await pg.evaluate("App.S.basePlanets.length")) == 1200, "catalogue persists across reload")
            ok(abs((await pg.evaluate("App.S.cfg.site.latitude")) - 52.205) < 1e-6, "settings persist across reload")

            # narrow (phone) layout renders without errors
            await pg.set_viewport_size({"width": 420, "height": 900}); await pg.wait_for_timeout(300)
            await pg.screenshot(path=OUT / "4_phone.png", full_page=True)
            ok(not errs, "no page errors: " + "; ".join(errs[:3]))
            await b.close()
    finally:
        nina.terminate(); files.terminate()
    if FAIL: print("FAILED:", FAIL); sys.exit(1)
    print("UI OK")

asyncio.run(main())
