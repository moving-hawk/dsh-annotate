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

THEME_SOURCE = Path('/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js')
THEME_CSS = '\n'.join(json.loads(match) for match in re.findall(r'var \w+_css_default = ("(?:\\.|[^"\\])*");', THEME_SOURCE.read_text())).encode()

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / 'fixtures'
OFFICIAL = Path('/usr/lib/deepseek-harness/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets')
ROUTES = {}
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

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve(False)
    def do_HEAD(self):
        self.serve(True)
    def serve(self, head):
        path = unquote(urlsplit(self.path).path)
        if path == '/official/theme.css':
            self.send_response(200)
            self.send_header('Content-Type', 'text/css')
            self.send_header('Content-Length', str(len(THEME_CSS)))
            self.end_headers()
            if not head:
                self.wfile.write(THEME_CSS)
            return
        target = ROUTES.get(path)
        if target is None or '..' in path.split('/') or not target.is_file() or target.is_symlink():
            self.send_error(404)
            return
        permitted = target.resolve().is_relative_to(OFFICIAL.resolve()) or target.resolve().is_relative_to(FIXTURES.resolve()) or target.resolve() == (HERE.parent / 'lib/client.js').resolve() or target.resolve() in {(HERE.parent / 'src' / name).resolve() for name in ('core.js', 'selection.js', 'reader.js')}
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
    server = ThreadingHTTPServer(('127.0.0.1', 38173), Handler)
    print('STATIC_FIXTURE_READY http://127.0.0.1:38173/fixture/renderer.html', flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
