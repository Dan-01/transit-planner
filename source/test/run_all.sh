#!/usr/bin/env bash
# Build the app and run every test suite. Exits non-zero on any failure.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 build.py
node test/run.js
python3 -m pytest -q -p no:warnings test/test_reference.py test/test_flipfix.py
python3 test/ui.py
echo "ALL TESTS PASSED"
