import os, tempfile, shutil, json
from pathlib import Path
R=Path(__file__).resolve().parent.parent/'.screenshots/partial-copy-20261116'
for name in ('home','tmp','cache','selenium-cache'):
 (R/name).mkdir(parents=True,exist_ok=True)
os.environ.update(HOME=str(R/'home'),TMPDIR=str(R/'tmp'),XDG_CACHE_HOME=str(R/'cache'),SE_CACHE_PATH=str(R/'selenium-cache'),MOZ_CRASHREPORTER_DISABLE='1')
tempfile.tempdir=str(R/'tmp')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.firefox_profile import FirefoxProfile
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
phase=os.environ.get('PHASE','')
p=FirefoxProfile()
for k,v in {'extensions.enabledScopes':0,'extensions.autoDisableScopes':15,'browser.startup.homepage':'about:blank','datareporting.healthreport.uploadEnabled':False,'toolkit.telemetry.enabled':False,'network.captive-portal-service.enabled':False,'network.connectivity-service.enabled':False}.items(): p.set_preference(k,v)
o=Options();o.binary_location='/usr/lib/firefox/firefox';o.add_argument('--headless');o.profile=p
d=None
try:
 d=webdriver.Firefox(service=Service(executable_path='/usr/sbin/geckodriver',log_output=str(R/'geckodriver.log')),options=o);d.set_window_size(1280,1000)
 print('profile',d.capabilities.get('moz:profile'),flush=True)
 for label,url in [('host','http://127.0.0.1:3080'),('fixture','http://127.0.0.1:38173/fixture/app.html?copycases=1')]:
  d.get(url)
  if label=='fixture':
   try: WebDriverWait(d,15).until(lambda x:x.find_element(By.ID,'status').text.startswith(('READY','FAILED')))
   except Exception as e: print('wait',type(e).__name__,flush=True)
  d.save_screenshot(str(R/(label+'.png')))
  print(json.dumps({'target':label,'url':d.current_url,'title':d.title,'body':d.find_element(By.TAG_NAME,'body').text[:5000],'scripts':d.execute_script('return Array.from(document.scripts,s=>s.src).filter(Boolean)'),'resources':d.execute_script('return performance.getEntriesByType("resource").map(x=>x.name)'),'errors':d.execute_script('return window.fixtureEvidence?.errors || []')},ensure_ascii=False),flush=True)
  if label=='fixture' and os.environ.get('DOMDUMP')=='1':
   print('TAG_DOM',json.dumps(d.execute_script('''const e=Array.from(document.querySelectorAll('.katex-display')).find(x=>x.querySelector('annotation')?.textContent.includes('mathbb'));const h=e.querySelector('.katex-html');const w=document.createTreeWalker(h,NodeFilter.SHOW_TEXT);let n,a=[];while(n=w.nextNode()){const r=n.parentElement.getBoundingClientRect(),s=getComputedStyle(n.parentElement);if(r.width&&r.height&&s.visibility!=='hidden'&&s.display!=='none')a.push({text:n.data,codepoints:Array.from(n.data,c=>c.codePointAt(0).toString(16)),parent:n.parentElement.outerHTML.slice(0,500),rect:{x:r.x,y:r.y,width:r.width,height:r.height}})}return {annotation:e.querySelector('annotation').textContent,html:h.outerHTML,nodes:a}'''),ensure_ascii=False),flush=True)
  if label=='fixture' and os.environ.get('DISCOVER')!='1':
   from selenium.webdriver.common.action_chains import ActionChains
   from selenium.webdriver.common.keys import Keys
   print('Environment preparation is complete; formal testing is beginning.',flush=True)
   def select(x1,y1,x2,y2):
    a=ActionChains(d);a.w3c_actions.pointer_action.move_to_location(x1,y1);a.click_and_hold();a.w3c_actions.pointer_action.move_to_location(x2,y2);a.release().perform()
   def report(name):
    print(json.dumps({'step':name,'selection':d.execute_script('return getSelection().toString()'),'paste':d.find_element(By.ID,'clipboard').get_attribute('value'),'buttons':[(e.text,e.get_attribute('outerHTML')[:300]) for e in d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-action]')]},ensure_ascii=False),flush=True)
    d.save_screenshot(str(R/(phase+name+'.png')))
   if os.environ.get('USERONLY')=='1':
    draft=d.find_element(By.ID,'draft');draft.click();draft.send_keys('Synthetic math $$a^2+b^2=c^2$$');d.find_element(By.ID,'send').click()
    print('synthetic user DOM',json.dumps([x.get_attribute('outerHTML') for x in d.find_elements(By.CSS_SELECTOR,'[data-chat-flow-kind="user"]')],ensure_ascii=False),flush=True)
    report('synthetic-user')
   for name,coords in ([] if os.environ.get('USERONLY')=='1' else [('power-two',(578,300,597,291)),('numerator-part',(674,342,700,342)),('aligned-second-left',(590,434,638,434)),('aligned-first-left',(577,403,637,403)),('display-whole',(577,300,680,300)),('tag-styled',(578,474,593,474)),('tag-x2',(615,474,634,465)),('cases-left',(590,517,608,508)),('whole-attempt',(577,300,680,288))]):
    select(*coords);report(name+'-selected')
    ActionChains(d).key_down(Keys.CONTROL).send_keys('c').key_up(Keys.CONTROL).perform()
    box=d.find_element(By.ID,'clipboard');box.click();box.send_keys(Keys.CONTROL,'a');box.send_keys(Keys.CONTROL,'v');report(name+'-keyboard')
    box.send_keys(Keys.CONTROL,'a');box.send_keys('SENTINEL');box.send_keys(Keys.CONTROL,'a');box.send_keys(Keys.CONTROL,'c')
    select(*coords);report(name+'-toolbar-before')
    buttons=d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-action="copy"]')
    if buttons:
     buttons[0].click();report(name+'-toolbar-click');box=d.find_element(By.ID,'clipboard');box.click();box.send_keys(Keys.CONTROL,'a');box.send_keys(Keys.CONTROL,'v');report(name+'-toolbar-paste')
    else: print('toolbar missing',name,flush=True)
finally:
 if d:d.quit()
 target=Path(p.path).resolve()
 if target == R.resolve() or not target.is_relative_to(R.resolve()):
  raise RuntimeError(f'Refuse profile cleanup outside evidence directory: {target}')
 shutil.rmtree(target,ignore_errors=True)
