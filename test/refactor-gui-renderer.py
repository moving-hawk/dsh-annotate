#!/usr/bin/env python3
"""Real Firefox + original installed MarkdownText, synthetic data only."""
from pathlib import Path
import os
import json
import shutil
import time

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
    # The fixture never boots the DSH app: it materializes the installed React and
    # MarkdownText bundles directly, so no boot attempt (and no profile/session).
    assert evidence['fixture']['expectedBootStops']==0, evidence['fixture']
    assert not evidence['fixture']['networkAttempts'], evidence
    assert not evidence['fixture']['errors'], evidence
    assert not evidence['fixture']['violations'], evidence
    assert evidence['mathml']>=2
    assert '  return x * x;' in evidence['source']
    assert all(url.startswith('http://127.0.0.1:38173/') for url in evidence['resources'])
    print(json.dumps(evidence,ensure_ascii=False,indent=2))

    # ---- Display-math matrix: which written forms the renderer typesets as a
    # block (`.katex-display`, i.e. what a formula clip can be numbered on) and
    # which stay inline or literal. This is the ground truth the host extractor
    # and the DOM registry are compared against; it also pins the two divergent
    # forms (inline `$$b$$` in prose, unparsable TeX) as known limitations.
    MATRIX = [
        ('para\n\n$$x$$\n\npara', 1, 'standalone line is display'),
        ('前面 $$b$$ 中间', 0, 'inline in prose is inline math'),
        ('前面\n$$b$$\n后面', 1, 'a line of its own inside a paragraph is display'),
        ('- $$b$$', 1, 'a list item body is display'),
        ('## $$b$$', 1, 'a heading whose whole content is the formula is display'),
        ('> $$b$$', 1, 'a blockquote body is display'),
        ('$$a$$ $$b$$', 0, 'two formulas on one line are inline'),
        ('$$x\ny$$', 1, 'a multi-line run is display'),
        ('$$x$$ 尾巴', 0, 'trailing prose keeps it inline'),
        ('\\[x\\]', 1, "\\[...\\] on its own line is display"),
        ('前面 \\[x\\] 后面', 0, "inline \\[...\\] is literal text"),
        ('**$$x$$**', 0, 'emphasis-wrapped formula is inline'),
        ('```math\nx\n```', 1, 'a math fence is display'),
        ('    $$x$$', 0, 'an indented code block is never math'),
        ('$$\n\\frac{1\n$$', 0, 'unparsable TeX stays literal'),
    ]
    matrix = []
    for text, expected, label in MATRIX:
        driver.execute_script('window.fixtureRender(arguments[0], false);', text)
        time.sleep(0.25)
        counts = driver.execute_script('''
            return {display: document.querySelectorAll('#rendered .katex-display').length,
                    katex: document.querySelectorAll('#rendered .katex').length};''')
        matrix.append({'text': text, 'label': label, 'display': counts['display'],
                       'katex': counts['katex'], 'expected': expected})
        assert counts['display'] == expected, (text, label, counts)
    (ROOT/'evidence'/'renderer-matrix.json').write_text(
        json.dumps(matrix, ensure_ascii=False, indent=2))

    # ---- Streaming regression (the misaligned-text report). The first chunk
    # ends inside an unclosed bold run, so the host must later swap that Text
    # node for a <strong>. Rendering the next chunk and the settled form must
    # leave one <strong>, no bare `**` and no duplicated prefix.
    def stream(text, streaming):
        driver.execute_script('window.fixtureRender(arguments[0], arguments[1]);', text, streaming)
        time.sleep(0.3)
        return driver.execute_script('''
            const host = document.getElementById('rendered');
            const strongs = host.querySelectorAll('strong');
            const text = host.textContent;
            return {strongs: strongs.length,
                    strongText: [...strongs].map(s => s.textContent).join('|'),
                    bareMarkers: (text.match(/[*][*]/g) || []).length,
                    text: text,
                    boldPart: host.querySelector('p') ? host.querySelector('p').textContent : ''};''')

    first = stream('!7-1! **开头片段', True)
    assert first['strongs'] == 0, first
    assert first['bareMarkers'] == 1, (first, 'the unclosed run stays literal during streaming')
    second = stream('!7-1! **开头片段后续。**', True)
    assert second['strongs'] == 1, second
    assert second['bareMarkers'] == 0, second
    settled = stream('!7-1! **开头片段后续。**', False)
    assert settled['strongs'] == 1, settled
    assert settled['bareMarkers'] == 0, settled
    assert settled['strongText'] == '开头片段后续。', settled
    assert settled['text'].count('开头片段') == 1, settled
    (ROOT/'evidence'/'renderer-stream.json').write_text(json.dumps(
        {'first': first, 'second': second, 'settled': settled},
        ensure_ascii=False, indent=2))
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
