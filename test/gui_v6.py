#!/usr/bin/env python3
"""v0.6 checks: adaptive note tooltip, sidebar preview pane, overlap line, chip preview."""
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
        type_text(driver, "Explain Rayleigh scattering in three short paragraphs. Do not use tools.")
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

        print("A1:", annotate(driver, "短注释"))
        long_note = "这是一条很长的注释。" * 12
        print("A2:", annotate(driver, long_note))
        st = store_state(driver)
        ids = [i["id"] for i in st["items"]]
        print("IDS:", ids)

        # Sidebar: overlap line + preview pane.
        sidebar = driver.execute_script("""
          const rows = [...document.querySelectorAll('[data-dsh-anno-row]')];
          return { rows: rows.length, overlaps: [...document.querySelectorAll('[data-dsh-anno-sb-overlap]')].map(e=>e.textContent) };
        """)
        print("SIDEBAR ROWS:", sidebar)
        driver.execute_script("""
          const item = document.querySelector('[data-dsh-anno-row]');
          if (item) item.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.6)
        pane = driver.execute_script("""
          const p = document.querySelector('[data-dsh-anno-sb-pane]');
          const item = document.querySelector('[data-dsh-anno-row]');
          const sb = document.querySelector('[data-dsh-anno-sidebar]');
          if (!p) return null;
          const pr = p.getBoundingClientRect(), ir = item.getBoundingClientRect(), sr = sb.getBoundingClientRect();
          return {text: p.innerText.slice(0, 200), textLen: p.innerText.length,
                  pane: {top: pr.top, height: pr.height, left: pr.left, width: pr.width},
                  item: {top: ir.top, bottom: ir.bottom},
                  sidebar: {top: sr.top, bottom: sr.bottom, left: sr.left, right: sr.right},
                  coversItem: pr.top < ir.bottom && pr.bottom > ir.top,
                  scrollable: p.scrollHeight > p.clientHeight};
        """)
        print("PANE:", json.dumps(pane, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v6_sidebar_pane.png"))

        # Mark hover: only the comment, adaptive.
        driver.execute_script("""
          const m = document.querySelector('span.dshAnnoMark');
          if (m) m.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.4)
        tip = driver.execute_script("""
          const t = document.querySelector('.dshAnnoTip');
          if (!t) return null;
          return {cls: t.className, textLen: t.innerText.length, text: t.innerText.slice(0, 60),
                  hasContext: !!t.querySelector('.dshAnnoTipContext'),
                  width: t.getBoundingClientRect().width, height: t.getBoundingClientRect().height,
                  scrollable: t.scrollHeight > t.clientHeight};
        """)
        print("MARK TIP:", json.dumps(tip, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v6_mark_tip.png"))

        # Sup: no preview.
        driver.execute_script("""
          const s = document.querySelector('sup.dshAnnoTag');
          if (s) s.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.5)
        print("TIP AFTER SUP:", driver.execute_script("return !!document.querySelector('.dshAnnoTip')"))

        # Composer chip preview: message copy, no native title, scrollable.
        type_text(driver, "!" + ids[0] + "!")
        time.sleep(1.0)
        driver.execute_script("""
          const chip = document.querySelector('[data-composer-chip="annotate"]');
          if (chip) chip.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.5)
        chip = driver.execute_script("""
          const c = document.querySelector('.dshAnnoChipPreview');
          const chip = document.querySelector('[data-composer-chip="annotate"]');
          if (!c) return null;
          return {textLen: c.innerText.length, text: c.innerText.slice(0, 160),
                  scrollable: c.scrollHeight > c.clientHeight,
                  rect: c.getBoundingClientRect().toJSON(),
                  chipTitle: chip ? (chip.getAttribute('title') || ([...chip.querySelectorAll('[title]')].map(e=>e.getAttribute('title')).join('|'))) : null};
        """)
        print("CHIP PREVIEW:", json.dumps(chip, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v6_chip_preview.png"))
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
