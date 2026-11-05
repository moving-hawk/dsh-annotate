#!/usr/bin/env python3
"""Start the isolated real dsh web host for the audit.

Isolation: HOME/TMPDIR/XDG cache/DSH_HOME/DSH_AGENTS_HOME all live under
.screenshots/audit-runtime/; the child gets a whitelisted environment (no API
keys).  A --patch overlay selects test/local_provider.mjs, so every reply is
generated in-process with no network or external model call.  The one-time
login URL printed by dsh is saved to host-login-url (0600) and never echoed.
Stop with SIGTERM/SIGINT or job_kill; the child process group is cleaned up.
"""
from __future__ import annotations

import argparse
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audit_runtime as rt  # noqa: E402

OVERLAY_TEMPLATE = Path(__file__).resolve().parent / 'audit_overlay.yml'
WHITELIST = (
    'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'USER', 'LOGNAME',
    'TZ', 'NO_COLOR', 'FORCE_COLOR', 'CI',
)


def build_env(port: int) -> dict[str, str]:
    env = {key: os.environ[key] for key in WHITELIST if key in os.environ}
    env.setdefault('PATH', '/usr/local/bin:/usr/bin:/usr/sbin:/bin')
    env.update(
        HOME=str(rt.HOME),
        TMPDIR=str(rt.TMP),
        XDG_CACHE_HOME=str(rt.CACHE),
        DSH_HOME=str(rt.DSH_HOME),
        DSH_AGENTS_HOME=str(rt.RUNTIME / 'agents-home'),
        DSH_WEB_PORT=str(port),
        PYTHONDONTWRITEBYTECODE='1',
    )
    for path in (rt.HOME, rt.TMP, rt.CACHE, rt.DSH_HOME, rt.LOGS, rt.RUNTIME / 'agents-home'):
        path.mkdir(parents=True, exist_ok=True)
    return env


def ensure_runtime_path(path: Path, label: str) -> None:
    """Refuse to delete a path that resolves outside this workspace runtime."""
    target = path.resolve()
    runtime = rt.RUNTIME.resolve()
    if target == runtime or not target.is_relative_to(runtime):
        raise SystemExit(f'{label} resolves outside the runtime: {target}')
    if path.is_symlink():
        raise SystemExit(f'{label} is a symlink; refusing: {path}')


def write_overlay() -> Path:
    # The provider module must live outside the dsh-annotate package: a module
    # inside it would register as a second Loader source for the same npm
    # package and client-modules rejects the ambiguity.
    provider = rt.RUNTIME / 'provider' / 'local_provider.mjs'
    provider.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(Path(__file__).resolve().parent / 'local_provider.mjs', provider)
    # A distinct package root: walking up from a file inside the repo would
    # otherwise resolve the dsh-annotate package.json and client-modules would
    # reject two Loader sources for the same package.
    (provider.parent / 'package.json').write_text(
        '{"name":"audit-local-provider","private":true,"type":"module"}\n'
    )
    text = OVERLAY_TEMPLATE.read_text().replace('@PLUGIN@', str(provider))
    target = rt.RUNTIME / 'overlay.yml'
    target.write_text(text)
    return target


def redact(line: str) -> str:
    return re.sub(r'(https?://127\.0\.0\.1:\d+/\?token=)[^\s]+', r'\1<redacted>', line)


def find_login_url(line: str, port: int) -> str | None:
    if f'127.0.0.1:{port}' not in line:
        return None
    match = re.search(r'https?://127\.0\.0\.1:%d/[^\s]*' % port, line)
    if not match:
        return None
    url = match.group(0).rstrip('.,)')
    if 'token' in url or 'auth' in url or '?' in url:
        return url
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=rt.HOST_PORT)
    parser.add_argument('--fresh', action='store_true', help='wipe the runtime DSH home first')
    args = parser.parse_args()
    rt.bootstrap()
    if args.fresh:
        ensure_runtime_path(rt.DSH_HOME, 'DSH_HOME')
        shutil.rmtree(rt.DSH_HOME)
        rt.DSH_HOME.mkdir(parents=True, exist_ok=True)

    overlay = write_overlay()
    env = build_env(args.port)
    if args.fresh:
        print('HOST_SETUP: linking dsh-annotate into the fresh profile', flush=True)
        installed = subprocess.run(
            ['node', 'scripts/install.mjs', '--profile', 'web'],
            cwd=str(rt.REPO), env=env, text=True,
        )
        if installed.returncode != 0:
            print('HOST_SETUP_FAILED: plugin install', flush=True)
            return 1
    log_path = rt.LOGS / 'host.log'
    log = log_path.open('w', encoding='utf-8', buffering=1)
    os.chmod(log_path, 0o600)
    # --patch is a launcher option and must precede the profile name; after a
    # positional it would be forwarded to the web app and rejected.
    command = [
        'dsh', '--patch', str(overlay),
        '--profile', 'web', '--no-open',
        '--host', '127.0.0.1', '--port', str(args.port),
    ]
    print('HOST_CMD:', ' '.join(command), flush=True)
    print('HOST_LOG:', log_path, flush=True)
    print('HOST_ENV: DSH_HOME=' + str(rt.DSH_HOME) + ' DSH_AGENTS_HOME=' + env['DSH_AGENTS_HOME'], flush=True)

    process = subprocess.Popen(
        command, cwd=str(rt.REPO), env=env, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, bufsize=1, start_new_session=True,
    )
    (rt.RUNTIME / 'host.pid').write_text(str(process.pid))
    (rt.RUNTIME / 'host-launcher.pid').write_text(str(os.getpid()))

    def on_signal(signum, _frame):
        # job_kill / kill deliver SIGTERM; make sure the dsh child session dies
        # even if this frame never reaches its finally block.
        if process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    lines: queue.Queue[str] = queue.Queue()

    def pump() -> None:
        assert process.stdout is not None
        for line in process.stdout:
            log.write(redact(line))
            lines.put(line)
        lines.put('')

    threading.Thread(target=pump, daemon=True).start()
    ready = False
    deadline = time.time() + 90
    try:
        while time.time() < deadline:
            try:
                line = lines.get(timeout=1)
            except queue.Empty:
                if process.poll() is not None:
                    break
                continue
            if line == '':
                break
            sys.stdout.write(redact(line))
            sys.stdout.flush()
            url = find_login_url(line, args.port)
            if url:
                rt.HOST_LOGIN_FILE.write_text(url)
                os.chmod(rt.HOST_LOGIN_FILE, 0o600)
                print('HOST_LOGIN_URL_SAVED:', rt.HOST_LOGIN_FILE, '(token not printed)', flush=True)
                ready = True
            if 'listening' in line.lower() or 'ready' in line.lower():
                ready = True
        if not ready and process.poll() is not None:
            print('HOST_EXIT:', process.returncode, flush=True)
            return 1
        print(f'HOST_READY http://127.0.0.1:{args.port}/', flush=True)
        while process.poll() is None:
            try:
                line = lines.get(timeout=1)
            except queue.Empty:
                continue
            if line == '':
                break
            sys.stdout.write(redact(line))
            sys.stdout.flush()
    except KeyboardInterrupt:
        print('HOST_STOP: interrupt', flush=True)
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
        log.close()
    return 0 if ready else 1


if __name__ == '__main__':
    raise SystemExit(main())
