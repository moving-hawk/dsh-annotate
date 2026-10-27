#!/usr/bin/env python3
import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR
from gui_smoke import wait_turn_done, max_turn
from gui_checks import SELECT_JS, save_note
from gui_v4 import composer, type_text, new_session, annotate, delete_session
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
name,value=mint_cookie(); driver,profile=make_driver(); sid=None
try:
    driver.get(URL); driver.add_cookie({"name":name,"value":value,"path":"/","domain":"127.0.0.1"}); driver.get(URL)
    time.sleep(2.5); new_session(driver)
    type_text(driver,"Explain Rayleigh scattering in two sentences. No tools.")
    t=max_turn(driver)+1; composer(driver).send_keys(Keys.ENTER)
    if not wait_turn_done(driver,t): print("NO ANSWER"); raise SystemExit
    sid=driver.execute_script("return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
    time.sleep(0.8); print("ANNOTATE:",annotate(driver,"测试"))
    driver.execute_script("window.__errs=[]; window.addEventListener('error', e=>window.__errs.push(String(e.message)));")
    print("BEFORE:", driver.execute_script("return {v:document.documentElement.getAttribute('data-dsh-annotate-version'), rows:document.querySelectorAll('[data-dsh-anno-row]').length, reader:!!document.querySelector('.dshAnnoReader')}"))
    driver.execute_script("""
      const it=document.querySelector('[data-dsh-anno-row]');
      if (it) it.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
    """)
    time.sleep(0.8)
    print("AFTER:", driver.execute_script("return {reader:!!document.querySelector('.dshAnnoReader'), errs:window.__errs, item: document.querySelector('[data-dsh-anno-row]') ? document.querySelector('[data-dsh-anno-row]').outerHTML.slice(0,200) : null}"))
    driver.save_screenshot(str(SHOT_DIR/"debug_reader.png"))
finally:
    driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
    if sid:
        try: delete_session(sid)
        except Exception as e: print("DELETE FAILED:",e)
