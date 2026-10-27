#!/usr/bin/env python3
"""Check the strengthened prompt: a reply addressing an annotation cites its tag."""
import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR
from gui_smoke import wait_turn_done, max_turn
from gui_checks import SELECT_JS, save_note
from gui_v4 import composer, type_text, new_session, annotate, store_state, delete_session
from selenium.webdriver.common.keys import Keys

def main():
    name,value=mint_cookie(); driver,profile=make_driver(); sid=None
    try:
        driver.get(URL); driver.add_cookie({"name":name,"value":value,"path":"/","domain":"127.0.0.1"}); driver.get(URL)
        time.sleep(2.5); new_session(driver)
        type_text(driver,"Explain in two short sentences why leaves are green. Do not use tools.")
        t1=max_turn(driver)+1; composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver,t1): print("NO ANSWER 1"); return
        sid=driver.execute_script("return document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session')")
        time.sleep(0.8); print("SID:",sid)
        print("ANNOTATE:",annotate(driver,"请解释这里的叶绿素吸收"))
        st=store_state(driver); aid=st["items"][0]["id"]; print("ID:",aid)
        type_text(driver,"!"+aid+"! 这条批注指的是什么？请回答。")
        t2=max_turn(driver)+1; composer(driver).send_keys(Keys.ENTER)
        if not wait_turn_done(driver,t2,timeout=150): print("NO ANSWER 2"); return
        time.sleep(1.0)
        out=driver.execute_script("""
          const rows=[...document.querySelectorAll('[data-chat-flow-kind="assistant-step"],[data-chat-flow-kind="assistant"]')];
          const last=rows[rows.length-1]; const text=last?last.innerText:'';
          return {tail:text.slice(-600), cites:text.includes(arguments[0]),
                  replyTags:document.querySelectorAll('.dshAnnoReplyTag').length,
                  version:document.documentElement.getAttribute('data-dsh-annotate-version')};
        """, "!"+aid+"!")
        print("REPLY:",json.dumps(out,ensure_ascii=False,indent=1))
        driver.save_screenshot(str(SHOT_DIR/"prompt_cite.png"))
    finally:
        driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
        if sid:
            try: delete_session(sid)
            except Exception as e: print("DELETE FAILED:",e)

if __name__=="__main__": main()
