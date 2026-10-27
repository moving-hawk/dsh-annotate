#!/usr/bin/env python3
"""Inject a fake reply line and verify !N-M! is decorated into a clickable tag."""
import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR
from gui_open_session import open_session
from gui_checks import SELECT_JS, save_note
from selenium.webdriver.common.by import By
name, value = mint_cookie()
driver, profile = make_driver()
try:
    driver.get(URL); driver.add_cookie({"name":name,"value":value,"path":"/","domain":"127.0.0.1"}); driver.get(URL)
    time.sleep(2.5)
    for attempt in range(3):
        open_session(driver, "知乎UI重构与元素精简")
        for _ in range(30):
            ready = driver.execute_script("const s=document.querySelector('[data-conversation-session]');return !!s && s.getAttribute('data-conversation-session')==='session-7ae2f0e5-0a51-4140-91f5-89c678a2b1ca' && document.querySelectorAll('[data-chat-flow-kind=\"assistant-step\"]').length>0")
            if ready: break
            time.sleep(0.4)
        if ready: break
    time.sleep(1)
    driver.execute_script(SELECT_JS)
    for _ in range(30):
        if driver.find_elements(By.CSS_SELECTOR, ".dshAnnoBar button"): break
        time.sleep(0.1)
    driver.execute_script("arguments[0].click()", driver.find_element(By.CSS_SELECTOR, ".dshAnnoBar button"))
    time.sleep(0.35); save_note(driver, "回复标签测试"); time.sleep(0.8)
    ann = driver.execute_script(
        "const s=JSON.parse(localStorage.getItem('dsh-annotate/v1/'+document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')));return s.items[0].id")
    print("ANN:", ann)
    driver.execute_script("""
      const id = arguments[0];
      const rows = [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')];
      const p = rows[0].querySelector('p');
      p.appendChild(document.createTextNode(' 参考 !' + id + '! 这里的解释。'));
    """, ann)
    time.sleep(1.0)
    out = driver.execute_script("""
      const t = document.querySelector('span.dshAnnoReplyTag');
      return { exists: !!t, text: t ? t.textContent : null, tag: t ? t.getAttribute('data-dsh-anno-tag') : null };
    """)
    print("REPLY TAG:", out)
    driver.execute_script("""
      const t = document.querySelector('span.dshAnnoReplyTag');
      if (t) t.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, button:0}));
    """)
    time.sleep(0.6)
    print("FLASH:", driver.execute_script("return !!document.querySelector('.dshAnnoFlash')"))
    driver.save_screenshot(str(SHOT_DIR / "v3_replytag.png"))
finally:
    driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
