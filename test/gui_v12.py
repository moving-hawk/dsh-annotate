#!/usr/bin/env python3
"""v0.12: transcript preview stays above the composer; sent annotations are blocks."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_v4 import annotate, composer, type_text, new_session, store_state, delete_session  # noqa: E402


def reader_rect(driver):
    return driver.execute_script("""
      const r = document.querySelector('.dshAnnoReader');
      const seat = document.querySelector('[data-composer-seat]');
      if (!r) return null;
      const rr = r.getBoundingClientRect();
      const sr = seat ? seat.getBoundingClientRect() : null;
      return {top: Math.round(rr.top), bottom: Math.round(rr.bottom), left: Math.round(rr.left),
              right: Math.round(rr.right),
              composerTop: sr ? Math.round(sr.top) : null,
              clearsComposer: sr ? rr.bottom <= sr.top + 1 : true};
    """)


def drag_reader(driver, dx, dy):
    driver.execute_script("""
      const r = document.querySelector('.dshAnnoReader');
      if (!r) return;
      const grip = r.querySelector('.dshAnnoReaderGrip');
      const gr = grip.getBoundingClientRect();
      grip.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true, button:0,
        clientX: gr.left + 5, clientY: gr.top + 5}));
      document.dispatchEvent(new MouseEvent('mousemove', {bubbles:true,
        clientX: gr.left + 5 + arguments[0], clientY: gr.top + 5 + arguments[1]}));
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, button:0}));
    """, dx, dy)
    time.sleep(0.35)


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    sid = None
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        driver.execute_script("window.__warns = []; const w = console.warn; console.warn = function() { window.__warns.push([...arguments].map(String).join(' ')); w.apply(console, arguments); };")
        new_session(driver)
        print("VERSION:", driver.execute_script(
            "return document.documentElement.getAttribute('data-dsh-annotate-version')"))
        type_text(driver, "Explain Rayleigh scattering in three short paragraphs. Do not use tools.")
        turn1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, turn1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("SID:", sid)
        time.sleep(0.8)

        annotate(driver, "这一段说的是弹性散射")
        st = store_state(driver)
        aid = st["items"][0]["id"]

        # --- 1. a transcript preview (opened from a reference tag) must not
        # cover the composer. It is checked after the send below, because the
        # marker tag in the transcript now opens the cluster chooser instead.
        # --- 2. send and inspect the block ------------------------------------
        type_text(driver, "!" + aid + "!")
        time.sleep(0.6)
        type_text(driver, " 请补充尺度条件")
        turn2 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, turn2):
            print("NO SECOND ANSWER")
            return
        time.sleep(1.2)
        block = driver.execute_script("""
          const b = document.querySelector('[data-chat-flow-kind="user"] .dshAnnoUserAnno');
          if (!b) return null;
          const s = getComputedStyle(b);
          const head = b.querySelector('.dshAnnoUserAnnoHead');
          const quote = b.querySelector('.dshAnnoUserQuote');
          const note = b.querySelector('.dshAnnoUserNote');
          const chip = b.querySelector('.dshAnnoUserTag');
          const row = b.closest('[data-chat-flow-kind="user"]');
          const cs = (el) => el ? {font: getComputedStyle(el).fontSize, style: getComputedStyle(el).fontStyle,
                                    weight: getComputedStyle(el).fontWeight, display: getComputedStyle(el).display} : null;
          return {
            display: s.display, italic: s.fontStyle, fontSize: s.fontSize,
            head: head ? head.innerText : null,
            quote: quote ? quote.innerText : null,
            note: note ? note.innerText : null,
            chip: chip ? {text: chip.innerText, rect: chip.getBoundingClientRect().toJSON()} : null,
            headRect: head ? head.getBoundingClientRect().toJSON() : null,
            quoteStyle: cs(quote), noteStyle: cs(note),
            rowText: row ? row.innerText.slice(0, 200) : null,
            outsideBlock: row ? row.innerText.replace(b.innerText, '').trim().slice(0, 80) : null
          };
        """)
        print("BLOCK:", json.dumps(block, ensure_ascii=False, indent=1))
        print("WARNS:", driver.execute_script("return window.__warns.slice(0, 5)"))

        # Right-click the reference tag in the sent bubble -> transcript preview,
        # dragged toward the input; it must stay above the composer.
        driver.execute_script("""
          const chip = document.querySelector('.dshAnnoUserAnno .dshAnnoUserTag');
          if (chip) chip.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.5)
        print("DOC READER:", json.dumps(reader_rect(driver)))
        drag_reader(driver, 0, 600)
        print("AFTER DRAG DOWN:", json.dumps(reader_rect(driver)))
        driver.save_screenshot(str(SHOT_DIR / "v12_reader_above_composer.png"))
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.3)
        driver.execute_script("""
          const row = document.querySelector('[data-chat-flow-kind="user"] .dshAnnoUserAnno');
          if (row) row.scrollIntoView({block: 'center'});
        """)
        time.sleep(0.9)
        driver.save_screenshot(str(SHOT_DIR / "v12_user_block.png"))
        # right-click the block body opens the reader
        driver.execute_script("""
          const q = document.querySelector('.dshAnnoUserQuote');
          if (q) q.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
        """)
        time.sleep(0.5)
        print("BLOCK CONTEXT READER:", reader_rect(driver))
        driver.save_screenshot(str(SHOT_DIR / "v12_block_reader.png"))
        driver.execute_script("""
          const r = document.querySelector('.dshAnnoReader');
          if (r) r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
          const head = document.querySelector('.dshAnnoSbGroupHead');
          if (head && head.getAttribute('aria-expanded') !== 'true') head.click();
        """)
        time.sleep(0.8)
        driver.save_screenshot(str(SHOT_DIR / "v12_sidebar_expanded.png"))
        driver.execute_script("""
          const tag = document.querySelector('.dshAnnoReplyTag');
          if (tag) tag.scrollIntoView({block: 'center'});
        """)
        time.sleep(0.9)
        driver.save_screenshot(str(SHOT_DIR / "v12_reply_tag.png"))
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
