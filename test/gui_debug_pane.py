#!/usr/bin/env python3
"""Debug the sidebar preview pane disappearance."""
import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR
from gui_smoke import wait_turn_done, max_turn
from gui_checks import SELECT_JS, save_note
from gui_v4 import composer, type_text, new_session, annotate, delete_session
from selenium.webdriver.common.keys import Keys
name, value = mint_cookie()
driver, profile = make_driver()
sid = None
try:
    driver.get(URL); driver.add_cookie({"name":name,"value":value,"path":"/","domain":"127.0.0.1"}); driver.get(URL)
    time.sleep(2.5); new_session(driver)
    type_text(driver, "Explain Rayleigh scattering in two short paragraphs. Do not use tools.")
    t = max_turn(driver)+1
    composer(driver).send_keys(Keys.ENTER)
    if not wait_turn_done(driver, t): print("NO ANSWER"); raise SystemExit
    sid = driver.execute_script("return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
    time.sleep(0.8)
    annotate(driver, "短注释"); annotate(driver, "长注释"*20)
    driver.execute_script("window.__errors=[]; window.addEventListener('error', e => window.__errors.push(String(e.message||e.error)));")
    print("BEFORE:", driver.execute_script("return {sb:!!document.querySelector('[data-dsh-anno-sidebar]'), rows:document.querySelectorAll('[data-dsh-anno-row]').length}"))
    driver.execute_script("""
      const item=document.querySelector('[data-dsh-anno-row]');
      item.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,cancelable:true,relatedTarget:null}));
    """)
    time.sleep(0.8)
    print("AFTER:", driver.execute_script("""
      return {sb:!!document.querySelector('[data-dsh-anno-sidebar]'), pane:!!document.querySelector('[data-dsh-anno-sb-pane]'),
              errors: window.__errors,
              body: document.body.innerText.slice(-400)}
    """))
    driver.save_screenshot(str(SHOT_DIR / "debug_pane.png"))
finally:
    driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
    if sid:
        try: delete_session(sid)
        except Exception as e: print("DELETE FAILED:", e)
