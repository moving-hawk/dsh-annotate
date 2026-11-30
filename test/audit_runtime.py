"""Workspace-only runtime paths and Firefox setup for the dsh-annotate audit.

Everything mutable lives under .screenshots/real-host-20261117/runtime/; no
production ~/.dsh or user Firefox profile is read or written.  Targets: ``fixture`` (the
synthetic static fixture) and ``host`` (the isolated real dsh web host started
by test/audit_host.py).
"""
from __future__ import annotations

import os
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
# The real-host audit uses its own runtime root; an explicit AUDIT_RUNTIME can
# still point a one-off run at another workspace directory.
RUNTIME = Path(
    os.environ.get('AUDIT_RUNTIME', str(REPO / '.screenshots' / 'real-host-20261117' / 'runtime'))
).resolve()
HOME = RUNTIME / 'home'
TMP = RUNTIME / 'tmp'
CACHE = RUNTIME / 'cache'
SELENIUM_CACHE = RUNTIME / 'selenium-cache'
DSH_HOME = RUNTIME / 'dsh-home'
AGENTS_HOME = RUNTIME / 'agents-home'
WORKSPACE = RUNTIME / 'workspace'
LOGS = RUNTIME / 'logs'
EVIDENCE = RUNTIME / 'evidence'
AUDIT_EVIDENCE = REPO / '.screenshots' / 'real-host-20261117' / 'evidence'
FIXTURE_PORT = int(os.environ.get('FIXTURE_PORT', '38173'))
FIXTURE_URL = f'http://127.0.0.1:{FIXTURE_PORT}/fixture/app.html'
HOST_PORT = int(os.environ.get('AUDIT_HOST_PORT', '38380'))
HOST_URL = f'http://127.0.0.1:{HOST_PORT}/'
HOST_LOGIN_FILE = RUNTIME / 'host-login-url'
GECKODRIVER = '/usr/sbin/geckodriver'
FIREFOX = '/usr/lib/firefox/firefox'


def _mkdirs() -> None:
    for path in (RUNTIME, HOME, TMP, CACHE, SELENIUM_CACHE, DSH_HOME, AGENTS_HOME,
                WORKSPACE, LOGS, EVIDENCE):
        path.mkdir(parents=True, exist_ok=True)


def bootstrap() -> None:
    """Point every writable cache at the workspace runtime before Selenium runs."""
    _mkdirs()
    os.environ.update(
        HOME=str(HOME),
        TMPDIR=str(TMP),
        XDG_CACHE_HOME=str(CACHE),
        SE_CACHE_PATH=str(SELENIUM_CACHE),
        MOZ_CRASHREPORTER_DISABLE='1',
        PYTHONDONTWRITEBYTECODE='1',
    )
    os.environ.pop('MOZ_CRASHREPORTER', None)
    tempfile.tempdir = str(TMP)


def new_profile():
    """Create a throwaway Firefox profile and pin it to the workspace runtime."""
    from selenium.webdriver.firefox.firefox_profile import FirefoxProfile

    profile = FirefoxProfile()
    for key, value in {
        'extensions.enabledScopes': 0,
        'extensions.autoDisableScopes': 15,
        'browser.startup.homepage': 'about:blank',
        'datareporting.healthreport.uploadEnabled': False,
        'toolkit.telemetry.enabled': False,
        'browser.safebrowsing.downloads.enabled': False,
        'network.captive-portal-service.enabled': False,
        'network.connectivity-service.enabled': False,
    }.items():
        profile.set_preference(key, value)
    target = Path(profile.path).resolve()
    if not target.is_relative_to(RUNTIME.resolve()):
        raise RuntimeError(f'refusing Firefox profile outside runtime: {target}')
    return profile


@contextmanager
def firefox(name: str = 'gui', headless: bool = True, size=(1440, 1000)):
    """Yield a driver whose profile/cache/logs all stay inside the workspace."""
    bootstrap()
    from selenium import webdriver
    from selenium.webdriver.firefox.options import Options
    from selenium.webdriver.firefox.service import Service

    profile = new_profile()
    opts = Options()
    opts.binary_location = FIREFOX
    if headless:
        opts.add_argument('--headless')
    opts.profile = profile
    driver = None
    try:
        driver = webdriver.Firefox(
            service=Service(
                executable_path=GECKODRIVER,
                log_output=str(LOGS / f'{name}-geckodriver.log'),
            ),
            options=opts,
        )
        driver.set_window_size(*size)
        actual = Path(driver.capabilities['moz:profile']).resolve()
        if not actual.is_relative_to(RUNTIME.resolve()):
            raise RuntimeError(f'refusing driver profile outside runtime: {actual}')
        yield driver
    finally:
        if driver is not None:
            driver.quit()
        target = Path(profile.path).resolve()
        if not target.is_relative_to(RUNTIME.resolve()):
            raise RuntimeError(f'refuse cleanup outside workspace: {target}')
        shutil.rmtree(target, ignore_errors=True)


def open_target(driver, target: str) -> str:
    """Navigate the driver to a supported target and return the final URL."""
    if target == 'fixture':
        driver.get(FIXTURE_URL)
    elif target == 'host':
        # The isolated host prints its one-time login URL; audit_host.py saves it
        # here.  Opening it is the official login handoff - no credential file
        # parsing and no hand-rolled cookie minting.  The token never leaves this
        # gitignored runtime file and is never printed.
        login = (RUNTIME / 'host-login-url').read_text().strip()
        if not login:
            raise SystemExit('runtime host-login-url is empty; restart test/audit_host.py')
        driver.get(login)
        if driver.current_url == login:
            driver.get(HOST_URL)
    else:
        driver.get(target)
    return driver.current_url
