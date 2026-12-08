#!/usr/bin/env bash
# Runs tests/test.html and tests/app.test.html in headless Chromium/Chrome and prints its result; exit 1 unless every test passed.
# Loaded over file:// (with --allow-file-access-from-files so the ES modules load); no server needed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -z "${CHROME_BIN:-}" ]]; then
    for candidate in /usr/lib/chromium/chromium google-chrome google-chrome-stable chromium chromium-browser; do
        if command -v "$candidate" >/dev/null 2>&1; then CHROME_BIN="$(command -v "$candidate")"; break; fi
    done
fi
[[ -n "${CHROME_BIN:-}" ]] || { echo "No Chromium/Chrome found"; exit 1; }
status=0
for page in test.html app.test.html; do
    PROFILE="$(mktemp -d)"
    OUT="$(timeout 120 "$CHROME_BIN" --headless --no-sandbox --disable-gpu --no-first-run --allow-file-access-from-files \
           --user-data-dir="$PROFILE" --virtual-time-budget=120000 --dump-dom "file://$ROOT/tests/$page" 2>/dev/null || true)"
    rm -rf "$PROFILE"
    RESULT="$(python3 -c 'import html,re,sys; m=re.search(r"<pre id=\"result\">(.*?)</pre>", sys.stdin.read(), re.S); print(html.unescape(m.group(1)) if m else "no result")' <<<"$OUT")"
    echo "== $page"
    echo "$RESULT"
    grep -q "^OK " <<<"$RESULT" || status=1
done
exit $status
