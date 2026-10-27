#!/usr/bin/env python3
"""Create (not delete) one fresh session for the user to test in."""
import json
import shutil
import sys
import time

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, URL as BASE, SHOT_DIR  # noqa: E402

URL = "http://127.0.0.1:3080/?token=9r_TliAUadKDMxCh-Ora8pXCUWZkQPyOaNRRchWRq1k"


def main():
    driver, profile = make_driver()
    try:
        driver.get(URL)
        time.sleep(3.5)
        before = driver.execute_script(
            "return (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session')")
        driver.execute_script("""
          const btn = [...document.querySelectorAll('button')].find(b => (b.innerText||'').trim() === '新会话');
          if (btn) btn.click();
        """)
        time.sleep(2.5)
        after = driver.execute_script(
            "return (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session')")
        info = driver.execute_script("""
          return {
            version: document.documentElement.getAttribute('data-dsh-annotate-version'),
            session: (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session'),
            body: document.body.innerText.slice(0, 200),
            title: document.title
          };
        """)
        print("BEFORE:", before)
        print("AFTER:", json.dumps(info, ensure_ascii=False, indent=1))
        driver.save_screenshot(str(SHOT_DIR / "new_session.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
