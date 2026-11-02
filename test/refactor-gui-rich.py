#!/usr/bin/env python3
"""Real mouse selection -> one-click rich question -> redecoration, synthetic host."""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
import json
observations=[]
with firefox('rich') as driver:
    wait=WebDriverWait(driver,15)
    def observe(name):
        value=driver.execute_script('''return {state:window.fixtureState(),fixture:window.fixtureEvidence,katex:document.querySelectorAll('#source-1 .katex').length,mathml:document.querySelectorAll('#source-1 math').length,markers:[...document.querySelectorAll('#source-1 [data-dsh-anno-marker]')].map(e=>({id:e.dataset.dshAnnoTag,rect:e.getBoundingClientRect().toJSON()})),nestedMarkers:document.querySelectorAll('#source-1 .katex [data-dsh-anno-marker]').length,display:document.querySelector('#source-1 .katex-display')?.getBoundingClientRect().toJSON(),displayOverflow:document.querySelector('#source-1 .katex-display')&&{x:getComputedStyle(document.querySelector('#source-1 .katex-display')).overflowX,y:getComputedStyle(document.querySelector('#source-1 .katex-display')).overflowY},body:document.body.innerText};''')
        value['name']=name;value['screenshot']=str(ROOT/'evidence'/('rich-'+name+'.png'))
        driver.save_screenshot(value['screenshot']);observations.append(value)
        (ROOT/'evidence'/'rich.json').write_text(json.dumps(observations,ensure_ascii=False,indent=2))
        return value
    def select(element,start,end):
        points=driver.execute_script('''const el=arguments[0],a=arguments[1],b=arguments[2],w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.katex-mathml,.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});let n,nodes=[];while(n=w.nextNode())nodes.push(n);function point(index){let i=index;for(let j=0;j<nodes.length;j++){const node=nodes[j];if(i<node.length||j===nodes.length-1){const r=document.createRange();if(i===node.length&&i>0){r.setStart(node,i-1);r.setEnd(node,i);const q=r.getBoundingClientRect();return{x:q.right,y:q.y+q.height/2};}r.setStart(node,i);r.setEnd(node,Math.min(i+1,node.length));const q=r.getBoundingClientRect();return{x:q.x,y:q.y+q.height/2};}i-=node.length;}}return{a:point(a),b:point(b)};''',element,start,end)
        actions=ActionChains(driver);actions.w3c_actions.pointer_action.move_to_location(round(points['a']['x']),round(points['a']['y']));actions.click_and_hold();actions.w3c_actions.pointer_action.move_to_location(round(points['b']['x']),round(points['b']['y']));actions.release().perform()
    try:
        driver.get('http://127.0.0.1:38173/fixture/app.html')
        wait.until(lambda d:d.find_element(By.ID,'status').text.startswith('READY'))
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 .katex'))==2)
        observe('00-ready');print('Environment preparation is complete; formal testing is beginning.',flush=True)
        display=driver.find_element(By.CSS_SELECTOR,'#source-1 .katex-display .katex-html')
        select(display,0,1);observe('01-display-partial')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="question"]').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker]'))==1)
        display_anno=observe('02-display-question')
        anchor=display_anno['state']['store']['items'][0]['anchor']
        assert anchor['quote']=='$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$' and anchor['kind']=='math',display_anno
        mark=display_anno['markers'][0]['rect'];box=display_anno['display']
        assert mark['top']>=box['top'] and mark['bottom']<=box['bottom'] and mark['right']<=box['right']+1,display_anno
        code=driver.find_element(By.CSS_SELECTOR,'#source-1 pre code');text=code.get_attribute('textContent')
        start=text.index('  const');end=start+len('  const b = 2;')
        select(code,start,end);selected=observe('05-code-partial')
        actual=driver.execute_script('return getSelection().toString()')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="question"]').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker]'))==2)
        rich=observe('06-code-question')
        quote=rich['state']['store']['items'][1]['anchor']['quote']
        # v0.17.2: a code selection is a verbatim plain-text quote, no fence.
        assert quote==actual.strip(),rich
        assert '```' not in quote and 'javascript' not in quote,quote
        assert rich['state']['store']['items'][1]['anchor']['kind']=='code',rich
        assert rich['katex']==2 and rich['mathml']==2 and rich['nestedMarkers']==0,rich
        before=rich['state']['store']['items']
        driver.find_element(By.ID,'remount-source').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker]'))==2)
        rebuilt=observe('07-remounted')
        assert rebuilt['katex']==2 and rebuilt['mathml']==2 and rebuilt['nestedMarkers']==0,rebuilt
        assert rebuilt['state']['store']['items']==before and len(set(m['id'] for m in rebuilt['markers']))==2,rebuilt
        # v0.16: creating a question never touches the composer; there is no
        # automatic chip and no insertion/contract rejection beyond the two
        # deliberate fixture guard probes.
        assert rebuilt['state']['draft']=='' and rebuilt['state']['occurrences']==[],rebuilt
        assert rebuilt['fixture']['insertions']==[],rebuilt
        assert len(rebuilt['fixture']['contractRejected'])==2 and not rebuilt['fixture']['errors'],rebuilt
        print(json.dumps({'result':'PASS','richQuestions':2,'redecorated':True,'states':len(observations)}))
    except Exception:
        observe('FAILED');raise
