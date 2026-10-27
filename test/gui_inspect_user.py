#!/usr/bin/env python3
"""Read-only inspection of the user's live page via the launch URL."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, SHOT_DIR  # noqa: E402

URL = "http://127.0.0.1:3080/?token=9r_TliAUadKDMxCh-Ora8pXCUWZkQPyOaNRRchWRq1k"


def main():
    driver, profile = make_driver()
    try:
        driver.get(URL)
        time.sleep(4)
        info = driver.execute_script("""
          const sb = document.querySelector('[data-dsh-anno-sidebar]');
          return {
            url: location.href,
            version: document.documentElement.getAttribute('data-dsh-annotate-version'),
            style: !!document.getElementById('dsh-annotate-style'),
            session: (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session'),
            sidebar: sb ? sb.innerText.slice(0, 300) : null,
            userTags: document.querySelectorAll('[data-dsh-anno-user-tag]').length,
            userQuotes: document.querySelectorAll('.dshAnnoUserQuote').length,
            rows: document.querySelectorAll('[data-chat-flow-kind="user"]').length,
            body: document.body.innerText.slice(0, 300)
          };
        """)
        print("INFO:", json.dumps(info, ensure_ascii=False, indent=1))
        driver.save_screenshot(str(SHOT_DIR / "user_page_1.png"))

        # Try to open the user's current conversation read-only.
        clicked = driver.execute_script("""
          const all = [...document.querySelectorAll('[data-row-key^="session:"]')];
          const row = all.find(r => (r.innerText||'').includes('我想写个dsh的插件'));
          if (!row) return {ok:false, rows: all.map(r=>(r.innerText||'').slice(0,40))};
          row.click();
          return {ok:true, key:row.getAttribute('data-row-key')};
        """)
        print("CLICK:", json.dumps(clicked, ensure_ascii=False))
        time.sleep(4)
        info2 = driver.execute_script("""
          const users = [...document.querySelectorAll('[data-chat-flow-kind="user"]')];
          const last = users.slice(-3).map(r => r.innerText.slice(0, 300));
          const sb = document.querySelector('[data-dsh-anno-sidebar]');
          return {
            version: document.documentElement.getAttribute('data-dsh-annotate-version'),
            session: (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session'),
            userRows: users.length,
            lastUsers: last,
            userTags: document.querySelectorAll('[data-dsh-anno-user-tag]').length,
            userQuotes: document.querySelectorAll('.dshAnnoUserQuote').length,
            marks: document.querySelectorAll('span.dshAnnoMark').length,
            sidebar: sb ? sb.innerText.slice(0, 500) : null
          };
        """)
        print("INFO2:", json.dumps(info2, ensure_ascii=False, indent=1))
        driver.save_screenshot(str(SHOT_DIR / "user_page_2.png"))

        # Right-click the first sidebar item if present and measure the reader.
        has_item = driver.execute_script("return !!document.querySelector('[data-dsh-anno-row]')")
        print("HAS SIDEBAR ITEM:", has_item)
        if has_item:
            driver.execute_script("""
              const it = document.querySelector('[data-dsh-anno-row]');
              it.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
            """)
            time.sleep(0.5)
            reader = driver.execute_script("""
              const r = document.querySelector('.dshAnnoReader');
              return r ? {text: r.innerText.slice(0,120), rect: r.getBoundingClientRect().toJSON(),
                          scrollable: r.scrollHeight > r.clientHeight} : null;
            """)
            print("READER:", json.dumps(reader, ensure_ascii=False))
            driver.save_screenshot(str(SHOT_DIR / "user_page_reader.png"))
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
