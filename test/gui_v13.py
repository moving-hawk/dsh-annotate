#!/usr/bin/env python3
"""v0.13: marker vs reference tags, cluster chooser + delete, draggable editor, no auto sidebar."""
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


def click(driver, selector):
    driver.execute_script("""
      const el = document.querySelector(arguments[0]);
      if (el) el.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, button: 0}));
    """, selector)
    time.sleep(0.45)


def contextmenu(driver, selector):
    driver.execute_script("""
      const el = document.querySelector(arguments[0]);
      if (el) el.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2}));
    """, selector)
    time.sleep(0.45)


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
        type_text(driver, "Explain Rayleigh scattering in three short paragraphs. Do not use tools.")
        t1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, t1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("SID:", sid)
        time.sleep(0.8)

        annotate(driver, "第一条注释")
        no_sidebar = driver.execute_script("""
          return {pane: document.querySelectorAll('[data-dsh-anno-sidebar]').length,
                  pill: !!document.querySelector('[data-dsh-anno-pill]'),
                  tabOpen: !!document.querySelector('[data-dsh-anno-history]')};
        """)
        print("SIDEBAR AFTER ADD:", json.dumps(no_sidebar))

        # editor: click the mark, then drag by the title
        click(driver, "span.dshAnnoMark")
        time.sleep(0.35)
        opened = driver.execute_script("""
          const e = document.querySelector('.dshAnnoEditor');
          return e ? {left: parseInt(e.style.left), top: parseInt(e.style.top),
                      title: e.querySelector('.dshAnnoEditorTitle').innerText.slice(0, 30)} : null;
        """)
        print("EDITOR:", opened)
        driver.execute_script("""
          const e = document.querySelector('.dshAnnoEditor');
          if (!e) return;
          const title = e.querySelector('.dshAnnoEditorTitle');
          const r = title.getBoundingClientRect();
          title.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, cancelable:true, button:0,
            clientX: r.left + 10, clientY: r.top + 6}));
          document.dispatchEvent(new MouseEvent('mousemove', {bubbles:true, clientX: r.left + 130, clientY: r.top + 86}));
          document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, button:0}));
        """)
        time.sleep(0.3)
        dragged = driver.execute_script("""
          const e = document.querySelector('.dshAnnoEditor');
          return e ? {left: parseInt(e.style.left), top: parseInt(e.style.top)} : null;
        """)
        print("EDITOR DRAGGED:", dragged, "MOVED:", opened and dragged and
              (opened["left"] != dragged["left"] or opened["top"] != dragged["top"]))
        driver.save_screenshot(str(SHOT_DIR / "v13_editor_dragged.png"))
        # close the editor
        driver.execute_script("""
          document.dispatchEvent(new MouseEvent('keydown', {bubbles:true, key:'Escape'}));
        """)
        time.sleep(0.3)

        # marker: left click does nothing, right click lists the cluster
        before_scroll = driver.execute_script(
            "const s = document.querySelector('[data-conversation-scroll]'); return s ? s.scrollTop : 0")
        click(driver, "sup.dshAnnoTag")
        marker_after = driver.execute_script("""
          const s = document.querySelector('[data-conversation-scroll]');
          return {scroll: s ? s.scrollTop : 0, flash: document.querySelectorAll('.dshAnnoFlash').length,
                  reader: !!document.querySelector('.dshAnnoReader')};
        """)
        print("MARKER CLICK:", json.dumps(marker_after), "BEFORE SCROLL:", before_scroll)
        contextmenu(driver, "sup.dshAnnoTag")
        chooser = driver.execute_script("""
          const c = document.querySelector('.dshAnnoChooser');
          if (!c) return null;
          return {head: c.querySelector('.dshAnnoChooserHead').innerText,
                  rows: [...c.querySelectorAll('.dshAnnoChooserRow')].map(r => ({
                    id: r.getAttribute('data-dsh-anno-choice'),
                    visible: r.classList.contains('is-visible'),
                    note: r.querySelector('.dshAnnoChooserNote').innerText,
                    canDelete: !!r.querySelector('.dshAnnoChooserDel')})),
                  rect: c.getBoundingClientRect().toJSON()};
        """)
        print("CHOOSER:", json.dumps(chooser, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v13_chooser.png"))

        # delete the current-turn annotation from the chooser
        driver.execute_script("""
          const del = document.querySelector('.dshAnnoChooserDel');
          if (del) del.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, button:0}));
        """)
        time.sleep(0.6)
        after_delete = driver.execute_script("""
          return {items: JSON.parse(localStorage.getItem('dsh-annotate/v1/' + arguments[0]) || 'null'),
                  marks: document.querySelectorAll('span.dshAnnoMark').length,
                  chooser: !!document.querySelector('.dshAnnoChooser')};
        """, sid)
        print("AFTER DELETE:", json.dumps(after_delete))

        # send a referenced annotation, then check click semantics in the bubble
        annotate(driver, "第二条注释")
        st = store_state(driver)
        aid = st["items"][0]["id"]
        type_text(driver, "!" + aid + "!")
        time.sleep(0.6)
        type_text(driver, " 请补充条件")
        t2 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, t2):
            print("NO SECOND ANSWER")
            return
        time.sleep(1.2)
        block = driver.execute_script("""
          const b = document.querySelector('.dshAnnoUserAnno');
          return b ? {tagAttr: b.getAttribute('data-dsh-anno-tag'),
                      chipTagAttr: b.querySelector('.dshAnnoUserTag').getAttribute('data-dsh-anno-tag')} : null;
        """)
        print("BLOCK ATTRS:", json.dumps(block))
        click(driver, ".dshAnnoUserQuote")
        quote_click = driver.execute_script("""
          return {flash: document.querySelectorAll('.dshAnnoFlash').length,
                  reader: !!document.querySelector('.dshAnnoReader')};
        """)
        time.sleep(1.2)
        click(driver, ".dshAnnoUserAnno .dshAnnoUserTag")
        chip_click = driver.execute_script("""
          return {flash: document.querySelectorAll('.dshAnnoFlash').length,
                  reader: !!document.querySelector('.dshAnnoReader')};
        """)
        print("QUOTE CLICK:", json.dumps(quote_click), "CHIP CLICK:", json.dumps(chip_click))
        driver.save_screenshot(str(SHOT_DIR / "v13_sent_block.png"))

        print("SUMMARY:", json.dumps({
            "noAutoSidebar": no_sidebar["pane"] == 0,
            "editorDraggable": bool(opened and dragged and (opened["left"] != dragged["left"] or opened["top"] != dragged["top"])),
            "markerNoJump": marker_after["flash"] == 0 and marker_after["reader"] is False,
            "chooserRows": chooser["rows"] if chooser else None,
            "deleted": after_delete["marks"] == 0,
            "quoteClickNoJump": quote_click["flash"] == 0,
            "chipClickJumps": chip_click["flash"] > 0,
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
