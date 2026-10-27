#!/usr/bin/env python3
"""Checks: tooltip, tag jump, overlap edit, reload persistence."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402

SELECT_JS = """
    const rows = [...document.querySelectorAll(
      '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
      '[data-chat-flow-kind="assistant-step"][data-chat-node-key]')];
    const row = rows.filter(r => r.offsetParent !== null && (r.innerText||'').trim().length > 20).pop();
    if (!row) return {ok:false, reason:'no row', rows: rows.length};
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let node = null;
    while ((node = walker.nextNode())) {
      if ((node.nodeValue||'').trim().length >= 8 && !node.parentElement.closest('sup.dshAnnoTag')) break;
    }
    if (!node) return {ok:false, reason:'no text node', text: (row.innerText||'').slice(0,120)};
    const start = 0, end = Math.min(12, node.nodeValue.length);
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, end);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const rect = range.getBoundingClientRect();
    document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true,
      clientX: rect.left + 4, clientY: rect.bottom - 2, button: 0}));
    return {ok:true, quote: node.nodeValue.slice(start, end), key: row.getAttribute('data-chat-node-key'),
            turn: row.getAttribute('data-chat-turn'), text: (row.innerText||'').slice(0,60)};
"""


def select_text(driver):
    return driver.execute_script(SELECT_JS)


def click_bar(driver):
    els = []
    for _ in range(30):
        els = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        if els:
            break
        time.sleep(0.1)
    if not els:
        return "<no bar>"
    bar = els[0]
    text = bar.text or driver.execute_script("return arguments[0].innerText", bar)
    bar.click()
    time.sleep(0.5)
    return text


def save_note(driver, note):
    textarea = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor textarea")
    textarea.send_keys(note)
    driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor .dshAnnoBtn:not(.dshAnnoBtnSecond)").click()
    time.sleep(0.6)


def state(driver):
    return driver.execute_script(
        """
        const sid = (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null})
          .getAttribute('data-conversation-session');
        const mark = document.querySelector('span.dshAnnoMark');
        const tag = document.querySelector('sup.dshAnnoTag');
        const tip = document.querySelector('.dshAnnoTip');
        const seat = document.querySelector('[data-composer-seat]');
        const editable = seat ? seat.querySelector('[contenteditable="true"], textarea') : null;
        return {
          sid,
          mark: mark ? mark.textContent : null,
          tag: tag ? tag.textContent : null,
          flash: !!document.querySelector('.dshAnnoFlash'),
          tip: tip ? {text: tip.innerText, rect: tip.getBoundingClientRect().toJSON(),
                      html: tip.innerHTML.slice(0, 400)} : null,
          count: (document.querySelector('[data-dsh-anno-count]')||{}).textContent || null,
          composer: editable ? (editable.innerText || editable.value || '') : null,
          store: sid ? localStorage.getItem('dsh-annotate/v1/' + sid) : null
        };
        """
    )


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
            if driver.execute_script("return document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length"):
                break
            time.sleep(0.3)
        time.sleep(1.5)

        sel = select_text(driver)
        print("SELECT:", sel)
        print("BAR:", click_bar(driver))
        save_note(driver, "第一版注释")

        s1 = state(driver)
        print("STATE1:", json.dumps({k: s1[k] for k in ("mark", "tag", "count")}, ensure_ascii=False))

        # Tooltip through a real synthetic mouseover.
        tip = driver.execute_script(
            """
            const tag = document.querySelector('sup.dshAnnoTag');
            tag.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
            const tip = document.querySelector('.dshAnnoTip');
            return tip ? {text: tip.innerText, rect: tip.getBoundingClientRect().toJSON(),
                          html: tip.innerHTML.slice(0, 300)} : null;
            """
        )
        print("TOOLTIP:", json.dumps(tip, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "tooltip.png"))

        # Click the tag -> flash class on the marked span.
        flash = driver.execute_script(
            """
            const tag = document.querySelector('sup.dshAnnoTag');
            tag.click();
            return !!document.querySelector('.dshAnnoFlash');
            """
        )
        print("FLASH:", flash)

        # Re-select the same passage -> the bar must offer editing the existing tag.
        sel2 = select_text(driver)
        print("SELECT2:", sel2)
        bar_text = click_bar(driver)
        print("BAR2:", bar_text)
        print("EDITOR PRESENT:", len(driver.find_elements(By.CSS_SELECTOR, ".dshAnnoEditor")))
        if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoEditor textarea"):
            ta = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor textarea")
            print("EDITOR PREFILL:", ta.get_attribute("value"))
            title = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditorTitle").text
            print("EDITOR TITLE:", title.replace("\n", " | "))
            ta.clear()
            ta.send_keys("第二版注释")
            driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor .dshAnnoBtn:not(.dshAnnoBtnSecond)").click()
            time.sleep(0.6)

        s2 = state(driver)
        record = json.loads(s2["store"])
        print("ITEMS:", [(i["id"], i["note"]) for i in record["items"]])
        print("COMPOSER:", (s2["composer"] or "")[:220].replace("\n", " | "))

        # Reload: decorations and dock must come back from localStorage.
        driver.refresh()
        time.sleep(4)
        for _ in range(20):
            if driver.execute_script("return document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length"):
                break
            time.sleep(0.3)
        time.sleep(1.5)
        s3 = state(driver)
        print("AFTER RELOAD:", json.dumps({k: s3[k] for k in ("sid", "mark", "tag", "count")}, ensure_ascii=False))
        print("COMPOSER AFTER RELOAD:", (s3["composer"] or "")[:120].replace("\n", " | "))
        driver.save_screenshot(str(SHOT_DIR / "after_reload.png"))
        print("SHOTS:", SHOT_DIR)
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
