#!/usr/bin/env python3
"""Integration (not black-box): native controls inside a sent user bubble survive.

Setup injects a synthetic user message, waits for the Markdown sibling, then
adds a native reference chip (the host shape: <button data-ref-chip="session">)
into the bubble. The next sync tick must remove the sibling and restore the
host bubble instead of hiding the interactive control. Removing the chip again
must heal the Markdown sibling. Evidence goes to .screenshots/refactor/.
"""
import json
import os
import time
from pathlib import Path

from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.support.ui import WebDriverWait

URL = os.environ.get('FIXTURE_URL', 'http://127.0.0.1:38173/fixture/app.html')
KEY = 'user-native-preserve'
EVIDENCE = Path(os.environ.get(
    'EVIDENCE_PATH',
    Path(__file__).resolve().parent.parent / '.screenshots/audit-runtime/evidence/native-preserve.json'))
checks = []


def check(label, ok, detail=None):
    checks.append({'label': label, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + label, '' if detail is None else json.dumps(detail, ensure_ascii=False))


ROW = '#transcript [data-chat-flow-kind="user"][data-chat-node-key="%s"]' % KEY
STATE_JS = r'''
const row = document.querySelector(arguments[0]);
const bubble = row && row.querySelector('[data-message-bubble]');
return {
  rich: row ? row.querySelectorAll('[data-dsh-anno-rich]').length : -1,
  hidden: !!(bubble && bubble.hasAttribute('data-dsh-anno-rich-hidden')),
  display: bubble ? getComputedStyle(bubble).display : null,
  chips: bubble ? bubble.querySelectorAll('[data-ref-chip="session"]').length : -1,
  chipVisible: bubble ? [...bubble.querySelectorAll('[data-ref-chip="session"]')]
      .some(el => el.getClientRects().length > 0) : false,
  text: row ? row.innerText : null
};
'''


def state(driver):
    return driver.execute_script(STATE_JS, ROW)


def main():
    with firefox('native-preserve') as driver:
        driver.get(URL)
        WebDriverWait(driver, 20).until(
            lambda d: 'READY' in d.find_element('id', 'status').text)
        injected = driver.execute_script(
            'return window.fixtureInjectUserMessage(arguments[0], arguments[1]);',
            KEY, 'NATIVE 正文 before chip')
        check('synthetic user row injected', injected and injected.get('ok'), injected)
        WebDriverWait(driver, 8).until(lambda d: state(d)['rich'] == 1)
        before = state(driver)
        check('Markdown sibling mounted before native content', before['rich'] == 1, before)

        driver.execute_script(
            r'''
            const row = document.querySelector(arguments[0]);
            const bubble = row.querySelector('[data-message-bubble]');
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.setAttribute('data-ref-chip', 'session');
            chip.textContent = '合成会话引用';
            bubble.appendChild(chip);
            ''', ROW)
        WebDriverWait(driver, 5).until(lambda d: state(d)['rich'] == 0)
        after = state(driver)
        check('Markdown sibling removed once the bubble owns a native chip',
              after['rich'] == 0, after)
        check('host bubble is visible again', after['display'] != 'none', after)
        check('hidden marker cleared', after['hidden'] is False, after)
        check('native chip stays visible/interactive', after['chipVisible'], after)
        check('visible text preserved', 'NATIVE' in (after['text'] or ''), after)

        driver.execute_script(
            r'''
            const row = document.querySelector(arguments[0]);
            row.querySelector('[data-ref-chip="session"]').remove();
            ''', ROW)
        WebDriverWait(driver, 5).until(lambda d: state(d)['rich'] == 1)
        healed = state(driver)
        check('Markdown sibling heals after the native chip is gone', healed['rich'] == 1, healed)

    result = 'PASS' if all(entry['ok'] for entry in checks) else 'FAIL'
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps({
        'suite': 'gui_native_preserve.py',
        'kind': 'integration (synthetic host, DOM setup; not black-box GUI)',
        'fixture': URL,
        'result': result,
        'checks': checks,
    }, ensure_ascii=False, indent=2))
    print('RESULT:' + result, 'evidence:', EVIDENCE)
    return 0 if result == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
