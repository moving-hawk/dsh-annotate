#!/usr/bin/env python3
"""v0.9: right-click reader popups, sent user tag, no hover chip card."""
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
from gui_v4 import composer, open_history, type_text, new_session, annotate, store_state, delete_session  # noqa: E402


def contextmenu(driver, selector):
    return driver.execute_script("""
      const el = document.querySelector(arguments[0]);
      if (!el) return false;
      el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2, clientX:100, clientY:100}));
      return true;
    """, selector)


def reader_info(driver):
    return driver.execute_script("""
      const r = document.querySelector('.dshAnnoReader');
      if (!r) return null;
      const rect = r.getBoundingClientRect();
      return {text: r.innerText.slice(0, 140), len: r.innerText.length,
              rect: rect.toJSON(), scrollable: r.scrollHeight > r.clientHeight,
              maxHeight: getComputedStyle(r).maxHeight, width: rect.width};
    """)


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    sid = None
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        driver.execute_script("window.__errs = []; window.addEventListener('error', e => window.__errs.push(String(e.message) + ' @' + (e.filename||'').split('/').pop() + ':' + e.lineno));")
        new_session(driver)
        type_text(driver, "Explain why the sky is blue in two sentences. Do not use tools.")
        turn1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, turn1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("SID:", sid, "VERSION:", driver.execute_script(
            "return document.documentElement.getAttribute('data-dsh-annotate-version')"))
        time.sleep(0.8)

        annotate(driver, "第一条")
        annotate(driver, "第二条")
        st = store_state(driver)
        ids = [i["id"] for i in st["items"]]
        print("IDS:", ids)

        # Sidebar item right-click -> reader. The sidebar opens on demand now.
        print("OPEN HISTORY:", open_history(driver))
        time.sleep(0.4)
        item = "[data-dsh-anno-row]"
        print("SB CONTEXT:", contextmenu(driver, item))
        time.sleep(0.4)
        print("SB READER:", json.dumps(reader_info(driver), ensure_ascii=False)[:500])
        driver.save_screenshot(str(SHOT_DIR / "v9_sidebar_reader.png"))
        # right-click inside reader hides it
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.3)
        print("READER AFTER INNER RIGHT-CLICK:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))
        # Toggle: open again, then a second right-click on the same item closes it.
        contextmenu(driver, item); time.sleep(0.3)
        contextmenu(driver, item); time.sleep(0.3)
        print("READER AFTER TOGGLE:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))

        # Reference and send.
        type_text(driver, "!" + ids[0] + "!")
        time.sleep(0.8)
        type_text(driver, " please explain")
        turn2 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        time.sleep(3.0)
        sent = driver.execute_script("""
          return { userTags: document.querySelectorAll('[data-dsh-anno-user-tag]').length,
                   userQuotes: document.querySelectorAll('.dshAnnoUserQuote').length,
                   raw: [...document.querySelectorAll('[data-chat-flow-kind="user"]')].slice(-1)[0]?.innerText.slice(0,160) };
        """)
        print("SENT:", json.dumps(sent, ensure_ascii=False))
        print("PAGE ERRORS:", driver.execute_script("return window.__errs"))
        driver.save_screenshot(str(SHOT_DIR / "v9_sent.png"))

        # Right-click the user tag -> reader.
        print("TAG CONTEXT:", contextmenu(driver, "[data-dsh-anno-user-tag]"))
        time.sleep(0.4)
        print("TAG READER:", json.dumps(reader_info(driver), ensure_ascii=False)[:400])
        driver.save_screenshot(str(SHOT_DIR / "v9_tag_reader.png"))
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('mouseleave', {bubbles:false}));
        """)
        time.sleep(0.4)
        print("READER AFTER LEAVE:", driver.execute_script("return !!document.querySelector('.dshAnnoReader')"))

        # Hover the chip: no hover card; right-click the chip: reader.
        st2 = store_state(driver)
        pending = [i for i in st2["items"] if not i["sentAt"]]
        pending_id = pending[0]["id"] if pending else ids[1]
        print("PENDING AFTER SEND:", pending_id)
        type_text(driver, "!" + pending_id + "!")
        time.sleep(0.8)
        driver.execute_script("""
          const chip = document.querySelector('[data-composer-chip="annotate"]');
          if (chip) chip.dispatchEvent(new MouseEvent('mouseover', {bubbles:true}));
        """)
        time.sleep(0.4)
        print("CHIP HOVER CARD:", driver.execute_script("return !!document.querySelector('.dshAnnoChipPreview')"))
        print("CHIP CONTEXT:", contextmenu(driver, "[data-composer-chip='annotate']"))
        time.sleep(0.4)
        print("CHIP READER:", json.dumps(reader_info(driver), ensure_ascii=False)[:400])
        driver.save_screenshot(str(SHOT_DIR / "v9_chip_reader.png"))

        # Wait for the reply, then delete the throwaway session.
        wait_turn_done(driver, turn2, timeout=120)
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
