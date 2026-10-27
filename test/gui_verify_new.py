#!/usr/bin/env python3
"""Verify the refreshed bundle version and the blank session."""
import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, URL as BASE, SHOT_DIR
URL = "http://127.0.0.1:3080/?token=9r_TliAUadKDMxCh-Ora8pXCUWZkQPyOaNRRchWRq1k"
driver, profile = make_driver()
try:
    driver.get(URL); time.sleep(4)
    info = driver.execute_script("""
      return {version: document.documentElement.getAttribute('data-dsh-annotate-version'),
              style: !!document.getElementById('dsh-annotate-style'),
              session: (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session'),
              rows: document.querySelectorAll('[data-chat-flow-kind]').length,
              body: document.body.innerText.slice(0,120)}
    """)
    print(json.dumps(info, ensure_ascii=False, indent=1))
    driver.save_screenshot(str(SHOT_DIR / "new_session_v10.png"))
finally:
    driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
