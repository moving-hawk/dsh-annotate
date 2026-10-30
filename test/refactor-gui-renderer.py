#!/usr/bin/env python3
"""Real Firefox + original installed MarkdownText, synthetic data only."""
from pathlib import Path
import os
import json
import shutil

ROOT = Path(__file__).resolve().parent.parent / '.screenshots' / 'refactor'
ROOT.mkdir(parents=True, exist_ok=True)
for name in ('home', 'tmp', 'cache', 'selenium-cache', 'evidence'):
    (ROOT / name).mkdir(exist_ok=True)
os.environ.update(HOME=str(ROOT/'home'), TMPDIR=str(ROOT/'tmp'), XDG_CACHE_HOME=str(ROOT/'cache'), SE_CACHE_PATH=str(ROOT/'selenium-cache'), MOZ_CRASHREPORTER_DISABLE='1', PYTHONDONTWRITEBYTECODE='1')
import tempfile
tempfile.tempdir = str(ROOT / 'tmp')
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.firefox.firefox_profile import FirefoxProfile
from selenium.webdriver.support.ui import WebDriverWait

profile = FirefoxProfile()
for key,value in {'extensions.enabledScopes':0,'extensions.autoDisableScopes':15,'browser.startup.homepage':'about:blank','datareporting.healthreport.uploadEnabled':False,'toolkit.telemetry.enabled':False,'browser.safebrowsing.downloads.enabled':False,'network.captive-portal-service.enabled':False,'network.connectivity-service.enabled':False}.items():
    profile.set_preference(key,value)
opts=Options()
opts.binary_location='/usr/lib/firefox/firefox'
opts.add_argument('--headless')
opts.profile=profile
service=Service(executable_path='/usr/sbin/geckodriver',log_output=str(ROOT/'geckodriver.log'))
driver=None
try:
    driver=webdriver.Firefox(service=service,options=opts)
    actual=Path(driver.capabilities['moz:profile']).resolve()
    assert actual.is_relative_to(ROOT.resolve()), f'Profile escaped workspace: {actual}'
    driver.set_window_size(1280, 1000)
    driver.get('http://127.0.0.1:38173/fixture/renderer.html')
    WebDriverWait(driver,30).until(lambda d:d.find_element(By.ID,'status').text.startswith(('READY','FAILED')))
    assert driver.find_element(By.ID,'status').text.startswith('READY'), driver.find_element(By.ID,'status').text
    WebDriverWait(driver,15).until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#rendered .katex')) >= 2)
    body=driver.find_element(By.ID,'rendered').text
    evidence=driver.execute_script('return {fixture:window.fixtureEvidence,resources:performance.getEntriesByType("resource").map(x=>x.name),profileTest:"isolated",katex:document.querySelectorAll("#rendered .katex").length,mathml:document.querySelectorAll("#rendered math").length,code:document.querySelectorAll("#rendered pre code").length,source:document.querySelector("#rendered pre code")?.textContent};')
    evidence.update(profile=str(actual), browser=driver.capabilities.get('browserVersion'), renderedText=body)
    (ROOT/'evidence'/'renderer.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2))
    driver.save_screenshot(str(ROOT/'evidence'/'renderer.png'))
    assert evidence['fixture']['expectedBootStops']==1
    assert not evidence['fixture']['networkAttempts'], evidence
    assert not evidence['fixture']['errors'], evidence
    assert not evidence['fixture']['violations'], evidence
    assert evidence['mathml']>=2
    assert '  return x * x;' in evidence['source']
    assert all(url.startswith('http://127.0.0.1:38173/') for url in evidence['resources'])
    print(json.dumps(evidence,ensure_ascii=False,indent=2))
except Exception:
    if driver is not None:
        driver.save_screenshot(str(ROOT/'evidence'/'renderer-failed.png'))
        (ROOT/'evidence'/'renderer-failed.json').write_text(json.dumps({'body':driver.find_element(By.TAG_NAME,'body').text,'fixture':driver.execute_script('return window.fixtureEvidence')},ensure_ascii=False,indent=2))
    raise
finally:
    if driver is not None:
        driver.quit()
    target=Path(profile.path).resolve()
    if not target.is_relative_to(ROOT.resolve()):
        raise RuntimeError(f'Refuse cleanup outside workspace: {target}')
    shutil.rmtree(target,ignore_errors=True)
