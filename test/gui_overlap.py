#!/usr/bin/env python3
"""Overlap clusters: latest visible, right-click cycles, sidebar preview."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402


def open_zhihu(driver):
    for attempt in range(3):
        open_session(driver, "知乎UI重构与元素精简")
        for _ in range(30):
            ready = driver.execute_script(
                "const s=document.querySelector('[data-conversation-session]');"
                "return !!s && s.getAttribute('data-conversation-session')==='session-7ae2f0e5-0a51-4140-91f5-89c678a2b1ca' &&"
                "document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length>0"
            )
            if ready:
                return True
            time.sleep(0.4)
    return False


def annotate(driver, note):
    sel = driver.execute_script(SELECT_JS)
    for _ in range(40):
        bars = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        if bars:
            break
        time.sleep(0.1)
    if not bars:
        print("NO BAR for", sel)
        return False
    driver.execute_script("arguments[0].click()", bars[0])
    time.sleep(0.35)
    save_note(driver, note)
    time.sleep(0.8)
    return True


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        open_zhihu(driver)
        time.sleep(1)

        print("A1:", annotate(driver, "第一条注释"))
        print("A2:", annotate(driver, "第二条注释"))

        st = driver.execute_script(
            """
            const marks = [...document.querySelectorAll('span.dshAnnoMark')];
            const tag = document.querySelector('sup.dshAnnoTag');
            const sb = document.querySelector('[data-dsh-anno-sidebar]');
            return {
              tags: [...document.querySelectorAll('sup.dshAnnoTag')].map(e => e.textContent),
              markClasses: marks.map(m => m.className),
              markColor: tag ? getComputedStyle(tag).color : null,
              sidebar: sb ? sb.innerText : null,
              store: JSON.parse(localStorage.getItem('dsh-annotate/v1/' + document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')) || 'null')
            };
            """
        )
        print("TAGS:", st["tags"], "CLASSES:", st["markClasses"], "COLOR:", st["markColor"])
        print("SIDEBAR:", (st["sidebar"] or "").replace("\n", " | ")[:600])
        driver.save_screenshot(str(SHOT_DIR / "v3_overlap.png"))

        item = driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-row]")
        ActionChains(driver).move_to_element(item).perform()
        time.sleep(0.5)
        preview = driver.execute_script("const e=document.querySelector('.dshAnnoSbCtx'); return e?e.innerText:null")
        print("SIDEBAR PREVIEW:", (preview or "").replace("\n", " | ")[:200])
        driver.save_screenshot(str(SHOT_DIR / "v3_sidebar_hover.png"))

        driver.execute_script("""
          const m = document.querySelector('span.dshAnnoMark');
          if (m) {
            m.scrollIntoView({block:'center'});
            m.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, clientX: 100, clientY: 100}));
          }
        """)
        time.sleep(0.6)
        print("TAG AFTER RIGHT CLICK:", driver.execute_script(
            "const t=document.querySelector('sup.dshAnnoTag'); return t?t.textContent:null"))

        driver.execute_script("""
          window.getSelection().removeAllRanges();
          const m = document.querySelector('span.dshAnnoMark');
          if (m) m.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, button: 0}));
        """)
        time.sleep(0.8)
        ed = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoEditor")
        print("EDITOR AFTER MARK CLICK:", bool(ed), (ed[0].text.replace("\n", " | ")[:160] if ed else None))
        driver.save_screenshot(str(SHOT_DIR / "v3_mark_click.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
