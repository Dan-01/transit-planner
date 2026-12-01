"""Inline core.js and app.js into one self-contained HTML file, plus an installable site."""
import datetime as _dt
import hashlib
import shutil
from pathlib import Path

root = Path(__file__).parent
html = (root / "src/template.html").read_text()
html = html.replace("/*__THREE__*/", (root / "vendor/three.min.js").read_text())
html = html.replace("/*__CORE__*/", (root / "src/core.js").read_text())
html = html.replace("/*__APP__*/", (root / "src/app.js").read_text().replace("/*__VISUALS__*/", (root / "src/visuals.js").read_text() + (root / "src/three-views.js").read_text()))
ver = _dt.date.today().strftime("%Y.%m.%d") + "+" + hashlib.sha1(html.encode()).hexdigest()[:7]
html = html.replace("__APP_VERSION__", ver)
dist = root / "dist"; dist.mkdir(exist_ok=True)
single = html.replace("<!--__MANIFEST__-->", "")
(dist / "Transit-Planner.html").write_text(single)
print(dist / "Transit-Planner.html", len(single) // 1024, "KB", "version", ver)

# ---- installable web-app version (GitHub Pages / any https host)
site = dist / "site"; site.mkdir(parents=True, exist_ok=True)
(site / "index.html").write_text(html.replace("<!--__MANIFEST__-->", '<link rel="manifest" href="manifest.webmanifest">'))
for f in ("manifest.webmanifest", "icon-192.png", "icon-512.png"):
    shutil.copy(root / "site" / f, site / f)
cache = hashlib.sha1(html.encode()).hexdigest()[:10]
(site / "sw.js").write_text((root / "site/sw.js").read_text().replace("__VERSION__", cache))
print(site, "cache", cache)
