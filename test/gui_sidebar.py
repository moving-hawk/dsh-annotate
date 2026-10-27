#!/usr/bin/env python3
"""Right-sidebar history prototype: open, jump, inline edit, delete."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402
from gui_open_session import open_session  # noqa: E402
from gui_checks import SELECT_JS, save_note  # noqa: E402


def state(driver):
    return driver.execute_script(
        """
        const sid = document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session');
        const bar = document.querySelector('[data-dsh-anno-sidebar]');
        const editable = document.querySelector("[data-composer-seat] [contenteditable='true']");
        return {
          sid,
          sidebar: bar ? bar.innerText : null,
          rowCount: document.querySelectorAll('[data-dsh-anno-sidebar] [data-dsh-anno-row]').length,
          tagCount: document.querySelectorAll('[data-dsh-anno-sidebar] [data-dsh-anno-sb-tag]').length,
          flash: !!document.querySelector('.dshAnnoFlash'),
          composer: editable ? editable.innerText : null,
          mark: (document.querySelector('span.dshAnnoMark') || {}).textContent || null,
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
        for _ in range(20):
            if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"):
                break
            time.sleep(0.1)
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button"))
        time.sleep(0.4)
        save_note(driver, "侧栏里的第一条注释")
        time.sleep(0.5)

        # Open the right-sidebar tab from the composer pill.
        driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-pill]").click()
        time.sleep(1.2)
        print("SIDEBAR PRESENT:", len(driver.find_elements(By.CSS_SELECTOR, "[data-dsh-anno-sidebar]")))
        print("TAB TITLES:", [e.text for e in driver.find_elements(By.CSS_SELECTOR, "[role='tab'], [data-tab-id]")][:8])
        s = state(driver)
        print("SIDEBAR TEXT:", (s["sidebar"] or "").replace("\n", " | ")[:500])
        print("ROWS:", s["rowCount"], "TAGS:", s["tagCount"], "COUNT:", s["store"]["items"][0]["id"])
        driver.save_screenshot(str(SHOT_DIR / "sidebar.png"))

        # Jump from the sidebar tag.
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-sb-tag]"))
        time.sleep(0.4)
        print("FLASH AFTER TAG CLICK:", state(driver)["flash"])

        # Inline edit.
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-sb-edit]"))
        time.sleep(0.3)
        ta = driver.find_element(By.CSS_SELECTOR, ".dshAnnoSbEdit")
        print("EDIT PREFILL:", ta.get_attribute("value"))
        ta.clear()
        for ch in "改过之后的注释":
            ta.send_keys(ch)
            time.sleep(0.02)
        driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-sb-save]").click()
        time.sleep(0.6)
        s2 = state(driver)
        print("AFTER EDIT ITEMS:", [(i["id"], i["note"]) for i in s2["store"]["items"]])
        print("COMPOSER HAS NEW NOTE:", "改过之后的注释" in (s2["composer"] or ""))
        driver.save_screenshot(str(SHOT_DIR / "sidebar_edited.png"))

        # Delete the pending annotation from the sidebar.
        driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, "[data-dsh-anno-sb-del]"))
        time.sleep(0.6)
        s3 = state(driver)
        print("AFTER DELETE rows:", s3["rowCount"], "items:", s3["store"]["items"] if s3["store"] else None)
        print("MARK:", s3["mark"], "COMPOSER:", (s3["composer"] or "").replace("\n", " | ")[:120])
        driver.save_screenshot(str(SHOT_DIR / "sidebar_after_delete.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
