#!/usr/bin/env python3
"""v0.10: reader starts at the passage, stays open, drags, remembers position."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_checks import save_note  # noqa: E402
from gui_v4 import composer, open_history, type_text, new_session, store_state, delete_session  # noqa: E402

SELECT_LAST = """
    const rows = [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')];
    const row = rows.filter(r => r.offsetParent !== null && (r.innerText||'').length > 120).pop();
    if (!row) return {ok:false, reason:'no row'};
    const ps = [...row.querySelectorAll('p')].filter(p => (p.innerText||'').trim().length > 30);
    const p = ps[ps.length - 1];
    if (!p) return {ok:false, reason:'no last p'};
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let node = null;
    while ((node = walker.nextNode())) { if ((node.nodeValue||'').trim().length >= 8) break; }
    if (!node) return {ok:false, reason:'no text'};
    const range = document.createRange();
    range.setStart(node, 0); range.setEnd(node, Math.min(12, node.nodeValue.length));
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const rect = range.getBoundingClientRect();
    document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true,
      clientX: rect.left + 4, clientY: rect.bottom - 2, button: 0}));
    return {ok:true, quote: node.nodeValue.slice(0,12), text:(row.innerText||'').slice(0,40)};
"""


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    sid = None
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        new_session(driver)
        type_text(driver, "Explain Rayleigh scattering in four short paragraphs. Do not use tools.")
        turn1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, turn1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("SID:", sid)
        time.sleep(0.8)

        picked = driver.execute_script(SELECT_LAST)
        print("SELECT:", picked)
        if not picked.get("ok"):
            from gui_checks import SELECT_JS
            picked = driver.execute_script(SELECT_JS)
            print("FALLBACK SELECT:", picked)
        for _ in range(30):
            if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"):
                break
            time.sleep(0.1)
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button"))
        time.sleep(0.35)
        save_note(driver, "这一段的注释")
        time.sleep(1.0)

        # Open the reader from the sidebar item (sidebar opens on demand now).
        print("OPEN HISTORY:", open_history(driver))
        time.sleep(0.4)
        driver.execute_script("""
          const it = document.querySelector('[data-dsh-anno-row]');
          it.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.5)
        state = driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (!r) return null;
          const body = r.querySelector('.dshAnnoReaderBody');
          const mark = r.querySelector('.dshAnnoReaderMark');
          const br = body.getBoundingClientRect(), mr = mark ? mark.getBoundingClientRect() : null;
          return {scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight,
                  markVisible: mr ? (mr.top >= br.top - 2 && mr.bottom <= br.bottom + 2) : null,
                  pos: {left: r.style.left, top: r.style.top},
                  rect: r.getBoundingClientRect().toJSON()};
        """)
        print("READER STATE:", json.dumps(state, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v10_reader.png"))

        # Mouse leave must not close.
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('mouseleave', {bubbles:false}));
        """)
        time.sleep(0.4)
        print("AFTER MOUSELEAVE:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))

        # Drag by the grip.
        before = driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          return {left: parseInt(r.style.left), top: parseInt(r.style.top)};
        """)
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          const grip = r.querySelector('.dshAnnoReaderGrip');
          const gr = grip.getBoundingClientRect();
          grip.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true, button:0,
            clientX: gr.left + 5, clientY: gr.top + 5}));
          document.dispatchEvent(new MouseEvent('mousemove', {bubbles:true, clientX: gr.left + 95, clientY: gr.top + 55}));
          document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, button:0}));
        """)
        time.sleep(0.3)
        after = driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          return {exists:!!r, left: parseInt(r.style.left), top: parseInt(r.style.top)};
        """)
        print("DRAG:", before, "->", after)
        driver.save_screenshot(str(SHOT_DIR / "v10_reader_dragged.png"))

        # Typing in the composer must not close it.
        type_text(driver, "test")
        time.sleep(0.5)
        print("AFTER TYPING:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))

        # Right-click inside closes; reopening uses the dragged position.
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.3)
        print("AFTER INNER RIGHT-CLICK:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))
        driver.execute_script("""
          const it = document.querySelector('[data-dsh-anno-row]');
          it.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.4)
        reopened = driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          return r ? {left: parseInt(r.style.left), top: parseInt(r.style.top)} : null;
        """)
        print("REOPENED POSITION:", reopened)
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)
        if sid:
            try:
                delete_session(sid)
            except Exception as error:  # noqa: BLE001
                print("DELETE FAILED:", error)


if __name__ == "__main__":
    main()
