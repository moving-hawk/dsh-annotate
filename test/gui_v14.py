#!/usr/bin/env python3
"""v0.14: marker tag left-click lists references and jumps to one."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_v4 import annotate, composer, type_text, new_session, store_state, delete_session  # noqa: E402


def marker_click(driver):
    driver.execute_script("""
      const s = document.querySelector('sup.dshAnnoTag');
      if (s) s.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
    """)
    time.sleep(0.45)


def popup_state(driver):
    return driver.execute_script("""
      const c = document.querySelector('.dshAnnoChooser');
      if (!c) return null;
      return {
        head: c.querySelector('.dshAnnoChooserHead').innerText,
        rows: [...c.querySelectorAll('.dshAnnoChooserRow')].map(r => ({
          kind: r.getAttribute('data-dsh-anno-ref-kind'),
          label: r.querySelector('.dshAnnoChooserBadge').innerText,
          text: r.querySelector('.dshAnnoChooserNote').innerText
        })),
        empty: c.querySelector('.dshAnnoChooserEmpty') ? true : false
      };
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
        new_session(driver)
        print("VERSION:", driver.execute_script(
            "return document.documentElement.getAttribute('data-dsh-annotate-version')"))
        type_text(driver, "Explain Rayleigh scattering in two sentences. Do not use tools.")
        t1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, t1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        time.sleep(0.8)
        annotate(driver, "弹性散射那条")
        st = store_state(driver)
        aid = st["items"][0]["id"]
        print("AID:", aid)

        marker_click(driver)
        print("EMPTY REFS:", json.dumps(popup_state(driver), ensure_ascii=False))
        marker_click(driver)  # toggle closed
        print("CLOSED:", driver.execute_script("return !!document.querySelector('.dshAnnoChooser')"))

        # reference from the composer draft
        type_text(driver, "!" + aid + "!")
        time.sleep(0.8)
        marker_click(driver)
        draft_refs = popup_state(driver)
        print("DRAFT REFS:", json.dumps(draft_refs, ensure_ascii=False))
        driver.execute_script("""
          const row = document.querySelector('.dshAnnoChooserRow');
          if (row) row.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
        """)
        time.sleep(0.5)
        print("AFTER JUMP DRAFT:", driver.execute_script("""
          return {popup: !!document.querySelector('.dshAnnoChooser'),
                  chipFlash: document.querySelectorAll('[data-composer-chip="annotate"].dshAnnoFlash').length};
        """))

        # send it, then the marker lists the sent bubble as a reference
        type_text(driver, " 请补充条件")
        t2 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, t2):
            print("NO SECOND ANSWER")
            return
        time.sleep(1.5)
        marker_click(driver)
        sent_refs = popup_state(driver)
        print("SENT REFS:", json.dumps(sent_refs, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v14_refs.png"))
        before = driver.execute_script("const s = document.querySelector('[data-conversation-scroll]'); return s ? s.scrollTop : 0")
        driver.execute_script("""
          const rows = [...document.querySelectorAll('.dshAnnoChooserRow')];
          const user = rows.find(r => r.getAttribute('data-dsh-anno-ref-kind') === 'user');
          if (user) user.click();
        """)
        time.sleep(1.0)
        after = driver.execute_script("""
          const s = document.querySelector('[data-conversation-scroll]');
          return {scroll: s ? s.scrollTop : 0,
                  popup: !!document.querySelector('.dshAnnoChooser'),
                  flash: document.querySelectorAll('.dshAnnoFlash').length,
                  blockFlash: document.querySelectorAll('.dshAnnoUserAnno.dshAnnoFlash').length};
        """)
        print("AFTER JUMP SENT:", json.dumps(after), "BEFORE SCROLL:", before)
        driver.save_screenshot(str(SHOT_DIR / "v14_refs_jump.png"))
        print("SUMMARY:", json.dumps({
            "emptyState": bool(draft_refs is not None),
            "emptyRefs": None,
            "draftRowKinds": [r["kind"] for r in (draft_refs or [])["rows"]] if draft_refs else None,
            "sentKinds": [r["kind"] for r in (sent_refs or [])["rows"]] if sent_refs else None,
            "jumpClosedPopup": after["popup"] is False,
            "flash": after["flash"],
        }, ensure_ascii=False))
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
