#!/usr/bin/env python3
"""Smoke test: build to a private temp file, open it in headless Chrome, report console errors.

  python3 tools/smoke.py                                  # all modules
  python3 tools/smoke.py --modules render/viewport,tools/draw
  python3 tools/smoke.py --script my_test.js --shot /tmp/me.png
  python3 tools/smoke.py --width 390 --height 844          # phone size

--script: a JS file evaluated in the page as the BODY of an async function; `G` is window.__gridloom
          (the core API), `M` is window.__gridloomModules. Return a JSON-able value to print it.
Exit code 1 when there are console errors / page errors / init failures / script exceptions.
"""
import argparse, json, os, subprocess, sys, tempfile
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

ap = argparse.ArgumentParser()
ap.add_argument('--modules', default=None)
ap.add_argument('--script', default=None)
ap.add_argument('--shot', default=None)
ap.add_argument('--width', type=int, default=1440)
ap.add_argument('--height', type=int, default=900)
ap.add_argument('--theme', default=None, choices=[None, 'light', 'dark'])
ap.add_argument('--wait', type=int, default=700)
a = ap.parse_args()

tmpdir = tempfile.mkdtemp(prefix='gl-smoke-')
out = os.path.join(tmpdir, 'index.html')
cmd = ['node', os.path.join(ROOT, 'build.mjs'), '--out', out, '--dev']
if a.modules: cmd += ['--modules', a.modules]
b = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
sys.stdout.write(b.stdout); sys.stderr.write(b.stderr)
if b.returncode != 0:
    print('BUILD FAILED'); sys.exit(1)

errors = []
with sync_playwright() as p:
    br = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    pg = br.new_page(viewport={'width': a.width, 'height': a.height})
    pg.on('console', lambda m: errors.append(f'console.{m.type}: {m.text}') if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    # block external font requests so tests are offline-fast
    pg.route('**/*', lambda r: r.abort() if r.request.url.startswith('http') else r.continue_())
    pg.goto('file://' + out)
    if a.theme: pg.evaluate(f"document.documentElement.dataset.theme='{a.theme}'")
    pg.wait_for_timeout(a.wait)
    init_errs = pg.evaluate('window.__gridloomInitErrors || []')
    if init_errs: errors.append(f'init failed: {init_errs}')
    if a.script:
        code = open(a.script).read()
        try:
            res = pg.evaluate('async () => { const G = window.__gridloom, M = window.__gridloomModules;\n' + code + '\n}')
            print('SCRIPT RESULT:', json.dumps(res, indent=1, default=str)[:6000])
        except Exception as e:
            errors.append(f'script exception: {e}')
        pg.wait_for_timeout(300)
    if a.shot:
        pg.screenshot(path=a.shot)
        print('screenshot:', a.shot)
    br.close()

# ignore failed external font loads (blocked on purpose)
errors = [e for e in errors if 'net::ERR_FAILED' not in e and 'fonts.g' not in e]
if errors:
    print('ERRORS:'); [print(' -', e) for e in errors]; sys.exit(1)
print('OK: no console errors')
