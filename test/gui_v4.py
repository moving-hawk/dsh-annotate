#!/usr/bin/env python3
"""v0.4 acceptance in a throwaway session (never touches existing sessions)."""
import base64
import hashlib
import hmac
import json
import pathlib
import re
import shutil
import sys
import time
import urllib.request

from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_smoke import wait_turn_done, max_turn  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402


def composer(driver):
    return driver.find_element(By.CSS_SELECTOR, "[data-composer-seat] [contenteditable='true']")


def type_text(driver, text):
    el = composer(driver)
    el.click()
    el.send_keys(Keys.CONTROL, Keys.END)
    for ch in text:
        el.send_keys(ch)
        time.sleep(0.025)
    time.sleep(0.35)


def new_session(driver):
    driver.execute_script("""
      const btn = [...document.querySelectorAll('button')].find(b => (b.innerText||'').trim() === '新会话');
      if (btn) btn.click();
    """)
    time.sleep(2.0)


def open_history(driver):
    # The sidebar no longer opens by itself when an annotation is added: open the
    # right dock, then its 批注 tab, like the user would.
    driver.execute_script("""
      const pane = document.querySelector('[data-dsh-anno-sidebar]');
      if (pane) return;
      const toggle = [...document.querySelectorAll('button[aria-label]')]
        .find(b => /打开右侧边栏/.test(b.getAttribute('aria-label') || ''));
      if (toggle) toggle.click();
    """)
    time.sleep(0.8)
    driver.execute_script("""
      const candidates = [...document.querySelectorAll('[role="tab"], button')];
      const tab = candidates.find(t => (t.innerText || '').trim().startsWith('批注'));
      if (tab) tab.click();
    """)
    for _ in range(40):
        if driver.execute_script("return !!document.querySelector('[data-dsh-anno-sidebar]')"):
            return True
        time.sleep(0.2)
    return False


def annotate(driver, note):
    driver.execute_script(SELECT_JS)
    for _ in range(40):
        bars = driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button")
        if bars:
            break
        time.sleep(0.1)
    if not bars:
        return False
    driver.execute_script("arguments[0].click()", bars[0])
    time.sleep(0.35)
    save_note(driver, note)
    time.sleep(0.9)
    return True


def store_state(driver):
    return driver.execute_script(
        """
        const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
        const items = JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
        const sb = document.querySelector('[data-dsh-anno-sidebar]');
        return {
          sid,
          items: items ? items.items.map(i => ({id:i.id, turn:i.turn, c:i.c, sentAt:i.sentAt, previousTags:i.previousTags})) : null,
          sidebar: sb ? sb.innerText : null,
          pill: !!document.querySelector('[data-dsh-anno-pill]'),
          userTags: document.querySelectorAll('[data-dsh-anno-user-tag]').length,
          userQuotes: document.querySelectorAll('.dshAnnoUserQuote').length,
          chips: document.querySelectorAll('[data-composer-chip="annotate"]').length
        };
        """
    )


def delete_session(sid):
    profile = pathlib.Path.home() / ".dsh"
    yaml_text = (profile / ".credentials.yaml").read_text()
    match = re.search(
        r"client-connection/browser-session:[\s\S]*?payload:[\s\S]*?secret:\s*([A-Za-z0-9_\-=+/]+)",
        yaml_text,
    )
    secret = base64.urlsafe_b64decode(match.group(1) + "=" * (-len(match.group(1)) % 4))
    authority = "127.0.0.1:3080"
    now = int(time.time() * 1000)
    payload = {"version": 1, "authority": authority, "issuedAt": now, "expiresAt": now + 86400000}
    def b64u(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode()
    body = b64u(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(secret, body.encode(), hashlib.sha256).digest()
    name = "dsh-auth-" + b64u(hashlib.sha256(authority.encode()).digest())
    cookie = f"{name}=v1.{body}.{b64u(sig)}"
    request = urllib.request.Request(
        "http://127.0.0.1:3080/api-session-manager/delete-batch",
        data=json.dumps({"sessionIds": [sid], "confirm": True}).encode(),
        headers={"content-type": "application/json", "cookie": cookie},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        print("DELETE:", response.status, response.read().decode()[:300])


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

        type_text(driver, "In two short sentences, explain why the sky looks blue. Do not use tools.")
        turn1 = max_turn(driver) + 1
        composer(driver).send_keys(Keys.ENTER)
        print("SENT Q1, waiting turn", turn1)
        if not wait_turn_done(driver, turn1):
            print("NO ANSWER")
            return
        sid = driver.execute_script(
            "return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        print("TEST SESSION:", sid)
        time.sleep(1.0)
        driver.save_screenshot(str(SHOT_DIR / "v4_answer.png"))

        print("ANNOTATE1:", annotate(driver, "第一条批注"))
        print("ANNOTATE2:", annotate(driver, "第二条批注"))
        st = store_state(driver)
        print("STORE:", json.dumps(st["items"], ensure_ascii=False))
        print("PILL PRESENT:", st["pill"], "SIDEBAR:", (st["sidebar"] or "").replace("\n", " | ")[:420])
        ids = [i["id"] for i in st["items"]]
        if len(ids) < 2:
            print("NOT ENOUGH ANNOTATIONS")
            return
        first = ids[0]
        second = ids[1]

        # Reference the first annotation -> chip + hover preview.
        type_text(driver, "!" + first + "!")
        time.sleep(1.0)
        st = store_state(driver)
        print("CHIPS:", st["chips"])
        driver.execute_script("""
          const chip = document.querySelector('[data-composer-chip="annotate"]');
          if (chip) chip.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, cancelable:true}));
        """)
        time.sleep(0.5)
        preview = driver.execute_script("""
          const p = document.querySelector('.dshAnnoChipPreview');
          if (!p) return null;
          const body = p.querySelector('.dshAnnoChipPreviewBody');
          const before = p.scrollTop;
          p.scrollTop = 60;
          return {text: (body ? body.innerText : '').slice(0, 160), scrollable: p.scrollHeight > p.clientHeight,
                  before, after: p.scrollTop, rect: p.getBoundingClientRect().toJSON()};
        """)
        print("CHIP PREVIEW:", json.dumps(preview, ensure_ascii=False))
        driver.save_screenshot(str(SHOT_DIR / "v4_chip_preview.png"))

        # Send the referenced annotation; the other one must move to the new turn.
        type_text(driver, " please explain")
        composer(driver).send_keys(Keys.ENTER)
        time.sleep(4.0)
        st = store_state(driver)
        print("AFTER SEND items:", json.dumps(st["items"], ensure_ascii=False))
        print("USER TAGS:", st["userTags"], "USER QUOTES:", st["userQuotes"])
        print("SIDEBAR:", (st["sidebar"] or "").replace("\n", " | ")[:420])
        driver.save_screenshot(str(SHOT_DIR / "v4_sent.png"))

        pending = [i for i in st["items"] if not i["sentAt"]]
        print("PENDING AFTER SEND:", [i["id"] for i in pending])

        # !all! expansion for whatever is still pending.
        if pending:
            type_text(driver, "!all!")
            time.sleep(1.0)
            st2 = store_state(driver)
            print("AFTER !all! CHIPS:", st2["chips"])
            driver.save_screenshot(str(SHOT_DIR / "v4_all.png"))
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
