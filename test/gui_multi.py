#!/usr/bin/env python3
"""No-LLM checks: typed text is preserved, two annotations coexist, delete works."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402


SELECT_JS = """
    const nth = arguments[0] || 0;
    const rows = [...document.querySelectorAll(
      '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
      '[data-chat-flow-kind="assistant-step"][data-chat-node-key]')];
    const row = rows.filter(r => r.offsetParent !== null && (r.innerText||'').trim().length > 80).pop();
    if (!row) return {ok:false, reason:'no row'};
    const ps = [...row.querySelectorAll('p')].filter(p => (p.innerText||'').trim().length > 25);
    const p = ps[nth];
    if (!p) return {ok:false, reason:'no paragraph ' + nth, count: ps.length};
    let node = null;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while ((node = walker.nextNode())) { if ((node.nodeValue||'').trim().length >= 8) break; }
    if (!node) return {ok:false, reason:'no text node'};
    const start = 0, end = Math.min(10, node.nodeValue.length);
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, end);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const rect = range.getBoundingClientRect();
    document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true, cancelable:true,
      clientX: rect.left + 4, clientY: rect.bottom - 2, button: 0}));
    return {ok:true, quote: node.nodeValue.slice(start, end), key: row.getAttribute('data-chat-node-key'),
            turn: row.getAttribute('data-chat-turn'), paragraph: (p.innerText||'').slice(0,30)};
"""


def composer_text(driver):
    return driver.execute_script(
        "const e=document.querySelector(\"[data-composer-seat] [contenteditable='true']\"); return e?e.innerText:null"
    )


def type_into_composer(driver, text):
    el = driver.find_element(By.CSS_SELECTOR, "[data-composer-seat] [contenteditable='true']")
    el.click()
    el.send_keys(Keys.CONTROL, Keys.END)
    for ch in text:
        el.send_keys(ch)
        time.sleep(0.02)
    time.sleep(0.3)


def bar_label(driver):
    for _ in range(30):
        els = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        if els:
            return els[0].text or driver.execute_script("return arguments[0].innerText", els[0])
        time.sleep(0.1)
    return "<no bar>"


def annotate(driver, note):
    els = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
    if not els:
        return False
    els[0].click()
    time.sleep(0.3)
    ta = driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor textarea")
    ta.send_keys(note)
    driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor .dshAnnoBtn:not(.dshAnnoBtnSecond)").click()
    time.sleep(0.6)
    return True


def summary(driver):
    return driver.execute_script(
        """
        const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
        const tags = [...document.querySelectorAll('sup.dshAnnoTag')].map(e => e.textContent);
        const marks = [...document.querySelectorAll('span.dshAnnoMark')].map(e => e.textContent);
        const panel = document.querySelector('[data-dsh-anno-panel]');
        return {
          tags, marks,
          count: (document.querySelector('[data-dsh-anno-count]') || {}).textContent || null,
          panel: panel && !panel.hidden ? panel.innerText : (panel ? panel.innerText : null),
          store: JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null')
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
        for _ in range(40):
            if driver.execute_script("return document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length"):
                break
            time.sleep(0.3)
        time.sleep(2)

        type_into_composer(driver, "MY QUESTION")
        print("TYPED:", composer_text(driver))

        sel = driver.execute_script(SELECT_JS, 0)
        print("SELECT1:", sel)
        print("BAR1:", bar_label(driver))
        annotate(driver, "note one")
        print("COMPOSER AFTER A1:", (composer_text(driver) or "").replace("\n", " | ")[:400])

        sel2 = driver.execute_script(SELECT_JS, 1)
        print("SELECT2:", sel2)
        print("BAR2:", bar_label(driver))
        annotate(driver, "note two")

        s = summary(driver)
        print("TAGS:", s["tags"], "MARKS:", s["marks"], "COUNT:", s["count"])
        print("ITEMS:", [(i["id"], i["note"]) for i in s["store"]["items"]])
        print("COMPOSER:", (composer_text(driver) or "").replace("\n", " | ")[:700])
        driver.save_screenshot(str(SHOT_DIR / "two_notes.png"))

        # Delete the second pending annotation from the panel.
        driver.execute_script("const p=document.querySelector('[data-dsh-anno-pill]'); if (p) p.click();")
        time.sleep(0.4)
        dele = driver.find_elements(By.CSS_SELECTOR, "[data-dsh-anno-del]")
        print("DELETE BUTTONS:", [d.get_attribute("data-dsh-anno-del") for d in dele])
        if dele:
            dele[0].click()
            time.sleep(0.6)
        s2 = summary(driver)
        print("AFTER DELETE tags:", s2["tags"], "items:", [(i["id"], i["note"]) for i in s2["store"]["items"]])
        print("AFTER DELETE COMPOSER:", (composer_text(driver) or "").replace("\n", " | ")[:500])

        # Overlap re-selection of the remaining annotation -> edit.
        sel3 = driver.execute_script(SELECT_JS, 0)
        print("SELECT3:", sel3)
        print("BAR3:", bar_label(driver))
        if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"):
            driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button").click()
            time.sleep(0.4)
            print("EDITOR TITLE:", driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditorTitle").text.replace("\n", " | "))
            print("EDITOR PREFILL:", driver.find_element(By.CSS_SELECTOR, ".dshAnnoEditor textarea").get_attribute("value"))
            driver.execute_script("document.querySelector('[data-dsh-annotate] .dshAnnoBtnSecond, .dshAnnoEditor .dshAnnoBtnSecond').click()")
        driver.save_screenshot(str(SHOT_DIR / "two_notes_after_delete.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
