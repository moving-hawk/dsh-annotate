#!/usr/bin/env python3
"""End-to-end interaction probe: select -> annotate -> mark/tag -> dock -> draft."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402


def js(driver, script, *args):
    return driver.execute_script(script, *args)


def wait_for(driver, css, timeout=6):
    WebDriverWait(driver, timeout).until(
        lambda d: len(d.find_elements(By.CSS_SELECTOR, css)) > 0
    )
    return driver.find_elements(By.CSS_SELECTOR, css)


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2)
        open_session(driver, "知乎UI重构与元素精简")
        for _ in range(20):
            if js(driver, "return document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"],[data-chat-flow-kind=\"assistant\"]').length") > 0:
                break
            time.sleep(0.3)
        time.sleep(1.5)

        selection = js(driver, """
            const rows = [...document.querySelectorAll(
              '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
              '[data-chat-flow-kind="assistant-step"][data-chat-node-key]')];
            const row = rows.filter(r => r.offsetParent !== null).pop();
            if (!row) return {ok:false, reason:'no visible assistant row'};
            const p = [...row.querySelectorAll('p')].find(el => (el.innerText||'').trim().length > 30);
            if (!p) return {ok:false, reason:'no paragraph'};
            const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
            let node = null;
            while ((node = walker.nextNode())) { if ((node.nodeValue||'').trim().length >= 8) break; }
            if (!node) return {ok:false, reason:'no text node'};
            const start = 1, end = Math.min(start + Math.min(12, node.nodeValue.length - 1), node.nodeValue.length);
            const range = document.createRange();
            range.setStart(node, start); range.setEnd(node, end);
            const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
            const rect = range.getBoundingClientRect();
            document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true,
              clientX: rect.left + 4, clientY: rect.bottom - 2, button: 0}));
            return {ok:true, quote: node.nodeValue.slice(start, end), key: row.getAttribute('data-chat-node-key'),
                    turn: row.getAttribute('data-chat-turn'), rect: rect.toJSON()};
        """)
        print("SELECT:", json.dumps(selection, ensure_ascii=False))
        if not selection.get("ok"):
            return

        time.sleep(0.4)
        bars = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        print("BAR:", [b.text for b in bars])
        if not bars:
            return
        bars[0].click()
        wait_for(driver, ".dshAnnoEditor textarea")
        editor = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor")
        print("EDITOR:", editor.text.replace("\n", " | ")[:200])
        textarea = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor textarea")
        textarea.send_keys("这里说的重渲染具体指什么？")
        driver.save_screenshot(str(SHOT_DIR / "editor.png"))
        driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor .dshAnnoBtn:not(.dshAnnoBtnSecond)").click()
        time.sleep(0.8)

        state = js(driver, """
            const row = document.querySelector('[data-chat-node-key="' + arguments[0] + '"]');
            const mark = row ? row.querySelector('span.dshAnnoMark') : null;
            const tag = row ? row.querySelector('sup.dshAnnoTag') : null;
            const seat = document.querySelector('[data-composer-seat]');
            const editable = seat ? seat.querySelector('[contenteditable="true"], textarea') : null;
            const pill = document.querySelector('[data-dsh-anno-pill]');
            return {
              mark: !!mark, markText: mark ? mark.textContent : null,
              markBorder: mark ? getComputedStyle(mark).borderBottomStyle : null,
              tag: tag ? tag.textContent : null,
              dock: !!document.querySelector('.dshAnnoDock'),
              count: (document.querySelector('[data-dsh-anno-count]')||{}).textContent || null,
              pill: pill ? pill.innerText : null,
              composer: editable ? (editable.innerText || editable.value || '') : null,
              record: JSON.parse(localStorage.getItem('dsh-annotate/v1/' + arguments[1]) || 'null')
            };
        """, selection["key"], js(driver, "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')"))
        print("STATE:", json.dumps(state, ensure_ascii=False, indent=2)[:2500])

        # hover the tag -> tooltip
        tag_el = driver.find_element(By.CSS_SELECTOR, "sup.dshAnnoTag")
        ActionChains(driver).move_to_element(tag_el).perform()
        time.sleep(0.4)
        tips = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoTip")
        print("TIP:", tips[0].text.replace("\n", " | ")[:200] if tips else None)

        # open the dock panel
        driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-pill]").click()
        time.sleep(0.3)
        panel = driver.find_elements(By.CSS_SELECTOR, "[data-dsh-anno-panel]")
        print("PANEL:", panel[0].text.replace("\n", " | ")[:300] if panel else None)
        driver.save_screenshot(str(SHOT_DIR / "annotated.png"))
        print("SHOT:", SHOT_DIR / "annotated.png")
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
