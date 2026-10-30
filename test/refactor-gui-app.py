#!/usr/bin/env python3
"""Plugin black-box actions in a synthetic host; no real DSH sessions or credentials."""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
import json
import sys
mode='native' if '--native' in sys.argv else 'fallback'
observations=[]
with firefox('app-'+mode) as driver:
    wait=WebDriverWait(driver,15)
    def observe(name):
        data=driver.execute_script('return {state:window.fixtureState?.(),fixture:window.fixtureEvidence,selection:window.getSelection()?.toString(),bar:[...document.querySelectorAll(".dshAnnoBar button")].map(x=>x.textContent),editor:!!document.querySelector(".dshAnnoEditor"),reader:!!document.querySelector(".dshAnnoReader"),body:document.body.innerText,pasted:document.getElementById("clipboard").value};')
        data['name']=name;data['screenshot']=str(ROOT/'evidence'/('app-'+mode+'-'+name+'.png'))
        driver.save_screenshot(data['screenshot']);observations.append(data)
        (ROOT/'evidence'/('app-'+mode+'.json')).write_text(json.dumps(observations,ensure_ascii=False,indent=2))
        return data
    def geometry(element,start,end):
        return driver.execute_script('''const el=arguments[0],start=arguments[1],end=arguments[2];const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement.closest('.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});const nodes=[];let n;while(n=walker.nextNode())nodes.push(n);function point(index){let offset=index;for(const node of nodes){if(offset<=node.length){const r=document.createRange();r.setStart(node,Math.min(offset,node.length));r.setEnd(node,Math.min(offset+1,node.length));const b=r.getBoundingClientRect();return{x:b.x,y:b.y+b.height/2};}offset-=node.length;}throw new Error('geometry offset out of bounds');}return{start:point(start),end:point(end)};''',element,start,end)
    def select(element,start,end):
        g=geometry(element,start,end)
        actions=ActionChains(driver)
        actions.w3c_actions.pointer_action.move_to_location(round(g['start']['x']),round(g['start']['y']))
        actions.click_and_hold()
        actions.w3c_actions.pointer_action.move_to_location(round(g['end']['x']),round(g['end']['y']))
        actions.release().perform()
    def copy_and_paste(name,expected):
        ActionChains(driver).key_down(Keys.CONTROL).send_keys('c').key_up(Keys.CONTROL).perform()
        observe(name+'-copy')
        box=driver.find_element(By.ID,'clipboard');box.click();observe(name+'-paste-focus')
        box.send_keys(Keys.CONTROL,'a');observe(name+'-paste-select')
        box.send_keys(Keys.CONTROL,'v')
        pasted=observe(name+'-pasted')
        assert pasted['pasted']==expected,(name,pasted['pasted'],expected)
        return pasted
    try:
        driver.get('http://127.0.0.1:38173/fixture/app.html'+('?native=1' if mode=='native' else ''))
        wait.until(lambda d:d.find_element(By.ID,'status').text.startswith(('READY','FAILED')))
        ready=observe('00-ready');assert 'READY' in ready['body'],ready
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#source-1 .katex'))==2)
        print('Environment preparation is complete; formal testing is beginning. mode='+mode,flush=True)
        prose=driver.find_element(By.CSS_SELECTOR,'#source-1 p')
        select(prose,0,5)
        toolbar=observe('01-toolbar');assert toolbar['bar']==['追问','笔记','复制'],toolbar
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="question"]').click()
        wait.until(lambda d:len((d.execute_script('return window.fixtureState().store.items')))==1)
        question=observe('02-question')
        assert question['state']['store']['items'][0]['id']=='2-1' and '!2-1!' in question['state']['draft'],question
        if mode=='native':assert question['fixture']['native']['opened']==1 and question['fixture']['native']['dismissed']==1,question
        prose=driver.find_element(By.CSS_SELECTOR,'#source-1 p')
        select(prose,0,5);observe('03-note-toolbar')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-action="note"]').click();observe('04-note-editor')
        driver.find_element(By.CSS_SELECTOR,'.dshAnnoEditor textarea').send_keys('PRIVATE_LOCAL_NOTE')
        observe('05-note-typed')
        driver.find_element(By.CSS_SELECTOR,'.dshAnnoEditor textarea').send_keys(Keys.CONTROL,Keys.ENTER)
        wait.until(lambda d:len((d.execute_script('return window.fixtureState().store.items')))==2)
        notes=observe('06-two-types')
        items=notes['state']['store']['items'];note=next(i for i in items if i['type']=='note')
        assert note['id']=='N1-1' and note['turn']==1 and 'N1-1' not in notes['state']['draft'],notes
        assert len(driver.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-marker][data-dsh-anno-type="question"]'))==1,notes
        assert len(driver.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-marker][data-dsh-anno-type="note"]'))==1,notes
        driver.find_element(By.ID,'probe-note-codec').click();wait.until(lambda d:d.execute_script('return window.fixtureEvidence.noteCodec') is not None)
        codec=observe('07-note-codec');assert codec['fixture']['noteCodec']=='' and codec['fixture']['noteClipboard']=='',codec
        driver.find_element(By.ID,'draft').send_keys(' WHOLE_SENT_QUESTION')
        observe('07b-whole-question')
        driver.find_element(By.ID,'send').click()
        wait.until(lambda d:len(d.execute_script('return window.fixtureEvidence.sent'))==1)
        sent=observe('08-send-synthetic')
        assert '!2-1!' in sent['fixture']['sent'][0] and 'PRIVATE_LOCAL_NOTE' not in sent['fixture']['sent'][0],sent
        wait.until(lambda d:bool(d.execute_script('return window.fixtureState().store.items.find(i=>i.id==="2-1").sentAt')))
        driver.find_element(By.ID,'draft').send_keys('!2-1!');observe('08b-draft-ref')
        driver.find_element(By.ID,'synthetic-reply').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'#reply-2 [data-dsh-anno-reply="2-1"]'))==1)
        observe('08c-reply-ref')
        marker=driver.find_element(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker][data-dsh-anno-tag="2-1"]')
        marker.click()
        latest=observe('08d-latest-reference')
        assert driver.find_element(By.CSS_SELECTOR,'#reply-2 [data-dsh-anno-reply="2-1"]').get_attribute('class').find('dshAnnoFlash')>=0,latest
        # Wait on observable transcript scroll stability; smooth jump scroll hides hover cards.
        import time
        stable_scroll={'position':None,'since':time.monotonic()}
        def scroll_stable(d):
            position=d.execute_script('return [scrollY,document.getElementById("transcript").scrollTop]')
            if position!=stable_scroll['position']:
                stable_scroll.update(position=position,since=time.monotonic())
            return time.monotonic()-stable_scroll['since']>0.4
        wait.until(scroll_stable)
        ActionChains(driver).move_to_element(driver.find_element(By.TAG_NAME,'h1')).perform();observe('08d-hover-reset')
        hover=geometry(driver.find_element(By.CSS_SELECTOR,'#source-1 .dshAnnoMark[data-dsh-anno-id="2-1"]'),1,2)['start']
        actions=ActionChains(driver);actions.w3c_actions.pointer_action.move_to_location(round(hover['x']),round(hover['y']));actions.perform()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoTip'))>0)
        history=observe('08e-hover-history');assert 'WHOLE_SENT_QUESTION' in driver.find_element(By.CSS_SELECTOR,'.dshAnnoTip').text,history
        replytag=driver.find_element(By.CSS_SELECTOR,'#reply-2 [data-dsh-anno-reply="2-1"]')
        replytag.click();observe('08f-quote-left-original')
        assert len(driver.find_elements(By.CSS_SELECTOR,'#source-1 .dshAnnoFlash'))>0
        stable_scroll['since']=time.monotonic();wait.until(scroll_stable)
        replytag=driver.find_element(By.CSS_SELECTOR,'#reply-2 [data-dsh-anno-reply="2-1"]')
        ActionChains(driver).context_click(replytag).perform()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader .katex'))==2)
        observe('08g-quote-right-reader')
        ActionChains(driver).send_keys(Keys.ESCAPE).perform();observe('08h-reader-escape')
        marker=driver.find_element(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker][data-dsh-anno-tag="2-1"]')
        ActionChains(driver).context_click(marker).perform();chooser=observe('08i-original-history')
        assert len(driver.find_elements(By.CSS_SELECTOR,'.dshAnnoChooser'))>0,chooser
        ActionChains(driver).send_keys(Keys.ESCAPE).perform();observe('08j-history-close')
        driver.find_element(By.ID,'open-sidebar').click();observe('09-sidebar')
        # Source-turn notes are in a history group; expand that group using its observed header.
        target=driver.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-note-ask="N1-1"]')
        if not target:
            for button in driver.find_elements(By.CSS_SELECTOR,'.dshAnnoSbGroupHead'):
                if '第 1 轮' in button.text:
                    button.click();observe('10-expand-note-turn');break
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-note-ask="N1-1"]'))==1)
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-note-ask="N1-1"]').click()
        converted=observe('11-note-explicit-copy')
        assert any(i['id']=='N1-1' for i in converted['state']['store']['items']),converted
        newq=next(i for i in converted['state']['store']['items'] if i['type']=='question' and i['note']=='PRIVATE_LOCAL_NOTE')
        assert newq['id']=='3-1' and '!3-1!' in converted['state']['draft'],converted
        # Revising a sent question makes a current-turn copy and immediately inserts it.
        if not driver.find_elements(By.CSS_SELECTOR,'[data-dsh-anno-sb-edit="2-1"]'):
            for button in driver.find_elements(By.CSS_SELECTOR,'.dshAnnoSbGroupHead'):
                if '第 2 轮' in button.text:
                    button.click();observe('11b-expand-question-turn');break
        old=next(i for i in converted['state']['store']['items'] if i['id']=='2-1')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-sb-edit="2-1"]').click();observe('11c-revise-editor')
        driver.find_element(By.CSS_SELECTOR,'.dshAnnoSbEdit').send_keys('REVISED_CURRENT_QUESTION');observe('11d-revise-typed')
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-sb-save]').click()
        revised=observe('11e-revised-copy')
        old_after=next(i for i in revised['state']['store']['items'] if i['id']=='2-1')
        revision=next(i for i in revised['state']['store']['items'] if i['note']=='REVISED_CURRENT_QUESTION')
        assert old_after==old and revision['id']=='3-2' and revision['previousTags']==['2-1'],revised
        assert '!3-2!' in revised['state']['draft'],revised
        assert revised['fixture']['guardSelfCheck'] and len(revised['fixture']['contractRejected'])==2,revised
        assert all(i['applied'] and isinstance(i['span']['draftRev'],int) for i in revised['fixture']['insertions']),revised
        # Same-segment note jump must flash its shared underline, and an old question ref must switch visible history.
        driver.find_element(By.CSS_SELECTOR,'[data-dsh-anno-sb-tag="N1-1"]').click();notejump=observe('11f-note-jump')
        assert len(driver.find_elements(By.CSS_SELECTOR,'#source-1 .dshAnnoFlash[data-dsh-anno-tags~="N1-1"]'))>0,notejump
        driver.find_element(By.CSS_SELECTOR,'#reply-2 [data-dsh-anno-reply="2-1"]').click();oldjump=observe('11g-old-question-jump')
        assert len(driver.find_elements(By.CSS_SELECTOR,'#source-1 [data-dsh-anno-marker][data-dsh-anno-tag="2-1"]'))==1,oldjump
        box=driver.find_element(By.ID,'draft');box.click();observe('11h-bulk-focus');box.send_keys(Keys.CONTROL,'a');observe('11i-bulk-select')
        box.send_keys('!all!')
        wait.until(lambda d:len(d.execute_script('return window.fixtureState().occurrences'))==2)
        bulk=observe('11j-bulk-questions-only')
        assert set(o['ref'] for o in bulk['state']['occurrences'])=={'3-1','3-2'} and 'N1-1' not in bulk['state']['draft'],bulk
        assert bulk['fixture']['bails'] and len(bulk['fixture']['contractRejected'])==2,bulk
        composer_expected=bulk['state']['draft']
        # Ordinary composer copy must remain native and must not be replaced by source annotation text.
        box=driver.find_element(By.ID,'draft');box.click();observe('12-composer-focus');box.send_keys(Keys.CONTROL,'a');observe('13-composer-selected')
        copy_and_paste('14-composer',composer_expected)
        driver.find_element(By.ID,'dispose').click();disposed=observe('15-disposed')
        assert disposed['fixture']['disposed'] and not disposed['fixture']['networkAttempts'] and not disposed['fixture']['errors'],disposed
        print(json.dumps({'result':'PASS','mode':mode,'states':len(observations),'native':disposed['fixture']['native']},ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise
