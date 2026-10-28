#!/usr/bin/env python3
"""v0.11 acceptance: independent reader positions, no hover flicker, fork inheritance."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_v4 import annotate, composer, open_history, type_text, new_session, store_state, delete_session  # noqa: E402


def reader_pos(driver):
    return driver.execute_script("""
      const r = document.querySelector('.dshAnnoReader');
      if (!r) return null;
      return {left: parseInt(r.style.left) || 0, top: parseInt(r.style.top) || 0};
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


def contextmenu(driver, selector):
    driver.execute_script("""
      const el = document.querySelector(arguments[0]);
      if (el) el.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
    """, selector)
    time.sleep(0.45)


def close_reader(driver):
    driver.execute_script("""
      const r = document.querySelector('.dshAnnoReader');
      if (r) r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
    """)
    time.sleep(0.3)


def hover_check(driver):
    """Rest the pointer on an annotated passage and watch for decoration churn."""
    # A genuine pointer can be parked on the mark with the mouse API, but the
    # conversation keeps restoring its scroll position, so drive the same
    # capture-phase handler with an explicit mouseover at the mark instead.
    rect = driver.execute_script("""
      const el = document.querySelector('span.dshAnnoMark');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {x: r.left + 2, y: r.top + 2, w: r.width, h: r.height};
    """)
    if rect is None:
        return {"tipPresent": False, "tipAdds": -1, "markRemoved": -1,
                "sameMark": False, "tipAfterLeave": False}, False
    print("HOVER MARK RECT:", rect)
    driver.execute_script("""
      window.__annoWatch = {tipAdds: 0, tipRemoves: 0, markRemoved: 0, markAdds: 0};
      const watch = window.__annoWatch;
      window.__annoObserver = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1 && node.classList.contains('dshAnnoTip')) watch.tipAdds += 1;
            if (node.nodeType === 1 && node.classList.contains('dshAnnoMark')) watch.markAdds += 1;
          }
          for (const node of record.removedNodes) {
            if (node.nodeType === 1 && node.classList.contains('dshAnnoTip')) watch.tipRemoves += 1;
            if (node.nodeType === 1 && node.classList.contains('dshAnnoMark')) watch.markRemoved += 1;
          }
        }
      });
      window.__annoObserver.observe(document.body, {childList: true, subtree: true});
    """)
    driver.execute_script("""
      const el = document.querySelector('span.dshAnnoMark');
      el.dispatchEvent(new MouseEvent('mouseover', {bubbles: true, cancelable: true,
        clientX: arguments[0], clientY: arguments[1]}));
    """, rect["x"], rect["y"])
    time.sleep(0.5)
    first = driver.execute_script("return !!document.querySelector('.dshAnnoTip')")
    driver.execute_script("""
      const mark = document.querySelector('span.dshAnnoMark');
      window.__hoveredMark = mark;
    """)
    time.sleep(2.2)
    result = driver.execute_script("""
      const watch = window.__annoWatch;
      const tip = document.querySelector('.dshAnnoTip');
      return {
        tipPresent: !!tip,
        tipText: tip ? (tip.innerText || '').slice(0, 60) : null,
        tipCount: document.querySelectorAll('.dshAnnoTip').length,
        tipAdds: watch.tipAdds,
        tipRemoves: watch.tipRemoves,
        markAdds: watch.markAdds,
        markRemoved: watch.markRemoved,
        sameMark: window.__hoveredMark === document.querySelector('span.dshAnnoMark')
      };
    """)
    driver.execute_script("window.__annoObserver.disconnect();")
    driver.execute_script("""
      const el = document.querySelector('span.dshAnnoMark');
      if (el) el.dispatchEvent(new MouseEvent('mouseout', {bubbles: true, cancelable: true, relatedTarget: null}));
    """)
    time.sleep(0.6)
    result["tipAfterLeave"] = driver.execute_script(
        "return !!document.querySelector('.dshAnnoTip')")
    print("HOVER:", json.dumps(result, ensure_ascii=False))
    return result, first


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    sid = None
    child = None
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        new_session(driver)
        print("VERSION:", driver.execute_script(
            "return document.documentElement.getAttribute('data-dsh-annotate-version')"))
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

        annotate(driver, "这条会跟着 fork 继承")
        st = store_state(driver)
        print("AFTER ANNOTATE:", json.dumps(st["items"], ensure_ascii=False))
        first_id = st["items"][0]["id"]

        # --- 1. hover stability -------------------------------------------------
        hover, tip_present = hover_check(driver)
        driver.save_screenshot(str(SHOT_DIR / "v11_hover.png"))

        # --- 2. independent reader positions ------------------------------------
        # A chip in the composer stands in for the transcript preview: the
        # transcript marker tag now opens the history chooser.
        type_text(driver, "!" + first_id + "!")
        time.sleep(0.7)
        print("OPEN HISTORY:", open_history(driver))
        time.sleep(0.4)
        contextmenu(driver, "[data-dsh-anno-row]")
        start_side = reader_pos(driver)
        drag_reader(driver, 120, 60)
        side_pos = reader_pos(driver)
        close_reader(driver)
        contextmenu(driver, "[data-composer-chip='annotate']")
        doc_start = reader_pos(driver)
        drag_reader(driver, -160, -40)
        doc_pos = reader_pos(driver)
        close_reader(driver)
        contextmenu(driver, "[data-dsh-anno-row]")
        side_again = reader_pos(driver)
        close_reader(driver)
        contextmenu(driver, "[data-composer-chip='annotate']")
        doc_again = reader_pos(driver)
        close_reader(driver)
        print("READER POSITIONS:", json.dumps({
            "sideStart": start_side, "sideAfterDrag": side_pos,
            "docStart": doc_start, "docAfterDrag": doc_pos,
            "sideReopen": side_again, "docReopen": doc_again,
        }, ensure_ascii=False))
        independent = (side_pos != doc_pos and side_again == side_pos and doc_again == doc_pos)

        # --- 3. fork inheritance ------------------------------------------------
        # Send the annotation so it is bound to turn 2, then leave a pending one
        # for turn 3: the fork at the last completed turn must keep 2-1 only.
        type_text(driver, " please keep it short")
        turn2 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver, turn2):
            print("NO SECOND ANSWER")
            return
        time.sleep(1.0)
        annotate(driver, "这条在 fork 之后创建，不应继承")
        st = store_state(driver)
        print("BEFORE FORK:", json.dumps(st["items"], ensure_ascii=False))
        parent_items = st["items"]
        cut = max_turn(driver)
        print("FORK CUT TURN:", cut)

        opened = driver.execute_script("""
          const btn = [...document.querySelectorAll('button[aria-label$="的操作"]')]
            .find(b => /会话/.test(b.getAttribute('aria-label')));
          if (btn) btn.click();
          return !!btn;
        """)
        time.sleep(0.8)
        clicked = driver.execute_script("""
          const item = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button')]
            .find(e => /分叉|分支|fork/i.test(e.innerText || ''));
          if (!item) return null;
          item.click();
          return (item.innerText || '').trim();
        """)
        print("FORK MENU:", opened, clicked)
        child = driver.execute_script("""
          const cuts = JSON.parse(localStorage.getItem('dsh-annotate/v1/fork-cuts') || '{}');
          const source = arguments[0];
          for (const [id, cut] of Object.entries(cuts)) if (cut.parentId === source) return id;
          return null;
        """, sid)
        for _ in range(40):
            if child:
                break
            time.sleep(0.25)
            child = driver.execute_script("""
              const cuts = JSON.parse(localStorage.getItem('dsh-annotate/v1/fork-cuts') || '{}');
              const source = arguments[0];
              for (const [id, cut] of Object.entries(cuts)) if (cut.parentId === source) return id;
              return null;
            """, sid)
        print("FORK CUT RECORD:", driver.execute_script(
            "return localStorage.getItem('dsh-annotate/v1/fork-cuts')"))
        if child:
            driver.execute_script("""
              const row = document.querySelector('[data-row-key="session:' + arguments[0] + '"]');
              if (row) row.click();
            """, child)
            for _ in range(40):
                time.sleep(0.25)
                current = driver.execute_script(
                    "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
                if current == child:
                    break
        print("CHILD:", child)
        time.sleep(2.5)
        if not child:
            print("NO CHILD SESSION")
            return
        child_state = driver.execute_script("""
          const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
          const raw = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
          return {
            sid,
            items: raw ? raw.items.map(i => ({id:i.id, turn:i.turn, sentAt:!!i.sentAt, from:i.inheritedFrom||null})) : null,
            marks: document.querySelectorAll('span.dshAnnoMark').length,
            tags: document.querySelectorAll('sup.dshAnnoTag').length,
            sidebar: (document.querySelector('[data-dsh-anno-sidebar]') || {}).innerText || null
          };
        """)
        print("CHILD STATE:", json.dumps(child_state, ensure_ascii=False))
        ids = [i["id"] for i in (child_state["items"] or [])]
        inherited = [i["id"] for i in (child_state["items"] or []) if i["from"]]
        driver.save_screenshot(str(SHOT_DIR / "v11_fork.png"))

        # Reload the child: inheritance must not duplicate or re-run.
        driver.refresh()
        time.sleep(3.0)
        after_reload = driver.execute_script("""
          const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
          const raw = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
          return {items: raw ? raw.items.map(i => i.id) : null,
                  marks: document.querySelectorAll('span.dshAnnoMark').length};
        """)
        print("CHILD AFTER RELOAD:", json.dumps(after_reload, ensure_ascii=False))

        print("SUMMARY:", json.dumps({
            "hoverStable": bool(hover["tipPresent"] and hover["tipAdds"] <= 1 and
                                hover["markRemoved"] == 0 and hover["sameMark"] and
                                hover["tipAfterLeave"] is False),
            "hover": hover,
            "independentPositions": bool(independent),
            "inheritedIds": inherited,
            "excluded": [i["id"] for i in parent_items if i["id"] not in ids],
            "childMarks": child_state["marks"],
        }, ensure_ascii=False))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)
        for target in (child, sid):
            if target:
                try:
                    delete_session(target)
                except Exception as error:  # noqa: BLE001
                    print("DELETE FAILED:", target, error)


if __name__ == "__main__":
    main()
