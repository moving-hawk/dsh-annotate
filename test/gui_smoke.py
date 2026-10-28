#!/usr/bin/env python3
"""End-to-end smoke test in a fresh scratch session.

Send a question -> wait for the answer -> annotate a passage -> send a follow-up
-> verify the annotation block reached the user message and the record is marked
as sent.
"""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402


def click_bar(driver):
    for _ in range(30):
        els = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        if els:
            bar = els[0]
            label = bar.text
            bar.click()
            time.sleep(0.4)
            return label
        time.sleep(0.1)
    return "<no bar>"


def composer(driver):
    return driver.find_element(By.CSS_SELECTOR, "[data-composer-seat] [contenteditable='true']")


def type_prompt(driver, text):
    el = composer(driver)
    el.click()
    el.send_keys(Keys.CONTROL, Keys.END)
    # Lexical's contenteditable drops all but the first character of a batched
    # send_keys on this Firefox build; type character by character instead.
    for ch in text:
        el.send_keys(ch)
        time.sleep(0.02)
    time.sleep(0.3)


def send(driver):
    # Enter submits with the default (queue) mode.
    composer(driver).send_keys(Keys.ENTER)


def max_turn(driver):
    return driver.execute_script(
        "return Math.max(0, ...[...document.querySelectorAll('[data-chat-turn]')].map(e => +e.getAttribute('data-chat-turn')))"
    )


def wait_turn_done(driver, turn, timeout=180):
    deadline = time.time() + timeout
    last = ""
    stable = 0
    while time.time() < deadline:
        state = driver.execute_script(
            """
            const turn = arguments[0];
            const tail = [...document.querySelectorAll('[data-chat-flow-kind="turn-tail"]')]
              .some(r => r.getAttribute('data-chat-turn') === String(turn));
            const text = [...document.querySelectorAll(
                '[data-chat-flow-kind="assistant-step"],[data-chat-flow-kind="assistant"]')]
              .some(r => r.getAttribute('data-chat-turn') === String(turn) &&
                         (r.innerText || '').length > 20);
            const streaming = document.querySelectorAll('[data-streaming]').length > 0;
            // Slice by code point: slicing UTF-16 units can cut a surrogate pair,
            // which WebDriver then rejects as a lone leading surrogate.
            const body = [...(document.body.innerText || '')].slice(-200).join('');
            return {tail, text, streaming, body};
            """,
            turn,
        )
        now = json.dumps({k: state[k] for k in ("tail", "text", "streaming")}, ensure_ascii=False)
        if now != last:
            print("  wait:", now)
            last = now
        if state["text"] and not state["streaming"]:
            stable += 1
            if stable >= 2:
                return True
        else:
            stable = 0
        time.sleep(1.5)
    print("  TIMEOUT body tail:", driver.execute_script("return document.body.innerText.slice(-400)"))
    return False


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)

        # Fresh session.
        driver.execute_script(
            """
            const btn = [...document.querySelectorAll('button')].find(b => (b.innerText||'').trim() === '新会话');
            if (btn) btn.click();
            """
        )
        time.sleep(2.0)
        print("NEW SESSION:", driver.execute_script(
            "return (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session')"
        ))

        type_prompt(driver, "In one short paragraph, explain CSS reflow versus repaint, with one example. Do not use any tools.")
        turn1 = max_turn(driver) + 1
        send(driver)
        print("SENT Q1, waiting turn", turn1)
        if not wait_turn_done(driver, turn1):
            print("Q1 DID NOT SETTLE")
            return
        print("Q1 ANSWER READY")
        time.sleep(1.0)
        driver.save_screenshot(str(SHOT_DIR / "smoke_q1.png"))

        # Annotate a passage of the answer.
        sel = driver.execute_script(SELECT_JS)
        print("SELECT:", sel)
        label = click_bar(driver)
        print("BAR:", label)
        save_note(driver, "请针对这一点再展开说明。")
        st = driver.execute_script(
            """
            const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
            const tag = document.querySelector('sup.dshAnnoTag');
            const editable = document.querySelector("[data-composer-seat] [contenteditable='true']");
            return {sid, tag: tag ? tag.textContent : null,
                    composer: editable ? editable.innerText : null,
                    store: JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null')};
            """
        )
        print("AFTER ANNOTATE:", json.dumps(
            {"sid": st["sid"], "tag": st["tag"], "composerHead": (st["composer"] or "")[:180],
             "items": [(i["id"], i["sentAt"]) for i in st["store"]["items"]]},
            ensure_ascii=False))

        # Follow-up question after the annotation block.
        type_prompt(driver, "Answer with reference to my annotation above, and start by quoting its tag.")
        driver.save_screenshot(str(SHOT_DIR / "smoke_composer.png"))
        turn2 = max_turn(driver) + 1
        send(driver)
        print("SENT Q2, waiting turn", turn2)
        if not wait_turn_done(driver, turn2):
            print("Q2 DID NOT SETTLE")
            return
        time.sleep(1.5)

        result = driver.execute_script(
            """
            const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
            const users = [...document.querySelectorAll('[data-chat-flow-kind="user"]')].map(r => (r.innerText||''));
            const lastUser = users[users.length-1] || '';
            const steps = [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')];
            const lastAssistant = (steps[steps.length-1]||{}).innerText || '';
            const store = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
            return {
              sid,
              lastUser: lastUser.slice(0, 700),
              userHasBlock: lastUser.indexOf('【批注】') >= 0,
              userHasTag: lastUser.indexOf('t2c1') >= 0 || lastUser.indexOf('t1c1') >= 0,
              assistantHead: lastAssistant.slice(0, 400),
              assistantMentionsTag: /t\\d+c\\d+/.test(lastAssistant),
              items: store ? store.items.map(i => ({id: i.id, note: i.note, sentAt: i.sentAt, turn: i.turn})) : null,
              count: (document.querySelector('[data-dsh-anno-count]')||{}).textContent || null,
              markStill: !!document.querySelector('span.dshAnnoMark'),
              tipState: (document.querySelector('[data-dsh-anno-tag]') ? 'tag-present' : 'none')
            };
            """
        )
        print("RESULT:", json.dumps(result, ensure_ascii=False, indent=2))
        driver.save_screenshot(str(SHOT_DIR / "smoke_done.png"))
        print("SHOT:", SHOT_DIR / "smoke_done.png")
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
