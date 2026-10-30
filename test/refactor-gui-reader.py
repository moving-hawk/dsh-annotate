#!/usr/bin/env python3
"""Standalone reader integration: original official renderer, synthetic snapshot."""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from selenium.common.exceptions import TimeoutException
import json

observations=[]
with firefox('reader') as driver:
    wait=WebDriverWait(driver,15)
    def observe(name):
        data=driver.execute_script('''return {fixture:window.fixtureEvidence,body:document.body.innerText,reader:document.querySelector('[data-dsh-anno-reader]')?.getAttribute('data-dsh-anno-reader'),katex:document.querySelectorAll('.dshAnnoReader .katex').length,code:document.querySelector('.dshAnnoReader pre code')?.textContent,font:document.querySelector('.dshAnnoReader pre')&&getComputedStyle(document.querySelector('.dshAnnoReader pre')).fontFamily,fontSize:document.querySelector('.dshAnnoReader pre')&&getComputedStyle(document.querySelector('.dshAnnoReader pre')).fontSize,codeToken:getComputedStyle(document.body).getPropertyValue('--dsw-font-markdown-code-block'),background:document.querySelector('.dshAnnoReader .md-code-block')&&getComputedStyle(document.querySelector('.dshAnnoReader .md-code-block')).backgroundColor,highlights:Array.from(CSS.highlights.get('dsh-annotate-reader')||[]).map(r=>({text:r.toString(),collapsed:r.collapsed,connected:r.startContainer.isConnected,source:r.startContainer.parentElement.closest('[data-dsh-anno-reader-source]')?.getAttribute('data-dsh-anno-reader-source')})),bounds:document.querySelector('.dshAnnoReader')?.getBoundingClientRect().toJSON(),resources:performance.getEntriesByType('resource').map(x=>x.name.startsWith('data:')?'data:local-inline-resource':x.name)};''')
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
        assert prose['bounds']['width']==640 and prose['bounds']['height']<=driver.execute_script('return innerHeight/2'),prose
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
        driver.find_element(By.ID,'open-math').click()
        wait.until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'.dshAnnoReader .katex'))==2)
        math=observe('05-math')
        assert math['highlights'] and not math['highlights'][0]['collapsed'],math
        grip=driver.find_element(By.CSS_SELECTOR,'.dshAnnoReaderGrip')
        ActionChains(driver).drag_and_drop_by_offset(grip,160,90).perform()
        dragged=observe('06-dragged')
        assert abs(dragged['bounds']['x']-math['bounds']['x'])>30,dragged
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
        driver.find_element(By.ID,'open-missing').click()
        missing=observe('10-missing')
        assert '正文尚未加载' in missing['body'] and not missing['highlights'],missing
        driver.find_element(By.ID,'dispose').click()
        disposed=observe('11-disposed')
        assert not disposed['reader']
        assert disposed['fixture']['rootCreates']==disposed['fixture']['rootUnmounts'],disposed
        assert not disposed['fixture']['errors'] and not disposed['fixture']['networkAttempts'] and not disposed['fixture']['violations'],disposed
        assert all(u.startswith(('http://127.0.0.1:38173/','data:local-inline-resource')) for u in disposed['resources'])
        print(json.dumps({'result':'PASS','states':len(observations),'syntaxHighlightLoaded':highlighted,'roots':disposed['fixture']['rootCreates'],'unmounted':disposed['fixture']['rootUnmounts']},ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise
