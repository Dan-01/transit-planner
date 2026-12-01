"""Minimal stand-in for NINA's Advanced API endpoints the Transit Planner uses.
Usage: nina_mock.py cors|nocors LOGFILE"""
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
CORS = sys.argv[1] == "cors"; LOG = sys.argv[2]
PROFILE = {"Name": "Garden", "AstrometrySettings": {"Latitude": 52.205, "Longitude": 0.119, "Elevation": 20, "HorizonFilePath": "h.hrz"},
           "MeridianFlipSettings": {"MinutesAfterMeridian": 3, "MaxMinutesAfterMeridian": 20, "PauseTimeBeforeMeridian": 0}}
HORIZON = {"Azimuths": [float(a) for a in range(0, 360, 2)], "Altitudes": [35.0 if 80 <= a <= 140 else 15.0 for a in range(0, 360, 2)]}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path); q = {k: v[0] for k, v in parse_qs(u.query).items()}
        open(LOG, "a").write(json.dumps({"path": u.path, **q}) + "\n")
        ok = lambda r: {"Response": r, "Success": True, "StatusCode": 200, "Error": "", "Type": "API"}
        routes = {"/v2/api/version": ok("2.2.13.0"), "/v2/api/profile/show": ok(PROFILE), "/v2/api/profile/horizon": ok(HORIZON),
                  "/v2/api/framing/set-coordinates": ok("Coordinates updated"), "/v2/api/framing/slew": ok("Slew started"),
                  "/v2/api/sequence/set-target": ok("Target updated")}
        body = routes.get(u.path, {"Success": False, "Error": "unknown endpoint"})
        data = json.dumps(body).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json")
        if CORS: self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers(); self.wfile.write(data)
HTTPServer(("127.0.0.1", 1888), H).serve_forever()
