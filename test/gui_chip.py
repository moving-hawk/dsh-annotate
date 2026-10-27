#!/usr/bin/env python3
"""Test !N-M! reference chips: insertion, serialization on send, sent receipt."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402


def composer_el(driver):
    return driver.find_element(By.CSS_SELECTOR, "[data-composer-seat] [contenteditable='true']")


def type_text(driver, text):
    el = composer_el(driver)
    el.click()
    el.send_keys(Keys.CONTROL, Keys.END)
    for ch in text:
        el.send_keys(ch)
        time.sleep(0.03)
    time.sleep(0.4)


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2)
        for attempt in range(3):
            open_session(driver, "知乎UI重构与元素精简")
            for _ in range(30):
                ready = driver.execute_script(
                    "const s=document.querySelector('[data-conversation-session]');"
                    "return !!s && s.getAttribute('data-conversation-session')==='session-7ae2f0e5-0a51-4140-91f5-89c678a2b1ca' &&"
                    "document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length > 0"
                )
                if ready:
                    break
                time.sleep(0.4)
            if ready:
                break
        time.sleep(1.5)

        print("SELECT:", driver.execute_script(SELECT_JS))
        for _ in range(30):
            if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"):
                break
            time.sleep(0.1)
        driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button").click()
        time.sleep(0.3)
        save_note(driver, "请展开这一段")
        time.sleep(0.8)

        st = driver.execute_script(
            """
            const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
            const store = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
            const editable = document.querySelector("[data-composer-seat] [contenteditable='true']");
            return { id: store ? store.items[0].id : null,
                     composer: editable ? editable.innerText : null,
                     sidebarOpen: !!document.querySelector('[data-dsh-anno-sidebar]') };
            """
        )
        print("AFTER ANNOTATE:", json.dumps(st, ensure_ascii=False))
        ann_id = st["id"]
        if not ann_id:
            return
        print("COMPOSER EMPTY (no auto block):", "【批注】" not in (st["composer"] or ""))

        type_text(driver, "!" + ann_id + "!")
        time.sleep(1.0)
        chip = driver.execute_script(
            """
            const chips = [...document.querySelectorAll('[data-composer-chip="annotate"]')];
            const editable = document.querySelector("[data-composer-seat] [contenteditable='true']");
            return { count: chips.length, text: chips.map(c => c.textContent),
                     draft: editable ? editable.innerText : null };
            """
        )
        print("CHIP:", json.dumps(chip, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "chip.png"))

        type_text(driver, " please explain")
        turn = max_turn(driver) + 1
        composer_el(driver).send_keys(Keys.ENTER)
        print("SENT, waiting turn", turn)
        if not wait_turn_done(driver, turn):
            print("NO TURN")
            return

        out = driver.execute_script(
            """
            const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
            const users = [...document.querySelectorAll('[data-chat-flow-kind="user"]')];
            const lastUser = users.length ? users[users.length-1].innerText : '';
            const store = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
            return { lastUser: lastUser.slice(0, 800),
                     userHasTag: lastUser.indexOf('[' + arguments[0] + ']') >= 0,
                     userHasQuote: lastUser.indexOf('已剔除所有过程截图') >= 0,
                     userHasNote: lastUser.indexOf('请展开这一段') >= 0,
                     items: store ? store.items.map(i => ({id:i.id, sentAt:i.sentAt, note:i.note})) : null };
            """,
            ann_id,
        )
        print("SENT RESULT:", json.dumps(out, ensure_ascii=False, indent=1))
        driver.save_screenshot(str(SHOT_DIR / "chip_sent.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
