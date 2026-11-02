#!/usr/bin/env python3
"""Standalone reader integration: original official renderer, synthetic snapshot."""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from selenium.common.exceptions import TimeoutException
import json
import re

OBSERVE='''return {fixture:window.fixtureEvidence,body:document.body.innerText,reader:document.querySelector('[data-dsh-anno-reader]')?.getAttribute('data-dsh-anno-reader'),highlightStyle:(()=>{try{const cs=getComputedStyle(document.body,'::highlight(dsh-annotate-reader)');return {textDecorationColor:cs.textDecorationColor,textDecorationLine:cs.textDecorationLine,textDecorationStyle:cs.textDecorationStyle,backgroundColor:cs.backgroundColor,backgroundImage:cs.backgroundImage};}catch(e){return {error:String(e)};}})(),readerStyle:document.querySelector('style[data-dsh-annotate="reader-style"]')?.textContent||'',katex:document.querySelectorAll('.dshAnnoReader .katex').length,code:document.querySelector('.dshAnnoReader pre code')?.textContent,font:document.querySelector('.dshAnnoReader pre')&&getComputedStyle(document.querySelector('.dshAnnoReader pre')).fontFamily,fontSize:document.querySelector('.dshAnnoReader pre')&&getComputedStyle(document.querySelector('.dshAnnoReader pre')).fontSize,codeToken:getComputedStyle(document.body).getPropertyValue('--dsw-font-markdown-code-block'),background:document.querySelector('.dshAnnoReader .md-code-block')&&getComputedStyle(document.querySelector('.dshAnnoReader .md-code-block')).backgroundColor,highlights:Array.from(CSS.highlights.get('dsh-annotate-reader')||[]).map(r=>({text:r.toString(),collapsed:r.collapsed,connected:r.startContainer.isConnected,source:r.startContainer.parentElement.closest('[data-dsh-anno-reader-source]')?.getAttribute('data-dsh-anno-reader-source')})),bounds:document.querySelector('.dshAnnoReader')?.getBoundingClientRect().toJSON(),viewportHeight:innerHeight,composer:(()=>{const r=document.querySelector('[data-composer-seat]')?.getBoundingClientRect();return r?{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}:null;})(),overlapsComposer:(()=>{const r=document.querySelector('.dshAnnoReader')?.getBoundingClientRect();const c=document.querySelector('[data-composer-seat]')?.getBoundingClientRect();return !!(r&&c&&r.left<c.right&&r.right>c.left&&r.top<c.bottom&&r.bottom>c.top);})(),resources:performance.getEntriesByType('resource').map(x=>x.name.startsWith('data:')?'data:local-inline-resource':x.name)};'''

# The reader fixture HTML is shared/read-only for this task, so the sidebar mode
# ("opts.container = panel, horizontal centering, vertical row follow, composer
# ignored") is probed with a second real `createAnnotationReader` instance built
# from the same official modules. A full-height fake composer is inserted first in
# the document so `querySelector('[data-composer-seat]')` picks the trap: a
# document-mode card would shrink/clamp above it, the panel card must not.
SIDEBAR_OPEN='''const modules=window.fixtureModules;const React=modules.react;const realDom=modules['react-dom/client'];const sidebar=document.createElement('div');sidebar.setAttribute('data-dsh-anno-sidebar','');Object.assign(sidebar.style,{position:'fixed',left:'calc(100% - 300px)',top:'120px',width:'280px',height:'600px',background:'#e8ecf5'});const row=document.createElement('div');Object.assign(row.style,{position:'fixed',left:'calc(100% - 280px)',top:'160px',width:'200px',height:'30px',background:'#ccd'});sidebar.appendChild(row);document.body.appendChild(sidebar);const realSeat=document.querySelector('[data-composer-seat]');const trap=document.createElement('div');trap.setAttribute('data-composer-seat','');Object.assign(trap.style,{position:'fixed',left:'0',top:'150px',width:'100%',height:'850px'});if(realSeat)realSeat.parentNode.insertBefore(trap,realSeat);else document.body.appendChild(trap);const nodes=new Map([['side-1',{kind:'assistant-step',data:{status:'settled',blocks:[{kind:'text',text:'侧栏预览正文\\n\\n第二段：只在侧栏打开。'}]}}]]);const snapshot={nodes,locations:{getTurn(){return ['side-1'];}}};const ctx={uiConversation:{binding(){return {target(){return {getSnapshot(){return snapshot;}};}};}}};window.__sideReader=createAnnotationReader({ctx,React,require(id){if(id==='react-dom/client'){return {createRoot(el){const root=realDom.createRoot(el);return {render(v){root.render(v);},unmount(){root.unmount();}};}};}if(!modules[id])throw new Error('Unmapped probe require:'+id);return modules[id];}});const anchor={messageKey:'side-1',sourceTurn:1,quote:'侧栏预览',exact:'侧栏预览',offset:0};window.__sideReader.show(anchor,row,{sessionId:'synthetic-reader',posKey:'side:1-1',container:sidebar});window.__sideProbe={sidebar,trap,row};return true;'''

SIDEBAR_MEASURE='''const done=arguments[arguments.length-1];let frames=0;const measure=()=>{const {sidebar,trap,row}=window.__sideProbe;const card=document.querySelector('[data-dsh-anno-reader="side:1-1"]');const c=card.getBoundingClientRect();const p=sidebar.getBoundingClientRect();const r=row.getBoundingClientRect();const t=trap.getBoundingClientRect();done({width:c.width,height:c.height,left:c.left,top:c.top,right:c.right,bottom:c.bottom,containerLeft:p.left,containerRight:p.right,containerTop:p.top,containerBottom:p.bottom,containerWidth:p.width,rowBottom:r.bottom,composerTop:t.top,viewportHeight:innerHeight,centeredError:Math.abs((c.left+c.width/2)-(p.left+p.width/2)),topError:Math.abs(c.top-(r.bottom+8)),inside:c.left>=p.left-0.5&&c.right<=p.right+0.5&&c.top>=p.top-0.5&&c.bottom<=p.bottom+0.5});};const wait=()=>{const card=document.querySelector('[data-dsh-anno-reader="side:1-1"]');if(card&&card.querySelector('[data-dsh-anno-reader-source]'))return requestAnimationFrame(measure);if(frames++>90)return done({error:'sidebar card did not render'});requestAnimationFrame(wait);};requestAnimationFrame(wait);'''

SIDEBAR_CLOSE='''window.__sideReader.dispose();window.__sideProbe.trap.remove();window.__sideProbe.sidebar.remove();return true;'''

observations=[]
with firefox('reader') as driver:
    wait=WebDriverWait(driver,15)
    def observe(name):
        data=driver.execute_script(OBSERVE)
        data['name']=name
        data['screenshot']=str(ROOT/'evidence'/('reader-'+name+'.png'))
        driver.save_screenshot(data['screenshot'])
        observations.append(data)
        (ROOT/'evidence'/'reader.json').write_text(json.dumps(observations,ensure_ascii=False,indent=2))
        return data
    try:
        driver.get('http://127.0.0.1:38173/fixture/reader.html')
        wait.until(lambda d:d.find_element(By.ID,'status').text.startswith(('READY','FAILED')))
        first=observe('00-ready')
        assert 'READY' in first['body'],first
        print('Environment preparation is complete; formal testing is beginning.',flush=True)
        driver.find_element(By.ID,'open-prose').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader .katex'))==2)
        prose=observe('01-prose')
        assert prose['bounds']['width']==640 and prose['bounds']['height']<=prose['viewportHeight']*0.3+1,prose
        match=re.search(r'::highlight\(dsh-annotate-reader\)\{([^}]*)\}',prose['readerStyle'])
        assert match,prose['readerStyle']
        rule=match.group(1)
        assert 'text-decoration-line:underline' in rule,rule
        assert 'text-decoration-style:dashed' in rule,rule
        assert 'background:transparent' in rule,rule
        assert not re.search(r'background(?:-color)?\s*:\s*(?!transparent)',rule),rule
        assert 'text-decoration-color:var(--dsw-alias-state-business-primary' in rule,rule
        assert '85%' not in rule and 'color-mix' not in rule,rule
        hs=prose['highlightStyle']
        assert 'error' not in hs,hs
        m=re.match(r'rgba?\((\d+),\s*(\d+),\s*(\d+)',hs['textDecorationColor'])
        assert m,hs['textDecorationColor']
        red,green,blue=(int(v) for v in m.groups())
        assert blue>red and blue>green,(red,green,blue,hs['textDecorationColor'])
        assert 'underline' in hs['textDecorationLine'],hs
        assert 'dashed' in hs['textDecorationStyle'],hs
        assert hs['backgroundColor'] in ('rgba(0, 0, 0, 0)','transparent') and hs['backgroundImage']=='none',hs
        assert not prose['overlapsComposer'],prose
        assert prose['composer'] and prose['bounds']['top']>=8,prose
        assert not any(t in prose['body'] for t in ('REASONING_MUST','RUNNING_MUST','USER_MUST')),prose
        assert prose['highlights'][0]['source']=='source-1' and not prose['highlights'][0]['collapsed'],prose
        ActionChains(driver).move_to_element(driver.find_element(By.ID,'outside')).perform()
        outside=observe('02-mouseleave')
        assert outside['reader']==prose['reader']
        driver.find_element(By.ID,'draft').send_keys('，可继续书写')
        typed=observe('03-type-outside')
        assert typed['reader']==prose['reader']
        driver.find_element(By.ID,'draft').send_keys(Keys.ESCAPE)
        closed=observe('04-escape')
        assert not closed['reader'] and not closed['highlights']
        assert closed['fixture']['rootCreates']==closed['fixture']['rootUnmounts']
        # Sidebar mode: real panel bounds, centered horizontally, top follows the row.
        driver.execute_script(SIDEBAR_OPEN)
        probe=driver.execute_async_script(SIDEBAR_MEASURE)
        assert 'error' not in probe,probe
        assert abs(probe['width']-264)<1.5,probe
        assert abs(probe['centeredError'])<1.5,probe
        assert abs(probe['topError'])<1.5,probe
        assert probe['height']<=probe['viewportHeight']*0.3+1,probe
        assert probe['height']<=600-16+1,probe
        assert probe['inside'],probe
        assert probe['top']>probe['composerTop'],probe
        probe['screenshot']=str(ROOT/'evidence'/'reader-04b-sidebar-card.png')
        driver.save_screenshot(probe['screenshot'])
        driver.execute_script(SIDEBAR_CLOSE)
        sidebar=observe('04b-sidebar')
        sidebar['sidebarProbe']=probe
        (ROOT/'evidence'/'reader.json').write_text(json.dumps(observations,ensure_ascii=False,indent=2))
        driver.find_element(By.ID,'open-math').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader .katex'))==2)
        math=observe('05-math')
        assert math['bounds']['height']<=math['viewportHeight']*0.3+1,math
        assert math['highlights'] and not math['highlights'][0]['collapsed'],math
        grip=driver.find_element(By.CSS_SELECTOR,'.dshAnnoReaderGrip')
        ActionChains(driver).drag_and_drop_by_offset(grip,160,90).perform()
        dragged=observe('06-dragged')
        assert abs(dragged['bounds']['x']-math['bounds']['x'])>30,dragged
        assert not dragged['overlapsComposer'],dragged
        ActionChains(driver).context_click(driver.find_element(By.CSS_SELECTOR,'.dshAnnoReaderBody')).perform()
        contextclosed=observe('07-rightclick-close')
        assert not contextclosed['reader']
        driver.find_element(By.ID,'open-code').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader pre code'))==1)
        code=observe('08-code-first')
        assert '  const b = 2;' in code['code'],code
        try:
            WebDriverWait(driver,5).until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader pre.shiki'))>0)
            highlighted=True
        except TimeoutException:
            highlighted=False
        stable=observe('09-code-stable')
        stable['syntaxHighlightLoaded']=highlighted
        assert stable['highlights'] and not stable['highlights'][0]['collapsed'] and stable['highlights'][0]['connected'],stable
        assert 'const b = 2;' in stable['highlights'][0]['text'],stable
        assert 'mono' in stable['font'].lower() or 'Consolas' in stable['font'],stable
        assert stable['background'] not in ('rgba(0, 0, 0, 0)','transparent'),stable
        # The auto-placed card now sits beside its anchor, so it can cover the
        # neighbouring toolbar buttons; close it with Escape before the next click.
        driver.find_element(By.ID,'draft').send_keys(Keys.ESCAPE)
        wait.until(lambda d:not d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader'))
        driver.find_element(By.ID,'open-missing').click()
        missing=observe('10-missing')
        assert '正文尚未加载' in missing['body'] and not missing['highlights'],missing
        # Same reason: close the unavailable card before clicking the dispose button.
        driver.find_element(By.ID,'draft').send_keys(Keys.ESCAPE)
        wait.until(lambda d:not d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader'))
        driver.find_element(By.ID,'dispose').click()
        disposed=observe('11-disposed')
        assert not disposed['reader']
        assert disposed['fixture']['rootCreates']==disposed['fixture']['rootUnmounts'],disposed
        assert not disposed['fixture']['errors'] and not disposed['fixture']['networkAttempts'] and not disposed['fixture']['violations'],disposed
        assert all(u.startswith(('http://127.0.0.1:38173/','data:local-inline-resource')) for u in disposed['resources'])
        print(json.dumps({'result':'PASS','states':len(observations),'syntaxHighlightLoaded':highlighted,'roots':disposed['fixture']['rootCreates'],'unmounted':disposed['fixture']['rootUnmounts'],'sidebar':{'width':probe['width'],'centeredError':round(probe['centeredError'],2),'topError':round(probe['topError'],2),'height':round(probe['height'],2)}},ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise
