#!/usr/bin/env python3
"""End-to-end sweep of the full build: real pointer input on every tool, every command
run once (dialogs closed), menus opened, screenshots at desktop + phone sizes.

  python3 tools/e2e.py [--out /tmp/e2e] [--html dist/index.html]
"""
import argparse, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser()
ap.add_argument('--out', default='/tmp/e2e')
ap.add_argument('--html', default=None)
ap.add_argument('--skip-commands', action='store_true')
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)

html = a.html
if not html:
    html = os.path.join(a.out, 'index.html')
    b = subprocess.run(['node', 'build.mjs', '--out', html, '--dev'], cwd=ROOT, capture_output=True, text=True)
    print(b.stdout.strip(), b.stderr.strip())
    if b.returncode: sys.exit('BUILD FAILED')

errors = []
def log_err(where):
    def f(m):
        if getattr(m, 'type', 'error') == 'error':
            t = m.text if hasattr(m, 'text') else str(m)
            if 'net::ERR' in t or 'fonts.g' in t: return
            errors.append(f'[{where[0]}] {t}')
    return f

where = ['boot']
with sync_playwright() as p:
    br = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = br.new_context(viewport={'width': 1440, 'height': 900})
    pg = ctx.new_page()
    pg.on('console', log_err(where))
    pg.on('pageerror', lambda e: errors.append(f'[{where[0]}] pageerror: {e}'))
    pg.route('**/*', lambda r: r.abort() if r.request.url.startswith('http') else r.continue_())
    pg.goto('file://' + html)
    pg.wait_for_timeout(1200)
    print('init errors:', pg.evaluate('window.__gridloomInitErrors'))
    pg.screenshot(path=f'{a.out}/01-desktop.png')

    info = pg.evaluate('''() => { const G = window.__gridloom; return {
      tools: [...G.tools.keys()], commands: [...G.commands.keys()],
      menus: Object.fromEntries(Object.entries(G.menus).map(([k,v]) => [k, v.length])),
      doc: [G.state.doc.name, G.state.doc.width, G.state.doc.height, G.state.doc.layers.length, G.state.doc.frames.length] } }''')
    print('tools', len(info['tools']), info['tools'])
    print('commands', len(info['commands']))
    print('menus', info['menus'])
    print('doc', info['doc'])

    # fresh blank doc for tool tests
    pg.evaluate('''() => { const G = window.__gridloom; G.setDoc(G.createDoc({width: 32, height: 32})); }''')
    pg.wait_for_timeout(300)
    box = pg.locator('#stage').bounding_box()
    vp = pg.evaluate('() => { const v = window.__gridloom.state.view; return [v.zoom, v.panX, v.panY]; }')
    z, px, py = vp
    def cell(cx, cy):
        return box['x'] + px + (cx + 0.5) * z, box['y'] + py + (cy + 0.5) * z

    results = {}
    for t in info['tools']:
        where[0] = f'tool:{t}'
        if t in ('hand', 'zoom'): continue
        pg.evaluate(f'''() => {{ const G = window.__gridloom; G.setSelection(null); G.setTool({json.dumps(t)}); }}''')
        before = pg.evaluate('() => window.__gridloom.history.list().undo.length')
        x0, y0 = cell(4, 4); x1, y1 = cell(20, 14)
        pg.mouse.move(x0, y0); pg.mouse.down()
        for i in range(1, 9):
            pg.mouse.move(x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8)
            pg.wait_for_timeout(15)
        pg.mouse.up()
        pg.wait_for_timeout(80)
        if t in ('polygon', 'curve', 'text'):
            pg.keyboard.press('Escape')
        after = pg.evaluate('() => window.__gridloom.history.list().undo.length')
        results[t] = after - before
        pg.keyboard.press('Escape')
    print('history entries per tool drag:', results)
    pg.evaluate('() => { const G = window.__gridloom; G.setTool("pencil"); }')
    pg.screenshot(path=f'{a.out}/02-after-tools.png')

    # keyboard: undo all via Mod+Z
    where[0] = 'undo-keys'
    n = pg.evaluate('() => window.__gridloom.history.list().undo.length')
    for _ in range(n): pg.keyboard.press('Control+z')
    print('undo via keyboard: remaining', pg.evaluate('() => window.__gridloom.history.list().undo.length'), 'of', n)

    # menus
    for i, m in enumerate(['File', 'Edit', 'Select', 'Image', 'Layer', 'Frame', 'View', 'Help']):
        where[0] = f'menu:{m}'
        loc = pg.locator('#menubar').get_by_role('button', name=m, exact=True)
        if loc.count():
            loc.first.click(); pg.wait_for_timeout(120)
            pg.screenshot(path=f'{a.out}/menu-{m}.png')
            pg.keyboard.press('Escape'); pg.wait_for_timeout(60)

    # every command once
    if not a.skip_commands:
        skip = {'file.open', 'file.importImage', 'palette.import'}
        for cid in info['commands']:
            if cid in skip: continue
            where[0] = f'cmd:{cid}'
            try:
                pg.evaluate(f'''() => {{ const G = window.__gridloom; G.runCommand({json.dumps(cid)}); }}''')
                pg.wait_for_timeout(60)
                if pg.locator('.dlg-backdrop').count():
                    pg.screenshot(path=f'{a.out}/dlg-{cid}.png')
                pg.evaluate('''() => { document.querySelectorAll('.dlg-backdrop .dlg-head .icon-btn').forEach(b => b.click()); }''')
                pg.keyboard.press('Escape')
                pg.evaluate('''() => { document.querySelectorAll('.dlg-backdrop').forEach(e => e.remove()); }''')
                pg.evaluate('() => window.__gridloom.state.playback.playing && window.__gridloom.setPlaying(false)')
            except Exception as e:
                errors.append(f'[{where[0]}] exception {e}')
        print('ran commands')

    where[0] = 'final'
    pg.evaluate('() => { const G = window.__gridloom; G.setPlaying(false); }')
    pg.wait_for_timeout(300)
    pg.screenshot(path=f'{a.out}/03-after-commands.png')

    # phone
    where[0] = 'phone'
    ph = br.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    pp = ph.new_page()
    pp.on('console', log_err(where)); pp.on('pageerror', lambda e: errors.append(f'[phone] pageerror: {e}'))
    pp.route('**/*', lambda r: r.abort() if r.request.url.startswith('http') else r.continue_())
    pp.goto('file://' + html); pp.wait_for_timeout(1000)
    pp.screenshot(path=f'{a.out}/04-phone.png')
    sw = pp.evaluate('() => [document.documentElement.scrollWidth, innerWidth]')
    print('phone scrollWidth vs innerWidth', sw)
    pp.evaluate('() => document.body.classList.add("sidebar-open")'); pp.wait_for_timeout(300)
    pp.screenshot(path=f'{a.out}/05-phone-sidebar.png')

    # light theme desktop
    where[0] = 'light'
    pg.evaluate('() => document.documentElement.dataset.theme = "light"'); pg.wait_for_timeout(200)
    pg.screenshot(path=f'{a.out}/06-light.png')
    br.close()

print(f'\n{len(errors)} errors')
for e in errors[:80]: print(' -', e[:400])
sys.exit(1 if errors else 0)
