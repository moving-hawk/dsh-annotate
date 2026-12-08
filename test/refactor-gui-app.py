#!/usr/bin/env python3
"""Plugin black-box actions in a synthetic host; no real DSH sessions.

The interaction contract plus reader, anchored-toast and union-tip geometry: creating a
question is silent, sidebar right-click previews the source instead of opening a
context menu, a hand-typed `!Nn-m!` note index is copied into the note's source
turn (note body as the comment), history is ascending, double-clicking a source
underline deletes notes/unsent questions but never a sent one, and a sent
question's hover shows only its comment.
"""
from pathlib import Path
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from selenium.common.exceptions import TimeoutException
import json
import sys
import time

PLUGIN_VERSION = json.loads(
    (Path(__file__).resolve().parent.parent / 'package.json').read_text())['version']
mode = 'native' if '--native' in sys.argv else 'fallback'
observations = []

# Reply-tag self-heal: restore a rendered tag as two adjacent text
# nodes, or as one solid literal token, exactly like a host re-commit would.
# Both wipes measure the post-wipe state in the SAME execute_script that drops
# the tag: a second round-trip could race the 900ms self-heal tick.
SPLIT_WIPE = """
const row = document.querySelector(arguments[0]);
const id = arguments[1];
const tag = row && row.querySelector('span.dshAnnoReplyTag[data-dsh-anno-reply="' + id + '"]');
if (!tag) return {ok:false, reason:'no reply tag'};
const whole = '!' + id + '!';
const cut = Math.max(1, Math.ceil(whole.length / 2));
const left = document.createTextNode(whole.slice(0, cut));
const right = document.createTextNode(whole.slice(cut));
const parent = tag.parentNode;
parent.insertBefore(left, tag);
parent.insertBefore(right, tag);
parent.removeChild(tag);
const remaining = [...row.querySelectorAll('span.dshAnnoReplyTag')];
return {ok:true, text:row.textContent,
        tags:remaining.length,
        tagCount:remaining.filter(t=>t.getAttribute('data-dsh-anno-reply')===id).length,
        tagIds:remaining.map(t=>t.getAttribute('data-dsh-anno-reply')),
        tagText:remaining.length?remaining[0].textContent:null,
        streaming:!!(row.hasAttribute('data-streaming')||row.querySelector('[data-streaming]')),
        nodes:[...parent.childNodes].filter(n=>n.nodeType===3).map(n=>n.nodeValue)};
"""

SOLID_WIPE = """
const row = document.querySelector(arguments[0]);
const id = arguments[1];
const tag = row && row.querySelector('span.dshAnnoReplyTag[data-dsh-anno-reply="' + id + '"]');
if (!tag) return {ok:false, reason:'no reply tag'};
tag.replaceWith(document.createTextNode('!' + id + '!'));
const remaining = [...row.querySelectorAll('span.dshAnnoReplyTag')];
return {ok:true, text:row.textContent,
        tags:remaining.length,
        tagCount:remaining.filter(t=>t.getAttribute('data-dsh-anno-reply')===id).length,
        tagIds:remaining.map(t=>t.getAttribute('data-dsh-anno-reply')),
        tagText:remaining.length?remaining[0].textContent:null,
        streaming:!!(row.hasAttribute('data-streaming')||row.querySelector('[data-streaming]'))};
"""

# 49-unobservable-edit: corrupt the tag's text node and read it back inside one
# execute_script. A second call to heal_state() would race the tick that heals
# the deliberately broken token, which is exactly what the assertion checks the
# plugin must NOT observe synchronously.
UNOBSERVABLE_EDIT = """
const row = document.querySelector(arguments[0]);
const id = arguments[1];
const tag = row && row.querySelector('span.dshAnnoReplyTag[data-dsh-anno-reply="' + id + '"]');
if (!tag || !tag.firstChild) return {ok:false, reason:'no reply tag text'};
tag.firstChild.nodeValue = '!' + id + '!';
const tags = [...row.querySelectorAll('span.dshAnnoReplyTag')];
const own = tags.filter(t=>t.getAttribute('data-dsh-anno-reply')===id);
return {ok:true, text:row.textContent,
        tagCount:own.length,
        tagIds:tags.map(t=>t.getAttribute('data-dsh-anno-reply')),
        tagText:own.length?own[0].textContent:null,
        streaming:!!(row.hasAttribute('data-streaming')||row.querySelector('[data-streaming]'))};
"""

with firefox('app-' + mode) as driver:
    wait = WebDriverWait(driver, 20)

    def save_observations():
        (ROOT / 'evidence' / ('app-' + mode + '.json')).write_text(
            json.dumps(observations, ensure_ascii=False, indent=2))

    def observe(name):
        data = driver.execute_script(
            'return {state:window.fixtureState?.(),fixture:window.fixtureEvidence,'
            'version:document.documentElement.dataset.dshAnnotateVersion,'
            'sidebar:window.fixtureSidebar?window.fixtureSidebar.state():null,'
            'tabs:[...document.querySelectorAll("[data-dsh-anno-tab]")].map(x=>x.getAttribute("data-dsh-anno-tab")),'
            'activeTab:document.querySelector(".dshAnnoSbTab.is-active")?.getAttribute("data-dsh-anno-tab")||"",'
            'rows:[...document.querySelectorAll("[data-dsh-anno-row]")].map(x=>({id:x.getAttribute("data-dsh-anno-row"),'
            'type:x.getAttribute("data-dsh-anno-type"),state:x.getAttribute("data-dsh-anno-state"),'
            'text:x.innerText})),'
            'groups:[...document.querySelectorAll("[data-dsh-anno-group]")].map(x=>({key:x.getAttribute("data-dsh-anno-group"),'
            'text:x.textContent,collapsed:x.classList.contains("is-collapsed")})),'
            'menu:document.querySelectorAll(".dshAnnoMenu").length,'
            'reader:document.querySelectorAll(".dshAnnoReader").length,'
            'flash:document.querySelectorAll("#source-1 .dshAnnoFlash").length,'
            'tip:document.querySelector(".dshAnnoTip")?.innerText||"",'
            'tips:document.querySelectorAll(".dshAnnoTip").length,'
            'sameTip:!!(window.__firstTip && window.__firstTip === document.querySelector(".dshAnnoTip")),'
            'tipParts:document.querySelectorAll(".dshAnnoTipContext").length,'
            'toast:document.querySelector(".dshAnnoToast")?.textContent||"",'
            'toasts:[...document.querySelectorAll(".dshAnnoToast")].map(x=>x.textContent),'
            'editor:document.querySelectorAll(".dshAnnoEditor").length,'
            'chips:[...document.querySelectorAll(\'[data-composer-chip="annotate"]\')].map(x=>({'
            'ref:x.getAttribute("data-dsh-anno-tag")||"",text:x.textContent})),'
            'dock:[...document.querySelectorAll(".dshAnnoChipDel")].map(x=>x.getAttribute("data-dsh-anno-chip-del")),'
            'marks:[...document.querySelectorAll("#source-1 .dshAnnoMark")].map(x=>({'
            'id:x.getAttribute("data-dsh-anno-id"),tags:x.getAttribute("data-dsh-anno-tags")})),'
            'markers:[...document.querySelectorAll("#source-1 [data-dsh-anno-marker]")].map(x=>({'
            'id:x.getAttribute("data-dsh-anno-tag"),type:x.getAttribute("data-dsh-anno-type")})),'
            'body:document.body.innerText};')
        data['name'] = name
        data['screenshot'] = str(ROOT / 'evidence' / ('app-' + mode + '-' + name + '.png'))
        driver.save_screenshot(data['screenshot'])
        observations.append(data)
        save_observations()
        return data

    def toast_geometry(mark):
        return driver.execute_script(
            '''const t=document.querySelector('.dshAnnoToast');
if(!t) return {toast:false};
const tr=t.getBoundingClientRect(), mr=arguments[0].getBoundingClientRect();
const seat=document.querySelector('[data-composer-seat]');
const cr=seat?seat.getBoundingClientRect():null;
const above=tr.bottom<=mr.top+0.5, below=tr.top>=mr.bottom-0.5;
const gap=above?mr.top-tr.bottom:(below?tr.top-mr.bottom:Math.max(tr.top-mr.bottom,mr.top-tr.bottom));
return {toast:true,text:t.textContent,
 toastRect:{left:tr.left,top:tr.top,right:tr.right,bottom:tr.bottom,width:tr.width,height:tr.height},
 markRect:{left:mr.left,top:mr.top,right:mr.right,bottom:mr.bottom,width:mr.width,height:mr.height},
 composerRect:cr?{left:cr.left,top:cr.top,right:cr.right,bottom:cr.bottom,width:cr.width,height:cr.height}:null,
 viewport:{width:innerWidth,height:innerHeight},
 above:above,below:below,gap:gap,
 intersectsComposer:!!(cr&&tr.left<cr.right&&tr.right>cr.left&&tr.top<cr.bottom&&tr.bottom>cr.top),
 inViewport:tr.left>=-0.5&&tr.top>=-0.5&&tr.right<=innerWidth+0.5&&tr.bottom<=innerHeight+0.5};''',
            mark)

    def record_toast_geometry(name, mark):
        data = observe(name)
        data['toastGeometry'] = toast_geometry(mark)
        save_observations()
        return data

    def assert_toast_geometry(geom, label):
        assert geom['toast'], (label, geom)
        assert geom['inViewport'], (label, geom)
        assert not geom['intersectsComposer'], (label, geom)
        assert geom['above'], (label, geom)
        assert 0 <= geom['gap'] < 120, (label, geom)

    def items():
        return driver.execute_script('return window.fixtureState().store.items')

    def occurrences():
        return driver.execute_script('return window.fixtureState().occurrences')

    def item(anno_id):
        for row in items():
            if row.get('id') == anno_id:
                return row
        return None

    def item_by_created(created):
        for row in items():
            if row.get('createdAt') == created:
                return row
        return None

    def pending():
        return [i for i in items() if i.get('type') == 'question' and not i.get('sentAt')]

    def set_draft(text):
        driver.execute_script(
            'const box=document.getElementById("draft");box.value=arguments[0];'
            'box.dispatchEvent(new Event("input",{bubbles:true}));', text)

    def geometry(element, start, end):
        return driver.execute_script(
            '''const el=arguments[0],start=arguments[1],end=arguments[2];
const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>
  n.parentElement.closest('.dshAnnoTag')||n.parentElement.closest('.dshAnnoUserTag')?
  NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
const nodes=[];let n;while(n=walker.nextNode())nodes.push(n);
function point(index){let offset=index;for(const node of nodes){
  if(offset<=node.length){const r=document.createRange();
    r.setStart(node,Math.min(offset,node.length));r.setEnd(node,Math.min(offset+1,node.length));
    const b=r.getBoundingClientRect();return{x:b.x,y:b.y+b.height/2};}
  offset-=node.length;}throw new Error('geometry offset out of bounds');}
return{start:point(start),end:point(end)};''', element, start, end)

    def select(element, start, end):
        driver.execute_script(
            'arguments[0].scrollIntoView({block:"center"});', element)
        time.sleep(0.15)
        g = geometry(element, start, end)
        actions = ActionChains(driver)
        actions.w3c_actions.pointer_action.move_to_location(
            round(g['start']['x']), round(g['start']['y']))
        actions.click_and_hold()
        actions.w3c_actions.pointer_action.move_to_location(
            round(g['end']['x']), round(g['end']['y']))
        actions.release().perform()

    def select_for_toolbar(selector, start, end):
        for attempt in range(4):
            ActionChains(driver).move_to_element(
                driver.find_element(By.TAG_NAME, 'h1')).click().perform()
            time.sleep(0.15)
            select(driver.find_element(By.CSS_SELECTOR, selector), start, end)
            try:
                WebDriverWait(driver, 3).until(lambda d: len(d.find_elements(
                    By.CSS_SELECTOR, '[data-dsh-anno-action="question"]')) == 1)
                return
            except TimeoutException:
                continue
        raise AssertionError('toolbar never opened for %s %s-%s' % (selector, start, end))

    def select_element_for_toolbar(element, start, end):
        for attempt in range(4):
            ActionChains(driver).move_to_element(
                driver.find_element(By.TAG_NAME, 'h1')).click().perform()
            time.sleep(0.15)
            select(element, start, end)
            try:
                WebDriverWait(driver, 3).until(lambda d: len(d.find_elements(
                    By.CSS_SELECTOR, '[data-dsh-anno-action="question"]')) == 1)
                return
            except TimeoutException:
                continue
        raise AssertionError('toolbar never opened for element %s-%s' % (start, end))

    def multiseg_info(anno_id):
        return driver.execute_script(
            '''const q=arguments[0];
const marks=[...document.querySelectorAll('#source-1 .dshAnnoMark')]
  .filter(m=>(m.getAttribute('data-dsh-anno-tags')||'').split(/\\s+/).includes(q));
const cluster=marks.length?marks[0].getAttribute('data-dsh-anno-cluster'):'';
const same=marks.filter(m=>m.getAttribute('data-dsh-anno-cluster')===cluster);
return {cluster:cluster,count:same.length,
 ids:same.map(m=>m.getAttribute('data-dsh-anno-id')),
 tags:same.map(m=>m.getAttribute('data-dsh-anno-tags'))};''', anno_id)

    def tip_geometry(cluster):
        return driver.execute_script(
            '''const cluster=arguments[0];
const marks=[...document.querySelectorAll('#source-1 .dshAnnoMark')]
  .filter(m=>m.getAttribute('data-dsh-anno-cluster')===cluster);
const t=document.querySelector('.dshAnnoTip');
if(!t||!marks.length) return {tip:false,marks:marks.length};
const tr=t.getBoundingClientRect();
const rs=marks.map(m=>m.getBoundingClientRect());
const union={left:Math.min(...rs.map(r=>r.left)),top:Math.min(...rs.map(r=>r.top)),
 right:Math.max(...rs.map(r=>r.right)),bottom:Math.max(...rs.map(r=>r.bottom))};
union.width=union.right-union.left;union.height=union.bottom-union.top;
const seat=document.querySelector('[data-composer-seat]');
const cr=seat?seat.getBoundingClientRect():null;
return {tip:true,text:t.innerText,marks:marks.length,
 tipRect:{left:tr.left,top:tr.top,right:tr.right,bottom:tr.bottom,width:tr.width,height:tr.height},
 union:union,viewport:{width:innerWidth,height:innerHeight},
 above:tr.bottom<=union.top+0.5,
 centerError:Math.abs((tr.left+tr.width/2)-((union.left+union.right)/2)),
 intersectsComposer:!!(cr&&tr.left<cr.right&&tr.right>cr.left&&tr.top<cr.bottom&&tr.bottom>cr.top),
 inViewport:tr.left>=-0.5&&tr.top>=-0.5&&tr.right<=innerWidth+0.5&&tr.bottom<=innerHeight+0.5};''',
            cluster)

    def record_extra(name, key, value):
        data = observe(name)
        data[key] = value
        save_observations()
        return data

    def tag_count(row_selector, anno_id):
        return driver.execute_script(
            '''const row=document.querySelector(arguments[0]);
if(!row) return 0;
return [...row.querySelectorAll('span.dshAnnoReplyTag')]
  .filter(t=>t.getAttribute('data-dsh-anno-reply')===arguments[1]).length;''',
            row_selector, anno_id)

    def heal_state(row_selector, anno_id):
        return driver.execute_script(
            '''const row=document.querySelector(arguments[0]);
if(!row) return null;
const tags=[...row.querySelectorAll('span.dshAnnoReplyTag')];
return {tagCount:tags.filter(t=>t.getAttribute('data-dsh-anno-reply')===arguments[1]).length,
  tags:tags.map(t=>t.getAttribute('data-dsh-anno-reply')),
  text:row.textContent,
  streaming:!!(row.hasAttribute('data-streaming')||row.querySelector('[data-streaming]')),
  tagText:tags.length?tags[0].textContent:null};''',
            row_selector, anno_id)

    def wait_for_tag(row_selector, anno_id, timeout):
        WebDriverWait(driver, timeout).until(
            lambda d: tag_count(row_selector, anno_id) == 1)

    def split_wipe(row_selector, anno_id):
        return driver.execute_script(SPLIT_WIPE, row_selector, anno_id)

    def solid_wipe(row_selector, anno_id):
        return driver.execute_script(SOLID_WIPE, row_selector, anno_id)

    def create_question(start=0, end=5, name=None, selector='#source-1 p'):
        before = {i['id'] for i in items()}
        select_for_toolbar(selector, start, end)
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="question"]').click()
        wait.until(lambda d: len(items()) == len(before) + 1)
        fresh = [i for i in items() if i['id'] not in before]
        assert len(fresh) == 1, fresh
        if name:
            observe(name)
        return fresh[0]

    def create_note(selector, start, end, body, name=None):
        before = len(items())
        select_for_toolbar(selector, start, end)
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="note"]').click()
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '.dshAnnoEditor textarea')) == 1)
        area = driver.find_element(By.CSS_SELECTOR, '.dshAnnoEditor textarea')
        area.send_keys(body)
        area.send_keys(Keys.CONTROL, Keys.ENTER)
        wait.until(lambda d: len(items()) == before + 1)
        note = [i for i in items() if i['type'] == 'note'][-1]
        if name:
            observe(name)
        return note

    def open_sidebar():
        driver.find_element(By.ID, 'open-sidebar').click()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoSbTab')) == 3)

    def tab(name):
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-tab="' + name + '"]').click()
        wait.until(lambda d: 'is-active' in (d.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-tab="' + name + '"]').get_attribute('class') or ''))

    def mark_for(anno_id):
        selector = '#source-1 .dshAnnoMark[data-dsh-anno-tags~="' + anno_id + '"]'
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, selector)) == 1)
        element = driver.find_element(By.CSS_SELECTOR, selector)
        driver.execute_script('arguments[0].scrollIntoView({block:"center"});', element)
        time.sleep(0.12)
        return driver.find_element(By.CSS_SELECTOR, selector)

    def hover(element):
        rect = driver.execute_script(
            'return arguments[0].getBoundingClientRect().toJSON();', element)
        actions = ActionChains(driver)
        actions.w3c_actions.pointer_action.move_to_location(
            round(rect['left'] + rect['width'] / 2),
            round(rect['top'] + rect['height'] / 2))
        actions.perform()

    def move_away():
        ActionChains(driver).move_to_element(
            driver.find_element(By.TAG_NAME, 'h1')).perform()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 0)

    def double_click(element):
        ActionChains(driver).double_click(element).perform()

    def context_click(element):
        driver.execute_script(
            'arguments[0].scrollIntoView({block:"center"});', element)
        time.sleep(0.15)
        ActionChains(driver).context_click(element).perform()

    def close_reader():
        if driver.find_elements(By.CSS_SELECTOR, '.dshAnnoReader'):
            ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 0)

    def wait_no_toast():
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoToast')) == 0)

    try:
        driver.get('http://127.0.0.1:38173/fixture/app.html' +
                   ('?native=1' if mode == 'native' else ''))
        wait.until(lambda d: d.find_element(By.ID, 'status').text.startswith(
            ('READY', 'FAILED')))
        ready = observe('00-ready')
        assert 'READY' in ready['body'], ready['body']
        # The expected version is the checkout's own, never a literal that rots
        # with every release.
        assert ready['version'] == PLUGIN_VERSION, ready['version']
        assert ready['fixture']['errors'] == [], ready['fixture']['errors']
        assert ready['fixture']['shortcut']['registered'] == 1, ready['fixture']['shortcut']
        assert ready['fixture']['shortcut']['deps'] == [['shortcuts']], ready['fixture']['shortcut']
        expected_defaults = {
            'desktop:macos': {'code': 'KeyA', 'modifiers': ['primary', 'alt', 'shift']},
            'desktop:windows': {'code': 'KeyA', 'modifiers': ['primary', 'alt', 'shift']},
            'desktop:linux': {'code': 'KeyA', 'modifiers': ['primary', 'alt', 'shift']},
            'web:macos': {'code': 'KeyA', 'modifiers': ['primary', 'alt', 'shift']},
            'web:windows': {'code': 'KeyA', 'modifiers': ['primary', 'alt', 'shift']},
            'web:linux': {'code': 'Period', 'modifiers': ['primary', 'shift']},
        }
        assert ready['fixture']['shortcut']['defaults'] == expected_defaults, \
            ready['fixture']['shortcut']['defaults']
        resolved = driver.execute_script(
            'return window.fixtureRunShortcut({target:"synthetic-app"})')
        assert resolved == {'status': 'handled', 'reason': ''}, resolved
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoSbTab')) == 3)
        shortcut = observe('00b-shortcut-open')
        assert shortcut['fixture']['shortcut']['opens'] == 1, shortcut['fixture']['shortcut']
        assert shortcut['fixture']['shortcut']['kind'] == 'dsh-annotate-history'
        assert shortcut['fixture']['shortcut']['target']
        # The history shortcut is a same-key toggle with a renamed label.
        assert shortcut['fixture']['shortcut']['label'] == '开关批注历史', \
            shortcut['fixture']['shortcut']['label']
        assert shortcut['fixture']['shortcut']['aliases'] == \
            ['annotations', 'toggle annotations', '批注'], \
            shortcut['fixture']['shortcut']['aliases']

        # --- 00c. Toggle: "annotation page on screen" closes it. ---
        toggle_cases = []
        toggle_path = ROOT / 'evidence' / 'hotkey-toggle.json'

        def sidebar_state():
            return driver.execute_script(
                'return {sidebar:window.fixtureSidebar.state(),'
                'shortcut:window.fixtureEvidence.shortcut,'
                'sidebarRecord:window.fixtureEvidence.sidebar,'
                'sidebarRoots:document.querySelectorAll("[data-dsh-anno-sidebar]").length,'
                'visibleTabs:[...document.querySelectorAll("[data-dsh-anno-tab]")]'
                '.filter(x=>x.getClientRects().length>0).length,'
                'body:document.body.innerText};')

        def press_shortcut():
            return driver.execute_script(
                'return window.fixtureRunShortcut({target:"synthetic-app"})')

        def record_toggle(name):
            data = sidebar_state()
            data['name'] = name
            toggle_cases.append(data)
            merged = {}
            if toggle_path.exists():
                try:
                    merged = json.loads(toggle_path.read_text())
                except ValueError:
                    merged = {}
            merged[mode] = {
                'version': shortcut['version'],
                'label': shortcut['fixture']['shortcut']['label'],
                'aliases': shortcut['fixture']['shortcut']['aliases'],
                'scenarios': toggle_cases,
            }
            toggle_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2))
            return data

        # 1) 页在屏 -> 同键关闭：opens 不变，hide(tab-annotate) 一次，批注页不可见。
        assert press_shortcut() == {'status': 'handled', 'reason': ''}, 'handled'
        hidden = record_toggle('01-toggle-hide')
        assert hidden['shortcut']['opens'] == 1, hidden['shortcut']
        assert hidden['sidebarRecord']['hides'] == ['tab-annotate'], \
            hidden['sidebarRecord']
        assert hidden['sidebarRecord']['toggles'] == 0, hidden['sidebarRecord']
        assert hidden['sidebar']['open'] and hidden['sidebar']['collapsed'], \
            hidden['sidebar']
        assert hidden['sidebar']['sidebarHidden'], hidden['sidebar']
        assert not hidden['sidebar']['visible'] and hidden['visibleTabs'] == 0, hidden

        # 2) 已收起 -> 同键重新展开（opens -> 2，三个页签可见）。
        assert press_shortcut() == {'status': 'handled', 'reason': ''}, 'handled'
        shown = record_toggle('02-toggle-resume')
        assert shown['shortcut']['opens'] == 2, shown['shortcut']
        assert shown['sidebar']['open'] and not shown['sidebar']['collapsed'], \
            shown['sidebar']
        assert shown['sidebar']['visible'] and shown['visibleTabs'] == 3, shown
        assert sorted(shown['sidebar']['visibleTabs']) == \
            ['current', 'notes', 'questions'], shown

        # 3) 其他页在屏（批注组件不在 DOM）-> 同键切回批注页（opens -> 3）。
        driver.execute_script('window.fixtureSidebar.showPage("terminal");')
        time.sleep(0.2)
        terminal = record_toggle('03-terminal-page')
        assert terminal['sidebar']['page'] == 'terminal', terminal['sidebar']
        assert terminal['sidebarRoots'] == 0 and terminal['visibleTabs'] == 0, terminal
        assert terminal['shortcut']['opens'] == 2, terminal['shortcut']
        assert press_shortcut() == {'status': 'handled', 'reason': ''}, 'handled'
        switched = record_toggle('04-toggle-switch-back')
        assert switched['shortcut']['opens'] == 3, switched['shortcut']
        assert switched['sidebar']['page'] == 'annotate', switched['sidebar']
        assert switched['sidebarRoots'] == 1 and switched['visibleTabs'] == 3, switched
        assert switched['sidebar']['visible'], switched['sidebar']

        # 4) 浮动批注页 -> hide(tabId) 关浮动，opens 不变，停靠列恢复可见。
        driver.execute_script('window.fixtureSidebar.float();')
        floating = record_toggle('05-float-page')
        assert floating['sidebar']['float'], floating['sidebar']
        assert press_shortcut() == {'status': 'handled', 'reason': ''}, 'handled'
        floated = record_toggle('06-toggle-float-hide')
        assert floated['shortcut']['opens'] == 3, floated['shortcut']
        assert floated['sidebarRecord']['hides'] == \
            ['tab-annotate', 'tab-annotate'], floated['sidebarRecord']
        assert not floated['sidebar']['float'], floated['sidebar']
        assert not floated['sidebar']['collapsed'] and \
            floated['sidebar']['visible'], floated['sidebar']
        assert floated['visibleTabs'] == 3, floated
        driver.execute_script('window.fixtureSidebar.dropFloat();')

        # 5) resolve 语义不回归：无会话仍 blocked，且不触发任何开关副作用。
        driver.execute_script('window.fixtureSidebar.simulateNoSession(true);')
        blocked = press_shortcut()
        driver.execute_script('window.fixtureSidebar.simulateNoSession(false);')
        assert blocked == {'status': 'blocked', 'reason': '当前会话不可用'}, blocked
        blocked_state = record_toggle('07-blocked-resolve')
        assert blocked_state['shortcut']['opens'] == 3, blocked_state['shortcut']
        assert blocked_state['sidebarRecord']['hides'] == \
            ['tab-annotate', 'tab-annotate'], blocked_state['sidebarRecord']
        # 结束时侧栏保持展开且显示批注页，后续用例继续在可见侧栏上操作。
        final_sidebar = sidebar_state()
        assert final_sidebar['sidebar']['open'] and \
            not final_sidebar['sidebar']['collapsed'], final_sidebar['sidebar']
        assert final_sidebar['sidebar']['page'] == 'annotate', final_sidebar['sidebar']
        assert final_sidebar['sidebarRoots'] == 1 and final_sidebar['visibleTabs'] == 3, \
            final_sidebar
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '#source-1 .katex')) == 2)
        print('Environment preparation is complete; formal testing is beginning. mode=' + mode,
              flush=True)

        # --- A. Creating a question is silent and never edits the composer. ---
        select_for_toolbar('#source-1 p', 0, 5)
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="question"]').click()
        wait.until(lambda d: len(items()) == 1)
        first = items()[0]
        quiet = observe('01-question-no-toast')
        assert first['id'] == '1-1' and first['type'] == 'question' and first['turn'] == 1, first
        assert first['sentAt'] is None and first['note'] == '', first
        assert quiet['state']['draft'] == '', quiet['state']['draft']
        assert quiet['state']['occurrences'] == [], quiet['state']['occurrences']
        assert quiet['fixture'].get('focuses', 0) == 0, quiet['fixture']
        assert quiet['fixture']['insertions'] == [], quiet['fixture']['insertions']
        assert quiet['toasts'] == [], quiet['toasts']
        assert '已创建追问' not in quiet['body'], quiet['body']
        assert quiet['chips'] == [] and quiet['dock'] == [] and quiet['editor'] == 0, quiet
        if mode == 'native':
            assert quiet['fixture']['native']['opened'] == 1, quiet['fixture']['native']
            assert quiet['fixture']['native']['dismissed'] == 1, quiet['fixture']['native']

        # --- B. Notes, current-tab order (notes first), collapse, preview, chip x. ---
        note_a = create_note('#source-1 p', 6, 10, 'NOTE_ONE', '02-note-one')
        note_b = create_note('#source-1 p', 11, 16, 'NOTE_TWO', '03-note-two')
        assert note_a['id'] == 'N1-1' and note_a['turn'] == 1, note_a
        assert note_b['id'] == 'N1-2' and note_b['turn'] == 1, note_b
        assert note_a['id'] not in quiet['state']['draft'], note_a
        open_sidebar()
        current = observe('04-current-order')
        assert [g['key'] for g in current['groups']] == ['current:n:1', 'current:q'], \
            current['groups']
        assert [r['id'] for r in current['rows']] == ['N1-1', 'N1-2', '1-1'], current['rows']
        assert current['rows'][0]['type'] == 'note' and current['rows'][-1]['state'] == 'pending'
        note_head = [b for b in driver.find_elements(By.CSS_SELECTOR, '.dshAnnoSbGroupHead')
                     if b.get_attribute('data-dsh-anno-group') == 'current:n:1'][0]
        note_head.click()
        wait.until(lambda d: 'N1-1' not in [x.get_attribute('data-dsh-anno-row')
                                            for x in d.find_elements(By.CSS_SELECTOR,
                                                                     '[data-dsh-anno-row]')])
        note_head = driver.find_element(By.CSS_SELECTOR,
                                        '[data-dsh-anno-group="current:n:1"]')
        note_head.click()
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="N1-1"]')) == 1)

        # Right-click a sidebar row: reader preview, no menu, no source jump.
        row = driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-row="N1-1"]')
        context_click(row)
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 1)
        preview = observe('05-note-right-click-preview')
        assert preview['menu'] == 0, preview['menu']
        assert preview['reader'] == 1, preview['reader']
        assert preview['flash'] == 0, preview['flash']
        assert not driver.find_elements(By.CSS_SELECTOR, '.dshAnnoMenuRow')
        close_reader()
        close_reader_again = observe('06-preview-closed')
        assert close_reader_again['reader'] == 0, close_reader_again
        # The same row opens again; a second right-click on it closes.
        context_click(driver.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-row="N1-1"]'))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 1)
        context_click(driver.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-row="N1-1"]'))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 0)
        toggled = observe('07-preview-toggled')
        assert toggled['menu'] == 0 and toggled['flash'] == 0, toggled

        # A brand-new streaming row is never decorated mid-stream; the
        # settle pass decorates exactly once, on the host's own text nodes. This
        # is the reported misalignment: decorating a row React is still writing
        # leaves the host updating a detached node.
        stream_question = create_question(0, 5, '55-stream-question')
        stream_id = stream_question['id']
        # Real MarkdownText + the plugin's real decoration pass on the host's own
        # nodes: the first chunk ends inside an unclosed bold run, so the host
        # later swaps that Text for a <strong>. Decorating mid-stream is what
        # stranded the update on a detached node in the report.
        first = driver.execute_script(
            'return window.fixtureStreamRow.start(arguments[0], 9, arguments[1], true);',
            'stream-new', '!' + stream_id + '! **开头片段')
        time.sleep(1.0)
        during = driver.execute_script(
            'return window.fixtureStreamRow.state(arguments[0]);', 'stream-new')
        record_extra('56-stream-real-first-chunk', 'stream', during)
        assert during['tags'] == 0, during
        assert during['stamp'] is None, during
        assert during['streaming'], during
        assert during['strongs'] == 0, during
        assert during['text'] == '!' + stream_id + '! **开头片段', during
        # The host keeps writing the same message: the bold run closes.
        driver.execute_script(
            'return window.fixtureStreamRow.update(arguments[0], arguments[1]);',
            'stream-new', '!' + stream_id + '! **开头片段后续。**')
        time.sleep(1.0)
        second = driver.execute_script(
            'return window.fixtureStreamRow.state(arguments[0]);', 'stream-new')
        record_extra('57-stream-real-second-chunk', 'stream', second)
        assert second['tags'] == 0, second
        assert second['strongs'] == 1, second
        assert second['strongText'] == '开头片段后续。', second
        assert second['bareMarkers'] == 0, second
        assert second['text'].count('开头片段') == 1, second
        # Settle: one decoration pass on the finished host DOM.
        driver.execute_script(
            'return window.fixtureStreamRow.settle(arguments[0]);', 'stream-new')
        wait_for_tag('#stream-new', stream_id, 2.5)
        settled_new = driver.execute_script(
            'return window.fixtureStreamRow.state(arguments[0]);', 'stream-new')
        record_extra('58-stream-real-settled', 'stream', settled_new)
        assert settled_new['tags'] == 1, settled_new
        assert settled_new['streaming'] is False, settled_new
        assert settled_new['strongs'] == 1, settled_new
        assert settled_new['strongText'] == '开头片段后续。', settled_new
        assert settled_new['bareMarkers'] == 0, settled_new
        assert settled_new['text'].count('开头片段') == 1, settled_new
        assert settled_new['text'].startswith(stream_id), settled_new
        driver.execute_script('window.fixtureStreamRow.remove(arguments[0]);', 'stream-new')

        # chip x still deletes the record and removes only that token.
        temp = create_question(0, 5, '08-chip-temp')
        set_draft('KEEP !' + temp['id'] + '! TAIL')
        wait.until(lambda d: len(occurrences()) == 1 and len(d.find_elements(
            By.CSS_SELECTOR, '.dshAnnoChipDel')) == 1)
        driver.find_element(By.CSS_SELECTOR, '.dshAnnoChipDel').click()
        wait.until(lambda d: item(temp['id']) is None)
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoChipDel')) == 0)
        removed = observe('09-chip-x')
        assert removed['state']['draft'] == 'KEEP TAIL', removed['state']['draft']
        assert removed['state']['occurrences'] == [], removed['state']['occurrences']
        assert removed['chips'] == [] and removed['dock'] == [], removed

        # --- C. Invalid note index stays plain; a valid note index copies the note. ---
        before_count = len(items())
        set_draft('!N9-9!')
        time.sleep(0.7)
        invalid = observe('10-invalid-note-index')
        assert invalid['state']['draft'] == '!N9-9!', invalid['state']['draft']
        assert invalid['state']['occurrences'] == [], invalid['state']['occurrences']
        assert len(items()) == before_count, items()

        set_draft('!N1-1!')
        wait.until(lambda d: len(occurrences()) == 1 and len(d.find_elements(
            By.CSS_SELECTOR, '[data-composer-chip="annotate"]')) == 1)
        copied = observe('11-note-index-copy')
        copy = pending()[-1]
        assert copy['type'] == 'question' and copy['turn'] == 1, copy
        assert copy['note'] == '' and copy['previousTags'] == [], copy
        assert copied['state']['draft'] == '!' + copy['id'] + '! NOTE_ONE', \
            copied['state']['draft']
        assert copied['chips'] == [{'ref': copy['id'], 'text': copy['id']}], copied['chips']
        assert occurrences()[0]['ref'] == copy['id'], occurrences()
        assert item('N1-1')['note'] == 'NOTE_ONE', item('N1-1')

        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script('return window.fixtureEvidence.sent')) == 1)
        wait.until(lambda d: (item(copy['id']) or {}).get('note') == 'NOTE_ONE')
        sent_note = observe('12-note-copy-sent')
        message = sent_note['fixture']['sent'][0]
        assert message.lstrip().startswith('!' + copy['id'] + '! “'), message
        assert 'NOTE_ONE' in message and 'N1-1' not in message, message
        assert sent_note['fixture']['serialized'][0]['ref'] == copy['id'], \
            sent_note['fixture']['serialized']
        assert item('N1-1')['note'] == 'NOTE_ONE', item('N1-1')
        assert item(copy['id'])['note'] == 'NOTE_ONE', item(copy['id'])

        # The pending question from A stays on its source turn after send.
        q3a = pending()[0]
        assert q3a['id'] == '1-1' and q3a['turn'] == 1, q3a
        q3b = create_question(6, 10, '13-turn1-second')
        assert q3b['turn'] == 1, q3b

        set_draft('!' + q3a['id'] + '! C_A\n!' + q3b['id'] + '! C_B')
        wait.until(lambda d: len(occurrences()) == 2)
        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script('return window.fixtureEvidence.sent')) == 2)
        wait.until(lambda d: (item(q3a['id']) or {}).get('note') == 'C_A' and
                   (item(q3b['id']) or {}).get('note') == 'C_B')

        q4a = create_question(0, 5, '14-turn4-first')
        q4b = create_question(6, 10, '15-turn4-second')
        set_draft('!' + q4a['id'] + '! D_A\n!' + q4b['id'] + '! D_B')
        wait.until(lambda d: len(occurrences()) == 2)
        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script('return window.fixtureEvidence.sent')) == 3)
        wait.until(lambda d: (item(q4a['id']) or {}).get('note') == 'D_A' and
                   (item(q4b['id']) or {}).get('note') == 'D_B')

        # --- D. Ascending history: questions by turn, then by c; notes by turn. ---
        open_sidebar()
        tab('questions')
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + q4b['id'] + '"]')) == 1)
        ordered = observe('16-questions-ascending')
        qgroups = [g for g in ordered['groups'] if g['key'].startswith('questions:')]
        turns = [int(g['key'].split('questions:')[1]) for g in qgroups]
        assert turns == [1], (turns, qgroups)
        assert '第 1 轮回复' in qgroups[0]['text'], qgroups
        group1 = driver.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-group="questions:1"]')
        group1[0].click()
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + q3a['id'] + '"]')) == 0)
        group1 = driver.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-group="questions:1"]')
        group1[0].click()
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + q3b['id'] + '"]')) == 1)
        turn1_rows = [r['id'] for r in ordered['rows'] if r['id'] in (q3a['id'], q3b['id'])]
        assert turn1_rows == [q3a['id'], q3b['id']], turn1_rows

        # Add a second assistant source turn so the notes tab has two groups.
        driver.find_element(By.ID, 'synthetic-reply').click()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '#reply-2')) == 1)
        note_c = create_note('#reply-2', 0, 5, 'NOTE_TURN_TWO', '17-note-turn-two')
        assert note_c['id'] == 'N2-1' and note_c['turn'] == 2, note_c
        tab('notes')
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="N2-1"]')) == 1)
        notes_order = observe('18-notes-ascending')
        ngroups = [g for g in notes_order['groups'] if g['key'].startswith('notes:')]
        nturns = [int(g['key'].split('notes:')[1]) for g in ngroups]
        assert nturns == sorted(nturns) == [1, 2], ngroups
        note_rows = [r['id'] for r in notes_order['rows']]
        assert note_rows == ['N1-1', 'N1-2', 'N2-1'], note_rows

        # --- E. Right-click preview on a sent history row; Esc and re-right-click. ---
        tab('questions')
        sent_row_id = q4b['id']
        row = driver.find_element(By.CSS_SELECTOR,
                                  '[data-dsh-anno-row="' + sent_row_id + '"]')
        context_click(row)
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 1)
        sent_preview = observe('19-sent-right-click-preview')
        assert sent_preview['menu'] == 0 and sent_preview['flash'] == 0, sent_preview
        assert sent_preview['reader'] == 1, sent_preview
        close_reader()
        closed = observe('20-sent-preview-escape')
        assert closed['reader'] == 0, closed
        context_click(driver.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + sent_row_id + '"]'))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 1)
        context_click(driver.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + sent_row_id + '"]'))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader')) == 0)
        toggled_sent = observe('21-sent-preview-toggled')
        assert toggled_sent['menu'] == 0 and toggled_sent['flash'] == 0, toggled_sent
        assert toggled_sent['reader'] == 0, toggled_sent

        # --- F. A dedicated sent question: hover only comment; double-click keeps it. ---
        solo = create_question(17, 23, '22-solo-question')
        set_draft('!' + solo['id'] + '! SOLO_COMMENT')
        wait.until(lambda d: len(occurrences()) == 1)
        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script('return window.fixtureEvidence.sent')) == 4)
        wait.until(lambda d: (item(solo['id']) or {}).get('note') == 'SOLO_COMMENT')
        wait_no_toast()
        move_away()
        hover(mark_for(solo['id']))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 1)
        tip = observe('23-sent-hover-comment-only')
        assert tip['tip'] == '追问 ' + solo['id'] + ' · SOLO_COMMENT', tip['tip']
        assert '整条提问' not in tip['tip'], tip['tip']
        assert '关联提问尚未加载' not in tip['tip'], tip['tip']
        assert tip['tipParts'] == 0, tip['tipParts']
        move_away()
        double_click(mark_for(solo['id']))
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoToast')) == 1)
        kept = observe('24-sent-doubleclick-kept')
        assert item(solo['id']) is not None, kept
        assert any('不能双击删除' in text for text in kept['toasts']), kept['toasts']

        # --- G. Old-number requote creates one new copy under the same source turn. ---
        set_draft('!' + q4b['id'] + '! OLD_REF_COMMENT')
        wait.until(lambda d: len(occurrences()) == 1)
        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script('return window.fixtureEvidence.sent')) == 5)
        wait.until(lambda d: any(i.get('previousTags') == [q4b['id']] and i.get('sentAt')
                                 for i in items()))
        requote = observe('25-old-id-requote')
        requote_copy = next(i for i in items() if i.get('previousTags') == [q4b['id']])
        assert requote_copy['turn'] == 1, requote_copy
        assert requote_copy['anchor'] == item(q4b['id'])['anchor'], requote_copy
        assert requote_copy['note'] == 'OLD_REF_COMMENT', requote_copy
        old_message = requote['fixture']['sent'][4]
        assert old_message.lstrip().startswith('!' + requote_copy['id'] + '! “'), old_message
        assert '（历史批注：!' + q4b['id'] + '!）' in old_message, old_message
        assert item(q4b['id'])['note'] == 'D_B', item(q4b['id'])

        # --- H. Sidebar delete renumbers unsent questions and rewrites tokens. ---
        left = create_question(0, 5, '26-sidebar-left')
        right = create_question(6, 10, '27-sidebar-right')
        assert left['id'] != right['id'], (left, right)
        left_stamp, right_stamp = left['createdAt'], right['createdAt']
        set_draft('KEEP-A !' + left['id'] + '! !' + right['id'] + '! KEEP-B')
        wait.until(lambda d: len(occurrences()) == 2)
        open_sidebar()
        tab('current')
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-sb-del="' + left['id'] + '"]')) == 1)
        driver.find_element(By.CSS_SELECTOR,
                            '[data-dsh-anno-sb-del="' + left['id'] + '"]').click()
        wait.until(lambda d: all(i.get('createdAt') != left_stamp for i in items()))
        after_delete = observe('28-sidebar-delete-renumber')
        survivor = item_by_created(right_stamp)
        assert survivor is not None and survivor['id'] == left['id'], (survivor, left, right)
        assert after_delete['state']['draft'] == \
            'KEEP-A !' + survivor['id'] + '! KEEP-B', after_delete['state']['draft']
        wait.until(lambda d: len(occurrences()) == 1)
        assert occurrences()[0]['ref'] == survivor['id'], occurrences()

        # --- I. Double-click source underline: note deletion + same-turn renumber. ---
        # Use two notes on spans with no overlapping question, so the note mark
        # (not a preferred question mark) is the double-click target.
        extra_one = create_note('#source-1 h2', 0, 9, 'NOTE_HEADING', '29-note-heading')
        extra_two = create_note('#source-1 li', 0, 3, 'NOTE_LIST', '30-note-list')
        assert extra_one['id'] == 'N1-3' and extra_two['id'] == 'N1-4', (extra_one, extra_two)
        wait_no_toast()
        note_a_created = extra_one['createdAt']
        note_b_created = extra_two['createdAt']
        double_click(mark_for(extra_one['id']))
        wait.until(lambda d: all(i.get('createdAt') != note_a_created for i in items()))
        note_deleted = observe('31-note-doubleclick-deleted')
        alive = item_by_created(note_b_created)
        assert alive is not None and alive['id'] == 'N1-3', alive
        assert alive['note'] == 'NOTE_LIST', alive
        assert note_deleted['editor'] == 0, note_deleted['editor']
        assert note_deleted['toasts'] == [], note_deleted['toasts']
        # Single click still opens the note editor.
        wait_no_toast()
        ActionChains(driver).click(mark_for(alive['id'])).perform()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoEditor')) == 1)
        single = observe('32-note-single-click-editor')
        assert single['editor'] == 1, single
        ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoEditor')) == 0)

        # --- J. Double-click an unsent question: delete + token rewrite + renumber. ---
        current_pending = pending()
        assert len(current_pending) == 1, current_pending
        q_survivor = current_pending[0]
        q_new = create_question(0, 5, '31-doubleclick-new')
        set_draft('!' + q_survivor['id'] + '! !' + q_new['id'] + '!')
        wait.until(lambda d: len(occurrences()) == 2)
        victim_stamp = q_survivor['createdAt']
        new_stamp = q_new['createdAt']
        double_click(mark_for(q_survivor['id']))
        wait.until(lambda d: all(i.get('createdAt') != victim_stamp for i in items()))
        wait.until(lambda d: len(occurrences()) == 1)
        q_deleted = observe('32-unsent-question-doubleclick-deleted')
        q_alive = item_by_created(new_stamp)
        assert q_alive is not None and q_alive['id'] == q_survivor['id'], q_alive
        assert q_deleted['state']['draft'] == '!' + q_alive['id'] + '!', \
            q_deleted['state']['draft']
        wait.until(lambda d: [o['ref'] for o in occurrences()] == [q_alive['id']])

        # --- K. Overlapping note + pending question: preferred id wins. ---
        overlap_q = create_question(6, 10, '34-overlap-question')
        overlap = observe('35-overlap-mark')
        shares = [m for m in overlap['marks']
                  if m['tags'] and 'N1-1' in m['tags'].split() and
                  overlap_q['id'] in m['tags'].split()]
        assert shares, overlap['marks']
        assert shares[0]['id'] == overlap_q['id'], shares
        overlap_stamp = overlap_q['createdAt']
        double_click(mark_for(overlap_q['id']))
        wait.until(lambda d: all(i.get('createdAt') != overlap_stamp for i in items()))
        overlap_deleted = observe('36-overlap-question-deleted')
        note_alive = item('N1-1')
        assert note_alive is not None and note_alive['note'] == 'NOTE_ONE', note_alive
        assert sorted(i['id'] for i in overlap_deleted['state']['store']['items']
                      if i['type'] == 'note') == ['N1-1', 'N1-2', 'N1-3', 'N2-1'], \
            overlap_deleted

        # A single click on a pending question still shows its hint and keeps it.
        wait_no_toast()
        pending_mark = mark_for(q_alive['id'])
        ActionChains(driver).click(pending_mark).perform()
        wait.until(lambda d: any('在输入框输入' in text for text in
                                 [x.text for x in d.find_elements(
                                     By.CSS_SELECTOR, '.dshAnnoToast')]))
        pending_hint = observe('37-pending-single-click-hint')
        assert item(q_alive['id']) is not None, pending_hint
        pending_geom = record_toast_geometry('38-pending-toast-geometry', pending_mark)
        assert_toast_geometry(pending_geom['toastGeometry'], 'pending')
        # Scrolling the transcript must move the anchored bubble with its mark.
        driver.execute_script(
            'document.getElementById("transcript").scrollTop += 60;')
        time.sleep(0.12)
        follow = record_toast_geometry('39-pending-toast-scroll-follow', pending_mark)
        follow_geom = follow['toastGeometry']
        assert_toast_geometry(follow_geom, 'pending-scroll')
        before_gap = pending_geom['toastGeometry']['markRect']['top'] - \
            pending_geom['toastGeometry']['toastRect']['bottom']
        after_gap = follow_geom['markRect']['top'] - follow_geom['toastRect']['bottom']
        assert abs(before_gap - after_gap) <= 2, (before_gap, after_gap)
        moved = abs(follow_geom['markRect']['top'] -
                    pending_geom['toastGeometry']['markRect']['top'])
        assert moved > 20, (moved, pending_geom['toastGeometry'], follow_geom)
        driver.execute_script(
            'document.getElementById("transcript").scrollTop -= 60;')
        time.sleep(0.1)
        wait_no_toast()

        # Double-clicking a sent question shows the same anchored refusal hint.
        move_away()
        solo_mark = mark_for(solo['id'])
        double_click(solo_mark)
        wait.until(lambda d: any('不能双击删除' in text for text in
                                 [x.text for x in d.find_elements(
                                     By.CSS_SELECTOR, '.dshAnnoToast')]))
        sent_toast = record_toast_geometry('40-sent-toast-geometry', solo_mark)
        assert_toast_geometry(sent_toast['toastGeometry'], 'sent')
        assert '不能双击删除' in sent_toast['toastGeometry']['text'], sent_toast
        assert item(solo['id']) is not None, sent_toast
        wait_no_toast()

        # --- L. One annotation across several inline elements: one union bubble. ---
        markdown_p = driver.execute_script(
            'return [...document.querySelectorAll("#source-1 p")]'
            '.find(p=>p.textContent.includes("粗体"));')
        assert markdown_p is not None, 'markdown paragraph missing'
        before = {i['id'] for i in items()}
        select_element_for_toolbar(markdown_p, 0, 19)
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="question"]').click()
        wait.until(lambda d: len(items()) == len(before) + 1)
        multi_q = [i for i in items() if i['id'] not in before][0]
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoMark')) > 0)
        multi = multiseg_info(multi_q['id'])
        assert multi['count'] >= 2, multi
        multi_state = record_extra('41-multiseg-marks', 'multiSeg', multi)
        assert multi_state['multiSeg']['count'] >= 2, multi_state['multiSeg']

        move_away()
        segments = driver.find_elements(
            By.CSS_SELECTOR,
            '#source-1 .dshAnnoMark[data-dsh-anno-cluster="' +
            multi['cluster'].replace('"', '\\"') + '"]')
        assert len(segments) >= 2, len(segments)
        hover(segments[0])
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 1)
        first_tip = record_extra('42-multiseg-tip-first', 'tipGeometry',
                                 tip_geometry(multi['cluster']))
        expected_tip = '追问 ' + multi_q['id'] + ' · 待发送'
        assert first_tip['tips'] == 1 and first_tip['tip'] == expected_tip, first_tip
        geom = first_tip['tipGeometry']
        assert geom['tip'] and geom['above'], geom
        assert geom['tipRect']['bottom'] <= geom['union']['top'] + 0.5, geom
        assert geom['centerError'] < 8, geom
        assert not geom['intersectsComposer'] and geom['inViewport'], geom
        driver.execute_script(
            'window.__firstTip = document.querySelector(".dshAnnoTip");')
        hover(segments[-1])
        time.sleep(0.4)
        second_tip = record_extra('43-multiseg-tip-second', 'tipGeometry',
                                  tip_geometry(multi['cluster']))
        assert second_tip['tips'] == 1 and second_tip['sameTip'], second_tip
        assert second_tip['tip'] == expected_tip, second_tip
        geom2 = second_tip['tipGeometry']
        assert geom2['tip'] and geom2['above'], geom2
        assert abs(geom2['tipRect']['top'] - geom['tipRect']['top']) <= 1, (geom, geom2)
        assert abs(geom2['tipRect']['left'] - geom['tipRect']['left']) <= 1, (geom, geom2)
        assert geom2['centerError'] < 8, geom2
        assert not geom2['intersectsComposer'] and geom2['inViewport'], geom2
        move_away()

        # --- M. Reply-tag self-heal (lost in an assistant row). ---
        reply_id = solo['id']
        driver.execute_script(
            'const row=document.querySelector("#reply-2");'
            'row.textContent=arguments[0];', 'HEAL_TEXT !' + reply_id + '! tail')
        wait_for_tag('#reply-2', reply_id, 8)
        baseline = record_extra('44-reply-tag-baseline', 'heal',
                                heal_state('#reply-2', reply_id))
        assert baseline['heal']['tagCount'] == 1, baseline

        # A. The host restores the token as two adjacent text nodes (`!5` + `-1!`).
        # SPLIT_WIPE returns the post-wipe state from the same execute_script as
        # the removal; never measure it again in a second call (tick race).
        lost = split_wipe('#reply-2', reply_id)
        assert lost['ok'] and lost['tags'] == 0 and lost['tagCount'] == 0, lost
        broken = record_extra('45-split-wipe', 'heal', {
            'tagCount': lost['tagCount'],
            'tags': lost['tagIds'],
            'text': lost['text'],
            'streaming': lost['streaming'],
            'tagText': lost['tagText']})
        assert broken['heal']['tagCount'] == 0, broken
        split_started = time.monotonic()
        wait_for_tag('#reply-2', reply_id, 1.5)
        split_elapsed = time.monotonic() - split_started
        split_healed = record_extra('46-split-healed', 'heal',
                                    heal_state('#reply-2', reply_id))
        split_healed['splitSeconds'] = round(split_elapsed, 3)
        save_observations()
        assert split_elapsed <= 1.5, split_elapsed
        assert split_healed['heal']['tagCount'] == 1, split_healed
        assert '!' not in split_healed['heal']['text'], split_healed
        restored = driver.find_element(
            By.CSS_SELECTOR,
            '#reply-2 span.dshAnnoReplyTag[data-dsh-anno-reply="' + reply_id + '"]')
        driver.execute_script('arguments[0].scrollIntoView({block:"center"});', restored)
        time.sleep(0.15)
        restored = driver.find_element(
            By.CSS_SELECTOR,
            '#reply-2 span.dshAnnoReplyTag[data-dsh-anno-reply="' + reply_id + '"]')
        ActionChains(driver).click(restored).perform()
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '#source-1 .dshAnnoFlash')) > 0)
        assert tag_count('#reply-2', reply_id) == 1

        # B. Streaming -> settled transition, with the tag silently lost.
        driver.execute_script(
            'document.querySelector("#reply-2").setAttribute("data-streaming", "");')
        wait.until(lambda d: d.execute_script(
            'return !!document.querySelector("#reply-2[data-streaming]");'))
        time.sleep(0.4)
        streaming_on = heal_state('#reply-2', reply_id)
        assert streaming_on['streaming'] and streaming_on['tagCount'] == 1, streaming_on
        driver.execute_script(
            'document.querySelector("#reply-2").removeAttribute("data-streaming");')
        # The settled wipe and its post-wipe measurement are one round-trip.
        settled = solid_wipe('#reply-2', reply_id)
        assert settled['ok'] and settled['tags'] == 0 and settled['tagCount'] == 0, settled
        settle_wiped = record_extra('47-settle-wipe', 'heal', {
            'tagCount': settled['tagCount'],
            'tags': settled['tagIds'],
            'text': settled['text'],
            'streaming': settled['streaming'],
            'tagText': settled['tagText']})
        assert settle_wiped['heal']['tagCount'] == 0, settle_wiped
        settle_started = time.monotonic()
        wait_for_tag('#reply-2', reply_id, 1.5)
        settle_elapsed = time.monotonic() - settle_started
        settle_healed = record_extra('48-settle-healed', 'heal',
                                     heal_state('#reply-2', reply_id))
        settle_healed['settleSeconds'] = round(settle_elapsed, 3)
        save_observations()
        assert settle_elapsed <= 1.5, settle_elapsed
        assert settle_healed['heal']['tagCount'] == 1, settle_healed
        assert not settle_healed['heal']['streaming'], settle_healed

        # C. No observer-visible mutation: only characterData inside our own span.
        driver.execute_script('''
const transcript = document.getElementById('transcript');
for (let i = 0; i < 3; i++) {
  const row = document.createElement('div');
  row.dataset.chatFlowKind = 'assistant-step';
  row.dataset.chatNodeKey = 'heal-extra-' + i;
  row.dataset.chatTurn = '9';
  row.textContent = 'HEAL_EXTRA_' + i + ' plain text';
  transcript.append(row);
}''')
        wait.until(lambda d: d.execute_script(
            'return [...document.querySelectorAll("#transcript [data-chat-node-key]")]'
            '.filter(r=>r.getAttribute("data-chat-node-key").startsWith("heal-extra-"))'
            '.every(r=>r.hasAttribute("data-dsh-anno-stamp"));'))
        time.sleep(0.8)
        # Corrupt the tag text and read it back atomically: the plugin must not
        # observe a characterData edit inside its own span, and a second call
        # would race the tick that eventually heals it.
        edited = record_extra('49-unobservable-edit', 'heal',
                              driver.execute_script(UNOBSERVABLE_EDIT, '#reply-2',
                                                    reply_id))
        assert edited['heal']['ok'], edited
        assert edited['heal']['tagText'] and \
            edited['heal']['tagText'].startswith('!'), edited
        safety_started = time.monotonic()
        WebDriverWait(driver, 6).until(lambda d: (
            tag_count('#reply-2', reply_id) == 1 and
            not str(d.execute_script(
                'const t=document.querySelector("#reply-2 span.dshAnnoReplyTag");'
                'return t ? t.textContent : "";')).startswith('!')))
        safety_elapsed = time.monotonic() - safety_started
        safety_healed = record_extra('50-safety-healed', 'heal',
                                     heal_state('#reply-2', reply_id))
        safety_healed['safetySeconds'] = round(safety_elapsed, 3)
        save_observations()
        assert safety_elapsed <= 5.0, safety_elapsed
        assert safety_healed['heal']['tagCount'] == 1, safety_healed
        assert safety_healed['heal']['tagText'] == reply_id, safety_healed

        # --- O. Dispose removes overlays/listeners and leaves no network errors. ---
        move_away()
        driver.find_element(By.ID, 'dispose').click()
        disposed = observe('51-disposed')
        assert disposed['fixture']['disposed'], disposed
        assert disposed['dock'] == [] and disposed['reader'] == 0, disposed
        assert disposed['fixture']['errors'] == [], disposed['fixture']['errors']
        assert disposed['fixture']['networkAttempts'] == [], disposed['fixture']['networkAttempts']
        assert len(disposed['fixture']['contractRejected']) == 2, \
            disposed['fixture']['contractRejected']
        assert all(i['applied'] for i in disposed['fixture']['insertions']), \
            disposed['fixture']['insertions']
        assert disposed['fixture']['shortcut']['registered'] == 1, disposed['fixture']['shortcut']
        assert not driver.find_elements(By.CSS_SELECTOR, '[data-dsh-anno-sidebar]')
        assert not driver.find_elements(By.CSS_SELECTOR, '.dshAnnoMark')
        print(json.dumps({'result': 'PASS', 'mode': mode, 'states': len(observations),
                          'sent': len(disposed['fixture']['sent']),
                          'splitHealSeconds': split_healed['splitSeconds'],
                          'settleHealSeconds': settle_healed['settleSeconds'],
                          'safetyHealSeconds': safety_healed['safetySeconds']},
                         ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise
