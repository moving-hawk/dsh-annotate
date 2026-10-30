#!/usr/bin/env python3
"""Trusted Ctrl+C plus native Ctrl+V; no clipboard mock or JS selection mutation."""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
import json
observations=[]
with firefox('copy') as driver:
    wait=WebDriverWait(driver,15)
    def observe(name):
        value=driver.execute_script('return {fixture:window.fixtureEvidence,state:window.fixtureState?.(),selection:window.getSelection()?.toString(),pasted:document.getElementById("clipboard").value,body:document.body.innerText,codeDom:document.querySelector("#source-1 .md-code-block")?.outerHTML};')
        value['name']=name;value['screenshot']=str(ROOT/'evidence'/('copy-'+name+'.png'))
        driver.save_screenshot(value['screenshot']);observations.append(value)
        (ROOT/'evidence'/'copy.json').write_text(json.dumps(observations,ensure_ascii=False,indent=2))
        return value
    def point(element,index):
        return driver.execute_script('''const el=arguments[0],index=arguments[1];const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.katex-mathml,.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});let offset=index,n;while(n=walker.nextNode()){if(offset<=n.length){const r=document.createRange();if(offset===n.length&&offset>0){r.setStart(n,offset-1);r.setEnd(n,offset);const b=r.getBoundingClientRect();return{x:b.right,y:b.y+b.height/2};}r.setStart(n,offset);r.setEnd(n,Math.min(n.length,offset+1));const b=r.getBoundingClientRect();return{x:b.x,y:b.y+b.height/2};}offset-=n.length;}throw new Error('Point offset missing');''',element,index)
    def length(element):
        return driver.execute_script('''const w=document.createTreeWalker(arguments[0],NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.katex-mathml,.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});let n,total=0;while(n=w.nextNode())total+=n.length;return total;''',element)
    def select(start_element,start,end_element,end):
        a,b=point(start_element,start),point(end_element,end)
        actions=ActionChains(driver);actions.w3c_actions.pointer_action.move_to_location(round(a['x']),round(a['y']));actions.click_and_hold();actions.w3c_actions.pointer_action.move_to_location(round(b['x']),round(b['y']));actions.release().perform()
    def copy_paste(name):
        selected=observe(name+'-selected');assert selected['selection'],selected
        ActionChains(driver).key_down(Keys.CONTROL).send_keys('c').key_up(Keys.CONTROL).perform();observe(name+'-ctrl-c')
        box=driver.find_element(By.ID,'clipboard');box.click();observe(name+'-focus')
        box.send_keys(Keys.CONTROL,'a');observe(name+'-select-pastebox')
        box.send_keys(Keys.CONTROL,'v');result=observe(name+'-native-paste')
        assert result['fixture']['copyEvents'][-1]['trusted'],result
        return result['pasted']
    try:
        driver.get('http://127.0.0.1:38173/fixture/app.html')
        wait.until(lambda d:d.find_element(By.ID,'status').text.startswith(('READY','FAILED')))
        ready=observe('00-ready');assert 'READY' in ready['body'],ready
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 .katex'))==2)
        print('Environment preparation is complete; formal testing is beginning.',flush=True)
        inline=driver.find_element(By.CSS_SELECTOR,'#source-1 p .katex-html')
        select(inline,0,inline,1)
        assert copy_paste('01-inline-partial')=='$x^2+y^2=z^2$'
        mixed=driver.find_elements(By.CSS_SELECTOR,'#source-1 p')[1]
        select(mixed,0,mixed,length(mixed))
        assert copy_paste('02-prose-math')=='文前 $x^2+y^2=z^2$ 文后。'
        display=driver.find_element(By.CSS_SELECTOR,'#source-1 .katex-display .katex-html')
        select(display,0,display,1)
        assert copy_paste('03-display-partial')=='$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$'
        code=driver.find_element(By.CSS_SELECTOR,'#source-1 pre code')
        code_text=code.get_attribute('textContent')
        start=code_text.index('  const');end=start+len('  const b = 2;')
        select(code,start,code,end)
        actual_selected=driver.execute_script('return getSelection().toString()')
        assert copy_paste('04-code-partial')=='```javascript\n'+actual_selected+('' if actual_selected.endswith('\n') else '\n')+'```'
        select(code,0,code,len(code_text))
        assert copy_paste('05-code-whole')=='```javascript\n'+code_text+'\n```'
        # Cross-block prose + formula + code selection uses the real mouse range.
        select(mixed,0,code,len(code_text))
        combined=copy_paste('06-mixed-code')
        assert '文前 $x^2+y^2=z^2$ 文后。' in combined and '  const b = 2;' in combined and '```javascript\n' in combined,combined
        # Reference a partial formula, then exercise copy from the actual reader source.
        inline=driver.find_element(By.CSS_SELECTOR,'#source-1 p .katex-html')
        select(inline,0,inline,1);observe('07-reader-reference-selected')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="question"]').click();observe('07-reader-reference-created')
        chip=driver.find_element(By.CSS_SELECTOR,'[data-composer-chip="annotate"]')
        ActionChains(driver).context_click(chip).perform()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader .katex'))==2)
        observe('07-reader-open')
        preview_math=driver.find_element(By.CSS_SELECTOR,'.dshAnnoReader p .katex-html')
        select(preview_math,0,preview_math,1)
        assert copy_paste('07-reader-inline')=='$x^2+y^2=z^2$'
        preview_code=driver.find_element(By.CSS_SELECTOR,'.dshAnnoReader pre code')
        preview_text=preview_code.get_attribute('textContent')
        select(preview_code,0,preview_code,len(preview_text))
        assert copy_paste('08-reader-code')=='```javascript\n'+preview_text+'\n```'
        # Toolbar copy must independently prove the Clipboard API user-gesture path.
        ActionChains(driver).send_keys(Keys.ESCAPE).perform();observe('09-toolbar-close-reader')
        display=driver.find_element(By.CSS_SELECTOR,'#source-1 .katex-display .katex-html')
        select(display,0,display,1);observe('09-toolbar-formula-selected')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="copy"]').click();observe('09-toolbar-copy-clicked')
        pastebox=driver.find_element(By.ID,'clipboard');pastebox.click();observe('09-toolbar-paste-focus')
        pastebox.send_keys(Keys.CONTROL,'a');observe('09-toolbar-paste-select')
        pastebox.send_keys(Keys.CONTROL,'v');toolbar=observe('09-toolbar-native-paste')
        assert toolbar['pasted']=='$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$',toolbar
        assert not driver.execute_script('return window.fixtureEvidence.errors')
        print(json.dumps({'result':'PASS','copyCases':9,'method':'8 trusted Ctrl+C and 1 real toolbar Clipboard API click, each followed by native Ctrl+V','states':len(observations)},ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise

def window_errors(driver):
    return driver.execute_script('return window.fixtureEvidence.errors')
