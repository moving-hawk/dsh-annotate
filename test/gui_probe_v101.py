import json, shutil, sys, time
sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, SHOT_DIR
URL="http://127.0.0.1:3080/?token=9r_TliAUadKDMxCh-Ora8pXCUWZkQPyOaNRRchWRq1k"
driver,profile=make_driver()
try:
    driver.get(URL); time.sleep(3.5)
    driver.execute_script("window.__errs=[];window.addEventListener('error',e=>window.__errs.push(String(e.message)));")
    print(json.dumps(driver.execute_script("""
      return {version: document.documentElement.getAttribute('data-dsh-annotate-version'),
              style: !!document.getElementById('dsh-annotate-style'),
              errs: window.__errs,
              session:(document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session')}
    """), ensure_ascii=False, indent=1))
    driver.save_screenshot(str(SHOT_DIR/"probe_v101.png"))
finally:
    driver.quit(); shutil.rmtree(profile.path, ignore_errors=True)
