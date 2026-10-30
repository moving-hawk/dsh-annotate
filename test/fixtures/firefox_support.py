"""Workspace-only Firefox lifecycle; imports no DSH configuration or sessions."""
from pathlib import Path
from contextlib import contextmanager
import os
import tempfile
import shutil
ROOT = Path(__file__).resolve().parent.parent.parent / '.screenshots' / 'refactor'
for name in ('home','tmp','cache','selenium-cache','evidence'):
    (ROOT/name).mkdir(parents=True,exist_ok=True)
os.environ.update(HOME=str(ROOT/'home'),TMPDIR=str(ROOT/'tmp'),XDG_CACHE_HOME=str(ROOT/'cache'),SE_CACHE_PATH=str(ROOT/'selenium-cache'),MOZ_CRASHREPORTER_DISABLE='1',PYTHONDONTWRITEBYTECODE='1')
tempfile.tempdir=str(ROOT/'tmp')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.firefox.firefox_profile import FirefoxProfile

@contextmanager
def firefox(name):
    profile=FirefoxProfile()
    for key,value in {'extensions.enabledScopes':0,'extensions.autoDisableScopes':15,'browser.startup.homepage':'about:blank','datareporting.healthreport.uploadEnabled':False,'toolkit.telemetry.enabled':False,'browser.safebrowsing.downloads.enabled':False,'network.captive-portal-service.enabled':False,'network.connectivity-service.enabled':False}.items():
        profile.set_preference(key,value)
    opts=Options();opts.binary_location='/usr/lib/firefox/firefox';opts.add_argument('--headless');opts.profile=profile
    driver=None
    try:
        driver=webdriver.Firefox(service=Service(executable_path='/usr/sbin/geckodriver',log_output=str(ROOT/(name+'-geckodriver.log'))),options=opts)
        actual=Path(driver.capabilities['moz:profile']).resolve()
        assert actual.is_relative_to(ROOT.resolve()),actual
        driver.set_window_size(1280,1000)
        yield driver
    finally:
        if driver is not None:
            driver.quit()
        target=Path(profile.path).resolve()
        if not target.is_relative_to(ROOT.resolve()):
            raise RuntimeError(f'Refuse cleanup outside workspace: {target}')
        shutil.rmtree(target,ignore_errors=True)
