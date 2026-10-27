#!/usr/bin/env python3
"""Send a referenced annotation, then revise it from the sidebar into a new tag."""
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


def open_zhihu(driver):
    for attempt in range(3):
        open_session(driver, "知乎UI重构与元素精简")
        for _ in range(30):
            ready = driver.execute_script(
                "const s=document.querySelector('[data-conversation-session]');"
                "return !!s && s.getAttribute('data-conversation-session')==='session-7ae2f0e5-0a51-4140-91f5-89c678a2b1ca' &&"
                "document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length>0"
            )
            if ready:
                return True
            time.sleep(0.4)
    return False


def composer(driver):
    return driver.find_element(By.CSS_SELECTOR, "[data-composer-seat] [contenteditable='true']")


def type_text(driver, text):
    el = composer(driver)
    el.click()
    el.send_keys(Keys.CONTROL, Keys.END)
    for ch in text:
        el.send_keys(ch)
        time.sleep(0.03)
    time.sleep(0.3)


def store_state(driver):
    return driver.execute_script(
        """
        const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
        return JSON.parse(localStorage.getItem('dsh-annotate/v1/' + sid) || 'null');
        """
    )


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        open_zhihu(driver)
        time.sleep(1)

        driver.execute_script(SELECT_JS)
        for _ in range(30):
            if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"):
                break
            time.sleep(0.1)
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button"))
        time.sleep(0.35)
        save_note(driver, "原始注释")
        time.sleep(0.8)

        st = store_state(driver)
        first = st["items"][0]["id"]
        print("FIRST:", first)

        # Reference it and send.
        type_text(driver, "!" + first + "!")
        time.sleep(0.8)
        chips = driver.execute_script("return document.querySelectorAll('[data-composer-chip=\"annotate\"]').length")
        print("CHIPS:", chips)
        type_text(driver, " please explain")
        driver.save_screenshot(str(SHOT_DIR / "v3_chip_before_send.png"))
        composer(driver).send_keys(Keys.ENTER)
        time.sleep(4)

        st = store_state(driver)
        print("AFTER SEND items:", [(i["id"], i["sentAt"], i.get("previousTags")) for i in st["items"]])
        user_text = driver.execute_script(
            "const rows=[...document.querySelectorAll('[data-chat-flow-kind=\"user\"]')];"
            "return rows.length ? rows[rows.length-1].innerText : ''"
        )
        print("USER ROW HAS !id!:", "!" + first + "!" in user_text)
        print("USER ROW HEAD:", user_text[:260].replace("\n", " | "))
        print("SIDEBAR:", driver.execute_script(
            "const sb=document.querySelector('[data-dsh-anno-sidebar]'); return sb?sb.innerText:null"
        ))

        # Expand the history group and revise the sent item.
        driver.execute_script("""
          const heads = [...document.querySelectorAll('.dshAnnoSbGroupHead')].filter(h => h.tagName === 'BUTTON');
          if (heads.length) heads[0].click();
        """)
        time.sleep(0.5)
        eds = driver.find_elements(By.CSS_SELECTOR, "[data-dsh-anno-sb-edit]")
        print("EDIT BUTTONS:", len(eds))
        if eds:
            driver.execute_script("arguments[0].click()", eds[0])
            time.sleep(0.4)
            ta = driver.find_element(By.CSS_SELECTOR, ".dshAnnoSbEdit")
            print("REVISE PREFILL:", ta.get_attribute("value"))
            ta.clear()
            for ch in "修订后的注释":
                ta.send_keys(ch)
                time.sleep(0.02)
            driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-sb-save]"))
            time.sleep(1.0)

        st = store_state(driver)
        print("AFTER REVISE items:", [(i["id"], i["sentAt"], i.get("previousTags"), i["note"]) for i in st["items"]])
        print("TAGS:", driver.execute_script("return [...document.querySelectorAll('sup.dshAnnoTag')].map(e=>e.textContent)"))
        print("SIDEBAR:", driver.execute_script(
            "const sb=document.querySelector('[data-dsh-anno-sidebar]'); return sb?sb.innerText:null")[:600].replace("\n", " | "))
        driver.save_screenshot(str(SHOT_DIR / "v3_revised.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
