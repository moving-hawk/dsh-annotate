#!/usr/bin/env python3
"""Approved loopback-only static fixture: no DSH server, credentials, or RPC.
Only pre-enumerated regular files beneath fixture/official asset roots are served.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
import mimetypes
import json
import re

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / 'fixtures'
OFFICIAL = Path('/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets')
# The installed packages whose module bundles the fixtures load (React and the
# Markdown renderer) or register without materializing (the theme, whose module
# metadata carries the document stylesheets). Their chunk names are part of the
# package build, not content-hashed, so the routes stay stable across DSH
# upgrades.
PKG = Path('/usr/lib/deepseek-harness/node_modules/@deepseek-ai')
def _pkg_lib(name):
    return PKG / name / 'lib'

MODULE_ROOTS = {
    '/official/pkg/react/': _pkg_lib('dsh-client-ui-react'),
    '/official/pkg/primitives/': _pkg_lib('dsh-client-ui-primitives'),
    '/official/pkg/theme/': _pkg_lib('dsh-client-ui-theme'),
}
ROUTES = {}
for prefix, root in MODULE_ROOTS.items():
    if not root.is_dir():
        continue
    for entry in sorted(root.glob('client*.js')):
        if entry.is_file() and not entry.is_symlink() and '.map' not in entry.name:
            ROUTES[prefix + entry.name] = entry

# The fixtures install the stylesheets of these two packages from their module
# metadata (`meta().stylesheets`), so the only assets that may be served are the
# files those very stylesheets name through `context.asset(...)`. The whitelist
# is derived from the bundles; a directory walk would expose every sibling.
STYLED_PACKAGES = {
    '@deepseek-ai/dsh-client-ui-theme': '/official/pkg/theme/',
    '@deepseek-ai/dsh-client-ui-primitives': '/official/pkg/primitives/',
}
STYLE_ASSET_REF = re.compile(r'context\.asset\(`([^`]+)`\)')
for package, prefix in STYLED_PACKAGES.items():
    lib = _pkg_lib(package.split('/', 1)[1])
    for reference in sorted(set(STYLE_ASSET_REF.findall((lib / 'client.js').read_text()))):
        parts = reference.split('/')
        if (len(parts) < 5 or parts[0] != 'plugins' or parts[3] != 'assets'
                or parts[1] + '/' + parts[2] != package
                or any(part in ('', '.', '..') for part in parts)):
            raise SystemExit(f'fixture server: unservable asset reference {reference!r} in {lib}/client.js')
        relative = '/'.join(parts[3:])
        target = lib / relative
        if not target.is_file() or target.is_symlink():
            raise SystemExit(f'fixture server: {reference!r} has no regular file at {target}')
        ROUTES[prefix + relative] = target

def add_tree(root, prefix):
    root = root.resolve(strict=True)
    for entry in root.rglob('*'):
        if entry.is_file() and not entry.is_symlink() and entry.resolve().is_relative_to(root):
            if root == FIXTURES.resolve() and ('runtime' in entry.parts or entry.suffix not in ('.html', '.js', '.css')):
                continue
            ROUTES[prefix + entry.relative_to(root).as_posix()] = entry
add_tree(FIXTURES, '/fixture/')
add_tree(OFFICIAL, '/official/assets/')
ROUTES['/plugin.js'] = HERE.parent / 'lib/client.js'
for name in ('core.js', 'selection.js', 'reader.js'):
    ROUTES['/source/' + name] = HERE.parent / 'src' / name

# The installed frontend content-hashes its own stylesheet on every upgrade, so a
# fixture that hardcoded yesterday's hash silently 404s today. `index.css` is the
# only stable name a fixture may ask for; the DSH entry script is never imported
# (a fixture must not boot the app), so no vendor/entry alias is needed.
def _stylesheet_alias():
    matches = sorted(OFFICIAL.glob('index-*.css'))
    if len(matches) != 1:
        raise SystemExit(f'fixture server: expected exactly one index-*.css in {OFFICIAL}, found {[m.name for m in matches]}')
    return matches[0]

ASSET_ALIASES = {
    '/official/assets/index.css': _stylesheet_alias(),
    # Stale hash baked into fixtures written before this mapping existed.
    '/official/assets/index-Jtzf36XE.css': _stylesheet_alias(),
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve(False)
    def do_HEAD(self):
        self.serve(True)
    def serve(self, head):
        path = unquote(urlsplit(self.path).path)
        target = ROUTES.get(path) or ASSET_ALIASES.get(path)
        if target is None or '..' in path.split('/') or not target.is_file() or target.is_symlink():
            self.send_error(404)
            return
        permitted = (target.resolve().is_relative_to(OFFICIAL.resolve())
                     or target.resolve().is_relative_to(FIXTURES.resolve())
                     or any(target.resolve().is_relative_to(root.resolve()) for root in MODULE_ROOTS.values())
                     or target.resolve() == (HERE.parent / 'lib/client.js').resolve()
                     or target.resolve() in {(HERE.parent / 'src' / name).resolve() for name in ('core.js', 'selection.js', 'reader.js')})
        if not permitted:
            self.send_error(403)
            return
        data = target.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', mimetypes.guess_type(target)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "default-src 'self'; connect-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; worker-src 'none'")
        self.end_headers()
        if not head:
            self.wfile.write(data)
    def log_message(self, fmt, *args):
        print(json.dumps({'request': self.requestline, 'message': fmt % args}), flush=True)

if __name__ == '__main__':
    import os
    port = int(os.environ.get('FIXTURE_PORT', '38173'))
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'STATIC_FIXTURE_READY http://127.0.0.1:{port}/fixture/renderer.html', flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
