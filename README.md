# Transit Planner

A browser-based planner for **exoplanet transit-timing observations** (NASA Exoplanet Watch / ESA Ariel ExoClock), built around a Sky-Watcher Quattro 150P + ToupTek ATR585M on an HEQ5 Pro, working alongside NINA.

* **Night plan:** ranks tonight's observable transits by how stale each ephemeris is and how good your light curve is likely to be. Includes a timeline of every candidate and a suggested set that doesn't overlap.
* **Altitude chart** for each transit, showing darkness, your horizon, the Moon, the transit and its timing uncertainty, the meridian, and when the mount will flip.
* **HEQ5 meridian-flip handling:** NINA picks the exact flip moment, so the whole span from "flip from" to "must flip by" (plus the flip itself) has to be safe.
  * A flip is allowed in a baseline.
  * A flip is also allowed during the **flat bottom** of the transit, between 2nd and 3rd contact. That flat part is worked out from T14, the depth and the impact parameter, then shrunk by the timing uncertainty and a margin. Each half then keeps its own baseline and one contact, so the mid-time can be recovered by normalising the halves separately before fitting. These transits are marked **▲ mid** and the score is multiplied by 0.8.
  * Transits are rejected when the flip could land in ingress or egress, when the transit is grazing, or when the impact parameter is unknown.
* **Week ahead:** compares the next 7–14 nights so you can match them against the forecast.
* **Chart views** for the selected transit, in a full-width card with a full-screen mode: altitude from sunset to sunrise; an **expected light curve** (simulated from your noise model with limb darkening, timing-uncertainty bands and the flip gap, ±1 h around the observing window); a **3D sky** you can look around from the garden or view from outside, with usable sky in green, your limit in red, the meridian, hour marks along the path, the Moon, and a time slider; and a **3D orbit** to scale, seen from Earth or from the side, with a live mini light curve. 3D uses an embedded copy of [three.js](https://threejs.org) (MIT, `source/vendor/`).
* **Month at a glance:** a 30-night heatmap of plan value (expected value with clouds) with Moon phases.
* **After the night (EXOTIC on the Mac):** a pre-filled EXOTIC `inits.json` per transit (planet, ephemeris, sexagesimal coordinates, site, camera, AAVSO code and filter, folders, flip notes) and the exact commands to run. For mid-transit flips, [`source/tools/flipfix.py`](source/tools/flipfix.py) splits EXOTIC's normalised light curve at the flip, renormalises each half to its own baseline and writes a file for `exotic -pre`; the panel gives the BJD_TDB times. AstroImageJ (built-in flip handling) and PixInsight (calibration only) are covered in the help.
* **NINA integration** (Advanced API plugin):
  * import your site, horizon and meridian-flip settings from the active profile
  * send a target to the Framing Assistant
  * slew and centre
  * set the target of the loaded sequence
* **Cloud forecast (optional, off by default):** hourly cloud cover from four models via Open-Meteo: the Met Office (its 2 km UK model for the first two days), ECMWF, DWD ICON and NOAA GFS.
  * Shows the models' mean cloud for each transit window and for the night, and flags windows where the models disagree.
  * Greys out cloudy hours on the timeline and altitude chart.
  * Ranks the Week ahead by *expected value*: each planned transit's score × the chance its window is clear.
  * Turning it on sends your site, rounded to about 1 km, to Open-Meteo. Metcheck is linked for checking by eye.
* **Session view for the scope** (**▶ Session**, or press S): full screen, made for red night mode and remote desktop.
  * A big clock, the transit you're on or the next one in the plan, and a large countdown to the next step: set up, start imaging, ingress, flip window, egress, stop.
  * The target's altitude now and clouds for the next hour.
  * N.I.N.A. buttons, and one-tap *Mark observed* / *Clouded out*.
  * Optional **alerts** (a beep plus a browser notification) at each step.
* **Find a planet** (Week ahead tab, or press /): every transit of one planet over the next 30–120 nights, with the verdict for your rig, cloud and log status.
* **Observation log:** mark each transit *planned*, *observed*, *submitted* (AAVSO / ExoClock) or *failed*, with a note.
  * The plan shows each transit's status and warns when you've logged the same planet recently.
  * The **Log** tab totals your contributions and exports or imports the log as a backup.
* **Exports:** the night plan as JSON (input for the next phase, sequence generation) or CSV.
* **Catalogue:** the NASA Exoplanet Archive, downloaded directly, from a mirror this repo refreshes weekly, or by CSV import. It's cached on the device.
* **ExoClock's scheduler:** import the CSV from the [ExoWorlds Spies scheduler](https://www.exoworldsspies.com/en/scheduler/), which ExoClock recommends. It lists ExoClock's wanted transits for your site, with each planet's priority and the minimum aperture it needs. The night plan then checks every scheduled transit against your rig:
  * meridian flip (with how far past the meridian the mount would need to track)
  * Moon
  * NINA horizon
  * baseline and darkness
  * aperture

  For each transit it shows a ✓, or the reason it's left out. It also compares the scheduler's mid-transit time with the NASA, ExoClock and Exoplanet Watch ephemerides. Planets missing from the NASA catalogue are planned from the scheduler's own times.
* **What the projects want:** load the **ExoClock** planet list (saved page, CSV or pasted table, so you get each planet's priority and ExoClock's ephemeris) and the **Exoplanet Watch** results (targets in their pipeline, observation counts and their updated ephemerides).
  * By default the plan shows only transits that appear in one of these lists.
  * Each transit is weighted by its ExoClock priority (Alert ×2, High ×1.5, Medium ×1, Low ×0.6).
  * Predictions use ExoClock's ephemeris first, then Exoplanet Watch's, then NASA's.
  * Every transit shows the other sources' predictions, so disagreements stand out.
* Sky-coloured header that follows the Sun, Moon-phase icons, session countdown ring, gentle motion (respects reduced-motion).
* Red night theme, keyboard shortcuts (← → nights, T tonight, ↑ ↓ transits, F frame in NINA, N night mode, S session view, / find a planet, 1–6 tabs), demo mode, works offline once installed.

Everything runs locally in the browser.

**Live app:** https://dan-01.github.io/transit-planner/, or download [`Transit-Planner.html`](Transit-Planner.html) and open it directly. The single file is the most reliable option for NINA control.

## First run
1. **Settings → Import site, horizon & flip from NINA** (with NINA running and the Advanced API enabled), or type your latitude and longitude. *Minimum altitude* applies in every direction. The horizon mask raises it wherever trees or houses block the view.
2. **Catalogue → Update catalogue.** This loads the weekly copy of the NASA Exoplanet Archive that this repo's workflow publishes, and falls back to NASA directly. Browsers usually block the direct download.
3. **Catalogue → Project target lists:**
   * **ExoClock scheduler** (recommended): run it for your site, aperture and minimum altitude for 7 or 30 days, export the CSV and import it.
   * **ExoClock:** log in at exoclock.space, open the planet database, and save the page (or copy the table). Then import it or paste it into the app.
   * **Exoplanet Watch:** use *Update Exoplanet Watch list* (weekly copy first, then direct).
4. **Night plan:** pick a transit, then *Frame in NINA* or *Set sequence target*.

## Accuracy
`core.js` is self-contained (no libraries) and is tested against astropy:

| Quantity | Error |
|---|---|
| Sun altitude | ≤ 0.01° |
| Moon altitude | ≤ 0.03° |
| Star altitude | ≤ 0.01° |
| Predicted mid-transit (BJD_TDB → UTC) | ≤ 2 s |

It also gives the same results as the Python reference planner in `source/reference/cnp`.

## Hosting on GitHub Pages
*Settings → Pages*: deploy from branch **main**, folder **/ (root)**. Then run the **refresh catalogue and target lists** workflow once (*Actions → Run workflow*) to create `catalog.csv` and `epw.json`. After that it refreshes every Monday. ExoClock isn't mirrored: its site asks automated tools not to download its pages, so its list is imported by hand from your own logged-in browser.

## NINA control from the hosted version
NINA's Advanced API runs on `http://localhost:1888`. Chrome and Edge may ask for permission before a website can talk to devices on your local network; allow it when prompted. If it's blocked, use the downloaded single-file version.

## Development
Source is in [`source/`](source):

* `src/core.js`: astronomy and planning (also loads in Node)
* `src/app.js`: UI
* `src/template.html`: page template

Run `python3 source/build.py` to write `source/dist/`, then copy `dist/Transit-Planner.html` and `dist/site/*` to the repo root to publish.

Run the tests with `bash source/test/run_all.sh`. It covers:

* core accuracy and parity in Node
* the Python reference tests
* Playwright UI tests against a mock NINA

GitHub Actions runs the same script on every push and checks that the published root files match the source.

`source/reference/cnp` is the original Python command-line planner (`python -m cnp plan`). It also generates the astropy reference data (`source/test/gen_reference.py`).
