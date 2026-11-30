#!/usr/bin/env python3
"""Isolated Firefox observation of a locally provisioned DSH test host.

Pass the path of the host's owner-only one-use URL file via DSH_TEST_URL_FILE.
Never print the URL or capture browser chrome. No production profile is used.
"""
import os, tempfile, shutil, json, subprocess
from pathlib import Path
R=Path(__file__).resolve().parent.parent/'.screenshots/real-host-20261117'
B=R/'browser'; E=R/'evidence'
for name in ('home','tmp','cache','selenium-cache'):
 (B/name).mkdir(parents=True,exist_ok=True)
E.mkdir(parents=True,exist_ok=True)
os.environ.update(HOME=str(B/'home'),TMPDIR=str(B/'tmp'),XDG_CACHE_HOME=str(B/'cache'),SE_CACHE_PATH=str(B/'selenium-cache'),MOZ_CRASHREPORTER_DISABLE='1')
tempfile.tempdir=str(B/'tmp')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.firefox_profile import FirefoxProfile
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.common.by import By
p=FirefoxProfile()
for k,v in {'extensions.enabledScopes':0,'extensions.autoDisableScopes':15,'browser.startup.homepage':'about:blank','datareporting.healthreport.uploadEnabled':False,'toolkit.telemetry.enabled':False,'network.captive-portal-service.enabled':False,'network.connectivity-service.enabled':False}.items(): p.set_preference(k,v)
o=Options();o.binary_location='/usr/lib/firefox/firefox';o.add_argument('--headless');o.profile=p
d=None
try:
 d=webdriver.Firefox(service=Service(executable_path='/usr/sbin/geckodriver',log_output=subprocess.DEVNULL),options=o)
 d.set_window_size(1280,1000)
 urlfile=Path(os.environ['DSH_TEST_URL_FILE']).resolve()
 if not urlfile.is_relative_to(Path('/home/zjh/Code/agent').resolve()): raise RuntimeError('URL file outside workspace')
 url=urlfile.read_text().strip()
 if not url.startswith('http://127.0.0.1:38380/'): raise RuntimeError('Unexpected test host')
 d.get(url)
 # Navigate to a credential-free URL after authentication. This uses the
 # ordinary browser navigation API, never JS or stored-user-profile access.
 d.get('http://127.0.0.1:38380/')
 d.save_screenshot(str(E/'initial.png'))
 print(json.dumps({'title':d.title,'body':d.find_element(By.TAG_NAME,'body').text[:6000],'resources':d.execute_script('return performance.getEntriesByType("resource").map(r=>new URL(r.name).pathname)'),'inputs':d.execute_script('return Array.from(document.querySelectorAll("textarea,input,[contenteditable=true],button"),e=>({tag:e.tagName,role:e.getAttribute("role"),label:e.getAttribute("aria-label"),placeholder:e.getAttribute("placeholder"),text:e.innerText?.slice(0,80)}))')},ensure_ascii=False),flush=True)
 if os.environ.get('STAGE')=='rightclick':
  from selenium.webdriver.support.ui import WebDriverWait
  from selenium.webdriver.common.action_chains import ActionChains
  from selenium.webdriver.common.keys import Keys
  import time
  WebDriverWait(d,15).until(lambda q:any(e.is_displayed() for e in q.find_elements(By.XPATH,"//*[normalize-space()='合成数学会话']")))
  next(e for e in d.find_elements(By.XPATH,"//*[normalize-space()='合成数学会话']") if e.is_displayed()).click()
  WebDriverWait(d,15).until(lambda q:len(q.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display'))>=4)
  print('HOST_STATE',json.dumps({'path':d.execute_script('return location.pathname'),'version':d.execute_script('return document.documentElement.dataset.dshAnnotateVersion || null')},ensure_ascii=False),flush=True)
  formulae=d.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display')
  for name,needle,char in [('tag-R','\\tag{1}','R'),('tag-x','\\tag{1}','x'),('aligned','aligned','a')]:
   f=next(e for e in formulae if needle in e.find_element(By.CSS_SELECTOR,'annotation').get_attribute('textContent'))
   dest=next(e for e in d.find_elements(By.CSS_SELECTOR,'textarea,[contenteditable=true]') if e.is_displayed());dest.click();dest.send_keys(Keys.CONTROL,'a');dest.send_keys('SENTINEL');dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'c')
   ActionChains(d).scroll_to_element(f).perform();time.sleep(.3)
   pos=d.execute_script('''const h=arguments[0].querySelector('.katex-html'),ch=arguments[1],aligned=arguments[2];let find=c=>Array.from(h.querySelectorAll('span')).find(e=>!e.children.length&&e.textContent===c&&!e.closest('.katex-tag')).getBoundingClientRect();let a=find(ch),b=aligned?find('b'):a;return{x1:a.x,y:a.y+a.height/2,x2:aligned?b.right+8:a.right}''',f,char,name=='aligned')
   a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(round(pos['x1']),round(pos['y']));a.click_and_hold();a.w3c_actions.pointer_action.move_to_location(round(pos['x2']),round(pos['y']));a.release().perform();time.sleep(.2)
   before=d.execute_script('return getSelection().toString()');d.save_screenshot(str(E/(name+'-new-selected.png')))
   a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(round((pos['x1']+pos['x2'])/2),round(pos['y']));a.context_click().perform();time.sleep(.3)
   after=d.execute_script('return getSelection().toString()');d.save_screenshot(str(E/(name+'-new-menu.png')))
   buttons=d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-action="copy"]');print('CONTEXT',json.dumps({'name':name,'selection':before,'after':after,'coords':pos,'buttons':[x.get_attribute('outerHTML') for x in buttons]},ensure_ascii=False),flush=True)
   if not buttons: continue
   buttons[0].click();dest=next(e for e in d.find_elements(By.CSS_SELECTOR,'textarea,[contenteditable=true]') if e.is_displayed());dest.click();dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'v');paste=dest.get_attribute('value') if dest.tag_name=='textarea' else dest.text
   d.save_screenshot(str(E/(name+'-new-paste.png')));print('CONTEXT_PASTE',json.dumps({'name':name,'paste':paste},ensure_ascii=False),flush=True)
 if os.environ.get('STAGE')=='existing':
  from selenium.webdriver.support.ui import WebDriverWait
  from selenium.webdriver.common.action_chains import ActionChains
  from selenium.webdriver.common.keys import Keys
  import time
  WebDriverWait(d,15).until(lambda q:any(e.is_displayed() for e in q.find_elements(By.XPATH,"//*[normalize-space()='合成数学会话']")))
  next(e for e in d.find_elements(By.XPATH,"//*[normalize-space()='合成数学会话']") if e.is_displayed()).click()
  WebDriverWait(d,15).until(lambda q:len(q.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display'))>=4)
  print('HOST_STATE',json.dumps({'path':d.execute_script('return location.pathname'),'version':d.execute_script('return document.documentElement.dataset.dshAnnotateVersion || null'),'dom':d.execute_script('return Array.from(document.querySelectorAll("[data-chat-flow-kind=assistant-step]")).map(e=>({kind:e.getAttribute("data-chat-flow-kind"),key:e.getAttribute("data-chat-node-key")}))'),'resources':d.execute_script('return performance.getEntriesByType("resource").map(r=>new URL(r.name).pathname).filter(x=>x.includes("plugin"))')},ensure_ascii=False),flush=True)
  formula=next(e for e in d.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display') if 'aligned' in e.find_element(By.CSS_SELECTOR,'annotation').get_attribute('textContent'))
  ActionChains(d).scroll_to_element(formula).perform();time.sleep(.3)
  coords=d.execute_script('''const h=arguments[0].querySelector('.katex-html');let a=Array.from(h.querySelectorAll('span')).find(e=>!e.children.length&&e.textContent==='a').getBoundingClientRect();let b=Array.from(h.querySelectorAll('span')).find(e=>!e.children.length&&e.textContent==='b').getBoundingClientRect();return {x1:a.x,y:a.y+a.height/2,x2:b.right+8}''',formula)
  a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(round(coords['x1']),round(coords['y']));a.click_and_hold();a.w3c_actions.pointer_action.move_to_location(round(coords['x2']),round(coords['y']));a.release().perform()
  time.sleep(.3);selection=d.execute_script('return getSelection().toString()');d.save_screenshot(str(E/'aligned-selected.png'))
  print('TOOLBAR',json.dumps({'selection':selection,'coordinates':coords,'quote':d.execute_script('return Array.from(document.querySelectorAll("button")).filter(e=>e.innerText.includes("Quote text")).map(e=>e.outerHTML)'),'pluginActions':d.execute_script('return Array.from(document.querySelectorAll("[data-dsh-anno-action]"),e=>e.outerHTML)')},ensure_ascii=False),flush=True)
  ActionChains(d).key_down(Keys.CONTROL).send_keys('c').key_up(Keys.CONTROL).perform()
  dest=next(e for e in d.find_elements(By.CSS_SELECTOR,'textarea,[contenteditable=true]') if e.is_displayed());dest.click();dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'v')
  print('ALIGNED_PASTE',json.dumps(dest.get_attribute('value') if dest.tag_name=='textarea' else dest.text,ensure_ascii=False),flush=True)
  d.save_screenshot(str(E/'aligned-keyboard.png'))
  dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.BACKSPACE)
  a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(1000,700);a.click();a.context_click().perform();time.sleep(.3)
  print('NO_SELECTION',json.dumps({'selection':d.execute_script('return getSelection().toString()'),'pluginActions':len(d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-action]'))},ensure_ascii=False),flush=True)
  d.save_screenshot(str(E/'no-selection-context.png'))
 if os.environ.get('STAGE')=='workspace':
  from selenium.webdriver.support.ui import WebDriverWait
  from selenium.webdriver.support import expected_conditions as EC
  import time
  time.sleep(2)
  notices=d.find_elements(By.XPATH,"//button[normalize-space()='Continue']")
  if notices: notices[0].click()
  d.save_screenshot(str(E/'after-continue.png'))
  print('AFTER_CONTINUE',d.find_element(By.TAG_NAME,'body').text,flush=True)
  from selenium.webdriver.common.action_chains import ActionChains
  from selenium.webdriver.common.keys import Keys
  if not any('Audit local' in (b.get_attribute('aria-label') or '') for b in d.find_elements(By.TAG_NAME,'button')):
   ActionChains(d).move_by_offset(500,428).click().perform()
   WebDriverWait(d,10).until(EC.element_to_be_clickable((By.CSS_SELECTOR,'button[aria-label="Edit path"]'))).click()
   pathbox=d.find_element(By.CSS_SELECTOR,'input[aria-label="Edit path"]')
   pathbox.send_keys(Keys.CONTROL,'a');pathbox.send_keys('/home/zjh/Code/agent/dsh-annotate/.screenshots/real-host-20261117/runtime/workspace');pathbox.send_keys(Keys.ENTER)
   WebDriverWait(d,10).until(EC.element_to_be_clickable((By.XPATH,"//button[normalize-space()='Open']"))).click()
  time.sleep(1)
  d.save_screenshot(str(E/'workspace.png'))
  print('WORKSPACE',json.dumps({'body':d.find_element(By.TAG_NAME,'body').text,'inputs':d.execute_script('return Array.from(document.querySelectorAll("input,textarea,[contenteditable=true],button"),e=>({tag:e.tagName,label:e.getAttribute("aria-label"),placeholder:e.getAttribute("placeholder"),outer:e.outerHTML.slice(0,350),text:e.innerText}))')},ensure_ascii=False),flush=True)
  if os.environ.get('SEND')=='1':
   WebDriverWait(d,10).until(lambda q:any('Audit local' in (b.get_attribute('aria-label') or '') for b in q.find_elements(By.TAG_NAME,'button')))
   print('AUDIT_LOCAL_SELECTED',flush=True)
   a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(500,475);a.click().send_keys('请返回本地数学复制测试样例').perform()
   d.save_screenshot(str(E/'prompt.png'))
   d.find_element(By.CSS_SELECTOR,'button[aria-label="Send message"]').click()
   WebDriverWait(d,30).until(lambda q:len(q.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display'))>=4)
   time.sleep(1)
   print('REPLY',json.dumps({'body':d.find_element(By.TAG_NAME,'body').text,'math':d.execute_script('return Array.from(document.querySelectorAll("[data-chat-flow-kind=assistant-step] .katex-display"),e=>({annotation:e.querySelector("annotation")?.textContent,rect:e.getBoundingClientRect().toJSON()}))'),'editables':d.execute_script('return Array.from(document.querySelectorAll("textarea,[contenteditable=true]"),e=>e.outerHTML.slice(0,500))')},ensure_ascii=False),flush=True)
   d.save_screenshot(str(E/'reply.png'))
   print('REPLY_SESSION_OPEN',flush=True)
   formula=next(e for e in d.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="assistant-step"] .katex-display') if '\\tag{1}' in e.find_element(By.CSS_SELECTOR,'annotation').get_attribute('textContent'))
   for glyph in ('R','x'):
    ActionChains(d).scroll_to_element(formula).perform(); time.sleep(.3)
    box=d.execute_script('''const root=arguments[0].querySelector('.katex-html'),char=arguments[1];const nodes=Array.from(root.querySelectorAll('span')).filter(e=>e.children.length===0&&e.textContent===char&&!e.closest('.katex-tag'));let r=nodes[0].getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}''',formula,glyph)
    def drag():
     a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(round(box['x']),round(box['y']+box['height']/2));a.click_and_hold();a.w3c_actions.pointer_action.move_to_location(round(box['x']+box['width']),round(box['y']+box['height']/2));a.release().perform()
    drag();sel=d.execute_script('return getSelection().toString()');d.save_screenshot(str(E/(glyph+'-selected.png')))
    ActionChains(d).key_down(Keys.CONTROL).send_keys('c').key_up(Keys.CONTROL).perform()
    edits=[e for e in d.find_elements(By.CSS_SELECTOR,'textarea,[contenteditable=true]') if e.is_displayed()]
    print('EDITABLES',[(e.tag_name,e.get_attribute('outerHTML')[:300]) for e in edits],flush=True)
    if not edits: raise RuntimeError('Visible paste target unavailable')
    dest=edits[-1];dest.click();dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'v');paste=dest.get_attribute('value') if dest.tag_name=='textarea' else dest.text
    d.save_screenshot(str(E/(glyph+'-keyboard.png')))
    dest.send_keys(Keys.CONTROL,'a');dest.send_keys('SENTINEL');dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'c')
    ActionChains(d).scroll_to_element(formula).perform();time.sleep(.3);drag();sel2=d.execute_script('return getSelection().toString()')
    buttons=d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-action="copy"]'); toolbar=None
    if buttons:
     buttons[0].click();dest.click();dest.send_keys(Keys.CONTROL,'a');dest.send_keys(Keys.CONTROL,'v');toolbar=dest.get_attribute('value') if dest.tag_name=='textarea' else dest.text
     d.save_screenshot(str(E/(glyph+'-toolbar.png')))
    print('CASE',json.dumps({'glyph':glyph,'rect':box,'selection':sel,'keyboard':paste,'selection_toolbar':sel2,'toolbar':toolbar},ensure_ascii=False),flush=True)
finally:
 if d:d.quit()
 target=Path(p.path).resolve()
 if target==B.resolve() or not target.is_relative_to(B.resolve()): raise RuntimeError('Unsafe profile cleanup')
 shutil.rmtree(target,ignore_errors=True)
 if B.resolve().parent != R.resolve(): raise RuntimeError('Unsafe browser directory cleanup')
 shutil.rmtree(B,ignore_errors=True)
