#!/usr/bin/env python3
"""v0.5 checks in a throwaway session: patterns, note-only hover, sidebar preview."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402
from gui_v4 import composer, type_text, new_session, annotate, store_state, delete_session  # noqa: E402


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
        type_text(driver, "In one short sentence, why are leaves green? Do not use tools.")
        turn1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        print("WAIT", turn1)
        if not wait_turn_done(driver, turn1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("SID:", sid)
        time.sleep(0.8)

        print("A1:", annotate(driver, "note one"))
        print("A2:", annotate(driver, "note two"))
        st = store_state(driver)
        ids = [i["id"] for i in st["items"]]
        print("IDS:", ids)

        # Pattern insertion: !2-[1,2]! must produce two chips.
        type_text(driver, "!2-[1,2]!")
        time.sleep(1.2)
        st = store_state(driver)
        print("AFTER PATTERN CHIPS:", st["chips"])
        driver.save_screenshot(str(SHOT_DIR / "v5_pattern.png"))

        # Mark hover: note only, no context block.
        driver.execute_script("""
          const m = document.querySelector('span.dshAnnoMark');
          if (m) m.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.4)
        tip = driver.execute_script("""
          const t = document.querySelector('.dshAnnoTip');
          if (!t) return null;
          return {text: t.innerText, hasContext: !!t.querySelector('.dshAnnoTipContext')};
        """)
        print("MARK TIP:", json.dumps(tip, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v5_mark_tip.png"))

        # Sup hover: no preview; the tip must disappear.
        driver.execute_script("""
          const s = document.querySelector('sup.dshAnnoTag');
          if (s) s.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.5)
        print("TIP AFTER SUP:", driver.execute_script("return !!document.querySelector('.dshAnnoTip')"))

        # Sidebar item hover preview must stay inside the sidebar.
        driver.execute_script("""
          const item = document.querySelector('[data-dsh-anno-row]');
          if (item) item.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.6)
        prev = driver.execute_script("""
          const p = document.querySelector('.dshAnnoSbCtx');
          const sb = document.querySelector('[data-dsh-anno-sidebar]');
          if (!p || !sb) return null;
          const pr = p.getBoundingClientRect(), sr = sb.getBoundingClientRect();
          return {text: p.innerText.slice(0, 100), inside: pr.left >= sr.left - 1 && pr.right <= sr.right + 1,
                  width: pr.width, height: pr.height, scrollable: p.scrollHeight > p.clientHeight,
                  sb: {left: sr.left, right: sr.right, height: sr.height}};
        """)
        print("SIDEBAR PREVIEW:", json.dumps(prev, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v5_sidebar_preview.png"))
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
