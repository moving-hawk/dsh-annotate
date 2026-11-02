#!/usr/bin/env python3
"""v0.17.3 sent user message Markdown rendering: synthetic-host black-box suite.

The host renders a sent user message as a plain inline text node inside
`div[data-message-bubble]`; the plugin hides that bubble (keeping it as the
authoritative plain text for detectSent/references) and mounts the official
MarkdownText into a sibling `div.dshAnnoRich` from the chat snapshot's raw text.
This suite proves, against the real fixture DOM:

1. a plain Markdown message renders inline math, display math, bold, inline
   code, a fenced code block and keeps soft line breaks;
2. a plain-text message renders without losing or duplicating one character;
3. a referenced `!n-m!` message keeps a visible, clickable reference tag, the
   hover tooltip still shows only the comment and renders its math, and the
   history sidebar renders quote/note on demand (plain prose stays plain);
4. a host bubble remount / row rebuild heals the container (and the reference
   tag) within 2s, with exactly one container per sent row and a stable element
   identity across >=3s of ticks;
5. a user row without a snapshot node stays the host's plain text;
6. `?nomarkdown=1` (fixture boot switch) degrades to `.dshAnnoRichFallback`
   plain text with no console errors;
7. dispose removes every container and restores the host bubbles.

Evidence: .screenshots/refactor/evidence/user-markdown.json
Screenshots: .screenshots/refactor/user-markdown-0*.png
"""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from selenium.common.exceptions import (TimeoutException,
                                        MoveTargetOutOfBoundsException)
import json
import time
import traceback

URL = 'http://127.0.0.1:38173/fixture/app.html'
EVIDENCE = ROOT / 'evidence' / 'user-markdown.json'

MARKDOWN_RAW = (
    'M1 行内 $E=mc^2$ 与 **粗体** 和 `inline` 代码\n'
    '第二行 soft line\n'
    '$$\n'
    '\\int_0^1 x^2\\,dx\n'
    '$$\n'
    '```js\n'
    'function square(x) {\n'
    '  return x * x + 1;\n'
    '}\n'
    '```\n'
    '结尾段落 END.')
PLAIN_RAW = '纯文本消息 no markdown: 只有中文与 plain words。'
COMMENT_RICH = 'COMMENT 含 $\\frac{1}{2}$ 与 **粗体**'
COMMENT_PLAIN = 'PLAIN_COMMENT'
EXPECTED_CODE = 'function square(x) {\n  return x * x + 1;\n}'

checks = []
observations = []
screenshots = []
state = {'version': '', 'browser': ''}


def write_evidence(result, error=None):
    payload = {
        'suite': 'refactor-gui-user-markdown.py',
        'result': result,
        'version': state['version'],
        'browser': state['browser'],
        'fixture': 'synthetic host; no DSH server, no real session, no RPC',
        'screenshots': screenshots,
        'checks': checks,
        'states': observations,
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
    }
    if error:
        payload['error'] = error
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps(payload, ensure_ascii=False, indent=2))


def check(name, condition, detail=None):
    entry = {'name': name, 'ok': bool(condition)}
    if detail is not None:
        entry['detail'] = detail
    checks.append(entry)
    if not condition:
        raise AssertionError(json.dumps(entry, ensure_ascii=False))


OBSERVE = r'''
const rows=[...document.querySelectorAll('#transcript [data-chat-flow-kind="user"][data-chat-node-key]')].map(row=>{
  const bubble=row.querySelector('[data-message-bubble]');
  const rich=row.querySelector('.dshAnnoRich');
  return {
    key:row.getAttribute('data-chat-node-key'),
    turn:row.getAttribute('data-chat-turn'),
    richRowAttr:row.getAttribute('data-dsh-anno-rich-row'),
    richCount:row.querySelectorAll('.dshAnnoRich').length,
    bubbles:row.querySelectorAll('[data-message-bubble]').length,
    bubble:bubble?{display:getComputedStyle(bubble).display,
      hidden:bubble.hasAttribute('data-dsh-anno-rich-hidden'),
      rects:bubble.getClientRects().length,text:bubble.textContent}:null,
    rich:rich?{cls:rich.className,for:rich.getAttribute('data-dsh-anno-rich-for'),
      textSource:rich.hasAttribute('data-text-interaction-source'),
      annotate:rich.hasAttribute('data-dsh-annotate'),
      fallback:rich.classList.contains('dshAnnoRichFallback'),
      prevIsBubble:rich.previousElementSibling===bubble,
      sameParent:!!bubble&&rich.parentElement===bubble.parentElement,
      visible:rich.getClientRects().length>0,
      katex:rich.querySelectorAll('.katex').length,
      katexDisplay:rich.querySelectorAll('.katex-display').length,
      strong:[...rich.querySelectorAll('strong')].map(e=>e.textContent),
      inlineCodes:[...rich.querySelectorAll('code')].filter(c=>!c.closest('pre')).map(c=>c.textContent),
      preCodes:[...rich.querySelectorAll('pre code')].map(c=>c.textContent),
      brs:rich.querySelectorAll('br').length,
      variant:[...rich.querySelectorAll('[data-markdown-variant]')].map(e=>e.getAttribute('data-markdown-variant')),
      text:rich.textContent,inner:rich.innerText}:null,
    tags:[...row.querySelectorAll('[data-dsh-anno-user-tag]')].map(t=>({
      id:t.getAttribute('data-dsh-anno-user-tag'),
      tagAttr:t.getAttribute('data-dsh-anno-tag'),
      visible:t.getClientRects().length>0,
      cls:t.className}))
  };
});
const tip=document.querySelector('.dshAnnoTip');
const sideRows=[...document.querySelectorAll('[data-dsh-anno-row]')].map(r=>({
  id:r.getAttribute('data-dsh-anno-row'),type:r.getAttribute('data-dsh-anno-type'),
  quote:r.querySelector('.dshAnnoSbItemQuote')?{
    cls:r.querySelector('.dshAnnoSbItemQuote').className,
    katex:r.querySelectorAll('.dshAnnoSbItemQuote .katex').length,
    variant:r.querySelectorAll('.dshAnnoSbItemQuote [data-markdown-variant]').length}:null,
  note:r.querySelector('.dshAnnoSbItemNote')?{
    cls:r.querySelector('.dshAnnoSbItemNote').className,
    text:r.querySelector('.dshAnnoSbItemNote').textContent,
    katex:r.querySelectorAll('.dshAnnoSbItemNote .katex').length,
    variant:r.querySelectorAll('.dshAnnoSbItemNote [data-markdown-variant]').length}:null}));
return {
  status:document.getElementById('status').textContent,
  version:document.documentElement.dataset.dshAnnotateVersion||'',
  fixture:window.fixtureEvidence,
  store:window.fixtureState().store,
  draft:window.fixtureState().draft,
  occurrences:window.fixtureState().occurrences,
  userRows:rows,
  richAll:document.querySelectorAll('.dshAnnoRich').length,
  richRows:document.querySelectorAll('[data-dsh-anno-rich-row]').length,
  hiddenBubbles:document.querySelectorAll('[data-dsh-anno-rich-hidden]').length,
  userTags:document.querySelectorAll('#transcript [data-dsh-anno-user-tag]').length,
  visibleUserTags:[...document.querySelectorAll('#transcript [data-dsh-anno-user-tag]')]
      .filter(t=>t.getClientRects().length>0).length,
  marks:document.querySelectorAll('#source-1 .dshAnnoMark').length,
  flash:document.querySelectorAll('.dshAnnoFlash').length,
  readers:document.querySelectorAll('.dshAnnoReader').length,
  menu:document.querySelectorAll('.dshAnnoMenu').length,
  tip:tip?{text:tip.innerText,katex:tip.querySelectorAll('.katex').length,
    rich:tip.querySelectorAll('[data-dsh-anno-tip-rich]').length,
    variant:tip.querySelectorAll('[data-markdown-variant]').length}:null,
  tabs:[...document.querySelectorAll('.dshAnnoSbTab')].length,
  sidebarRows:sideRows,
  body:document.body.innerText
};'''

ROW_INFO = r'''
const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'+
  '[data-chat-node-key="'+arguments[0]+'"]');
if(!row) return null;
const bubble=row.querySelector('[data-message-bubble]');
const rich=row.querySelector('.dshAnnoRich');
return {key:row.getAttribute('data-chat-node-key'),turn:row.getAttribute('data-chat-turn'),
 richRowAttr:row.getAttribute('data-dsh-anno-rich-row'),
 richCount:row.querySelectorAll('.dshAnnoRich').length,
 bubbles:row.querySelectorAll('[data-message-bubble]').length,
 bubble:bubble?{display:getComputedStyle(bubble).display,
   hidden:bubble.hasAttribute('data-dsh-anno-rich-hidden'),
   rects:bubble.getClientRects().length,text:bubble.textContent}:null,
 rich:rich?{cls:rich.className,for:rich.getAttribute('data-dsh-anno-rich-for'),
   textSource:rich.hasAttribute('data-text-interaction-source'),
   annotate:rich.hasAttribute('data-dsh-annotate'),
   fallback:rich.classList.contains('dshAnnoRichFallback'),
   prevIsBubble:rich.previousElementSibling===bubble,
   sameParent:!!bubble&&rich.parentElement===bubble.parentElement,
   visible:rich.getClientRects().length>0,
   katex:rich.querySelectorAll('.katex').length,
   katexDisplay:rich.querySelectorAll('.katex-display').length,
   strong:[...rich.querySelectorAll('strong')].map(e=>e.textContent),
   inlineCodes:[...rich.querySelectorAll('code')].filter(c=>!c.closest('pre')).map(c=>c.textContent),
   preCodes:[...rich.querySelectorAll('pre code')].map(c=>c.textContent),
   brs:rich.querySelectorAll('br').length,
   variant:[...rich.querySelectorAll('[data-markdown-variant]')].map(e=>e.getAttribute('data-markdown-variant')),
   text:rich.textContent,inner:rich.innerText}:null,
 tags:[...row.querySelectorAll('[data-dsh-anno-user-tag]')].map(t=>({
   id:t.getAttribute('data-dsh-anno-user-tag'),
   tagAttr:t.getAttribute('data-dsh-anno-tag'),
   visible:t.getClientRects().length>0,cls:t.className}))};'''

RICH_READY = r'''
const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'+
  '[data-chat-node-key="'+arguments[0]+'"]');
if(!row) return false;
const rich=row.querySelector('.dshAnnoRich');
if(!rich) return false;
if(row.querySelectorAll('.dshAnnoRich').length!==1) return false;
if(arguments[1].indexOf('katex')>=0&&rich.querySelectorAll('.katex').length<2) return false;
if(arguments[1].indexOf('tag')>=0&&rich.querySelectorAll('[data-dsh-anno-user-tag]').length<1)
  return false;
return true;'''

GEOMETRY = r'''
const el=arguments[0],start=arguments[1],end=arguments[2];
const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>
  n.parentElement.closest('.dshAnnoTag')||n.parentElement.closest('.dshAnnoUserTag')?
  NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
const nodes=[];let n;while(n=walker.nextNode())nodes.push(n);
function point(index){let offset=index;for(const node of nodes){
  if(offset<=node.length){const r=document.createRange();
    r.setStart(node,Math.min(offset,node.length));r.setEnd(node,Math.min(offset+1,node.length));
    const b=r.getBoundingClientRect();return{x:b.x,y:b.y+b.height/2};}
  offset-=node.length;}throw new Error('geometry offset out of bounds');}
return{start:point(start),end:point(end)};'''

STABLE_SAMPLE = r'''
const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'+
  '[data-chat-node-key="user-2"]');
const rich=row&&row.querySelector('.dshAnnoRich');
const probe=arguments[1]?window.__richProbe2:window.__richProbe;
return {same:rich===probe,
 probe:!!(rich&&rich.hasAttribute(arguments[0])),
 rowRich:row?row.querySelectorAll('.dshAnnoRich').length:-1,
 page:document.querySelectorAll('.dshAnnoRich').length};'''


def run_suite(driver, wait):
    def js(script, *args):
        return driver.execute_script(script, *args)

    def observe(name, screenshot=False, extra=None):
        data = js(OBSERVE)
        data['name'] = name
        if screenshot:
            path = ROOT / (name + '.png')
            driver.save_screenshot(str(path))
            data['screenshot'] = str(path)
            screenshots.append('.screenshots/refactor/' + name + '.png')
        if extra:
            data['extra'] = extra
        observations.append(data)
        write_evidence('PASS')
        if data.get('version'):
            state['version'] = data['version']
        return data

    def row_info(key):
        return js(ROW_INFO, key)

    def items():
        return js('return window.fixtureState().store.items;')

    def item(anno_id):
        for entry in items():
            if entry.get('id') == anno_id:
                return entry
        return None

    def set_draft(text):
        js('const box=document.getElementById("draft");box.value=arguments[0];'
           'box.dispatchEvent(new Event("input",{bubbles:true}));', text)

    def send(message_count):
        driver.find_element(By.ID, 'send').click()
        wait.until(lambda d: len(d.execute_script(
            'return window.fixtureEvidence.sent')) == message_count)

    def rich_wait(key, require=('katex',), timeout=8):
        WebDriverWait(driver, timeout).until(
            lambda d: d.execute_script(RICH_READY, key, list(require)) is True)

    def scroll_into_view(element):
        js('arguments[0].scrollIntoView({block:"center"});', element)
        time.sleep(0.3)

    def wait_fonts_ready():
        wait.until(lambda d: d.execute_script(
            'return document.fonts.status') == 'loaded')
        time.sleep(0.3)

    def select(element, start, end):
        scroll_into_view(element)
        points = js(GEOMETRY, element, start, end)
        actions = ActionChains(driver)
        actions.w3c_actions.pointer_action.move_to_location(
            round(points['start']['x']), round(points['start']['y']))
        actions.click_and_hold()
        actions.w3c_actions.pointer_action.move_to_location(
            round(points['end']['x']), round(points['end']['y']))
        actions.release().perform()

    def select_element_for_toolbar(element, start, end):
        for _ in range(4):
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
        raise AssertionError('toolbar never opened for the requested selection')

    def create_question(element, start, end):
        before = {entry['id'] for entry in items()}
        select_element_for_toolbar(element, start, end)
        driver.find_element(
            By.CSS_SELECTOR, '[data-dsh-anno-action="question"]').click()
        wait.until(lambda d: len(items()) == len(before) + 1)
        fresh = [entry for entry in items() if entry['id'] not in before]
        assert len(fresh) == 1, fresh
        return fresh[0]

    def move_away():
        ActionChains(driver).move_to_element(
            driver.find_element(By.TAG_NAME, 'h1')).click().perform()
        time.sleep(0.25)

    def hover(element):
        scroll_into_view(element)
        ActionChains(driver).move_to_element(element).perform()

    def hide_tip():
        move_away()
        WebDriverWait(driver, 5).until(
            lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 0)

    def source_mark(anno_id):
        return driver.find_element(
            By.CSS_SELECTOR,
            '#source-1 .dshAnnoMark[data-dsh-anno-tags~="' + anno_id + '"]')

    def click_real(selector):
        # Scroll the target into the transcript scrollport first: a transcript
        # row that grew after a remount can sit below the viewport, and W3C
        # actions refuse out-of-viewport targets.
        last = None
        for _ in range(4):
            scroll_into_view(driver.find_element(By.CSS_SELECTOR, selector))
            try:
                ActionChains(driver).click(
                    driver.find_element(By.CSS_SELECTOR, selector)).perform()
                return
            except MoveTargetOutOfBoundsException as error:
                last = error
                time.sleep(0.3)
        raise last

    # v0.17.3 question quote blocks. The contract is selector-based:
    # .dshAnnoQuoteBlock[data-dsh-anno-quote] with a weakened
    # [data-dsh-anno-quote-origin] and a normal [data-dsh-anno-quote-note].
    QUOTE_DUMP_DEF = r'''
window.__quoteDump = function(rich){
  if(!rich) return null;
  const probe=document.createElement('span');
  probe.style.cssText='position:fixed;left:-9999px;color:var(--dsw-alias-label-secondary, #aaa)';
  document.body.appendChild(probe);
  const weakColor=getComputedStyle(probe).color;
  probe.remove();
  const rect=(el)=>{const r=el.getBoundingClientRect();
    return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,
      width:r.width,height:r.height};};
  const blocks=[...rich.querySelectorAll('[data-dsh-anno-quote]')].map(b=>{
    const origin=b.querySelector('[data-dsh-anno-quote-origin]');
    const note=b.querySelector('[data-dsh-anno-quote-note]');
    return {id:b.getAttribute('data-dsh-anno-quote'),cls:b.className,
      childCount:b.children.length,rect:rect(b),
      borderLeftWidth:parseFloat(getComputedStyle(b).borderLeftWidth)||0,
      paddingLeft:parseFloat(getComputedStyle(b).paddingLeft)||0,
      origin:origin?{cls:origin.className,text:origin.textContent,
        inner:origin.innerText,
        color:getComputedStyle(origin).color,
        textColor:(()=>{const el=origin.querySelector('p, div');
          return el?getComputedStyle(el).color:null;})(),
        paddingLeft:parseFloat(getComputedStyle(origin).paddingLeft)||0,
        rect:rect(origin),katex:origin.querySelectorAll('.katex').length,
        mdCode:origin.querySelectorAll('.md-code-block').length,
        pre:origin.querySelectorAll('pre').length,
        codes:[...origin.querySelectorAll('pre code')].map(c=>c.textContent),
        tags:[...origin.querySelectorAll('[data-dsh-anno-user-tag]')].map(t=>({
          id:t.getAttribute('data-dsh-anno-user-tag'),
          tagAttr:t.getAttribute('data-dsh-anno-tag'),
          visible:t.getClientRects().length>0,cls:t.className}))}:null,
      note:note?{cls:note.className,text:note.textContent,
        color:getComputedStyle(note).color,
        textColor:(()=>{const el=note.querySelector('p, div');
          return el?getComputedStyle(el).color:null;})(),
        paddingLeft:parseFloat(getComputedStyle(note).paddingLeft)||0,
        rect:rect(note),katex:note.querySelectorAll('.katex').length,
        mdCode:note.querySelectorAll('.md-code-block').length}:null};
  });
  const tagCount=rich.querySelectorAll('[data-dsh-anno-quote-note]').length;
  return {weakColor:weakColor,blocks:blocks,quoteCount:blocks.length,
    noteCount:tagCount,
    parts:[...rich.querySelectorAll('[data-dsh-anno-rich-part]')].map(p=>({
      text:p.textContent,cls:p.className})),
    directChildren:[...rich.children].map(c=>({
      tag:c.tagName.toLowerCase(),cls:c.className,
      quote:c.hasAttribute('data-dsh-anno-quote'),
      part:c.hasAttribute('data-dsh-anno-rich-part')})),
    text:rich.textContent};
};
'''

    def quote_helper():
        js(QUOTE_DUMP_DEF)
        return True

    def quote_dump(row_key):
        row = js('return document.querySelector(\'#transcript '
                 '[data-chat-flow-kind="user"][data-chat-node-key="' +
                 row_key + '"]\');')
        return js('return window.__quoteDump('
                  'arguments[0].querySelector(".dshAnnoRich"));', row)

    def check_quote_block(dump, anno_id, label, expect_note=True,
                          expect_katex_origin=0, expect_code=False):
        """Shared v0.17.3 quote-block invariants for one block in a message."""
        block = None
        for entry in (dump or {}).get('blocks', []):
            if entry['id'] == anno_id:
                block = entry
                break
        check('quote %s: block for %s exists' % (label, anno_id),
              block is not None, {'blocks': [e['id'] for e in
                                            (dump or {}).get('blocks', [])]})
        origin = block['origin']
        note = block['note']
        check('quote %s: origin and comment children present' % label,
              origin is not None and (note is not None if expect_note
                                      else note is None),
              {'origin': origin is not None, 'note': note is not None,
               'childCount': block['childCount']})
        check('quote %s: block has exactly the origin+comment children' % label,
              block['childCount'] == (2 if expect_note else 1),
              block['childCount'])
        check('quote %s: wrapped by a left border/padding' % label,
              block['borderLeftWidth'] > 0 and block['paddingLeft'] > 0,
              {'borderLeftWidth': block['borderLeftWidth'],
               'paddingLeft': block['paddingLeft']})
        check('quote %s: left rule spans origin and comment' % label,
              block['rect']['top'] <= origin['rect']['top'] + 0.5 and
              block['rect']['bottom'] >= note['rect']['bottom'] - 0.5
              if expect_note else
              block['rect']['top'] <= origin['rect']['top'] + 0.5 and
              block['rect']['bottom'] >= origin['rect']['bottom'] - 0.5,
              {'block': block['rect'], 'origin': origin['rect'],
               'note': note['rect'] if note else None})
        check('quote %s: origin uses the weakened label colour' % label,
              origin is not None and origin['color'] == dump['weakColor'],
              {'origin': origin['color'] if origin else None,
               'weak': dump['weakColor']})
        check('quote %s: visible origin text uses the weakened colour' % label,
              origin is not None and origin['textColor'] is not None and
              origin['textColor'] == dump['weakColor'],
              {'textColor': origin['textColor'] if origin else None,
               'weak': dump['weakColor']})
        if expect_note:
            check('quote %s: comment keeps the normal text colour' % label,
                  note is not None and note['color'] != origin['color'], note)
            check('quote %s: visible comment text keeps the normal colour' % label,
                  note is not None and note['textColor'] is not None and
                  note['textColor'] == note['color'] and
                  note['textColor'] != dump['weakColor'],
                  {'textColor': note['textColor'] if note else None,
                   'noteColor': note['color'] if note else None,
                   'weak': dump['weakColor']})
            check('quote %s: origin and comment left edges align' % label,
                  note is not None and
                  abs(origin['rect']['left'] - note['rect']['left']) < 1,
                  {'originLeft': origin['rect']['left'],
                   'noteLeft': note['rect']['left']})
            check('quote %s: origin and comment share padding-left' % label,
                  abs(origin['paddingLeft'] - note['paddingLeft']) < 0.5,
                  {'origin': origin['paddingLeft'],
                   'note': note['paddingLeft']})
            check('quote %s: comment has no marker prefix' % label,
                  note is not None and not note['text'].lstrip().startswith(
                      ('—', '-', '>', '|')), note['text'] if note else None)
        if expect_katex_origin:
            check('quote %s: quote math rendered in origin' % label,
                  origin is not None and origin['katex'] >= 1,
                  origin['katex'] if origin else None)
        if expect_code:
            check('quote %s: multi-line quote keeps its code text' % label,
                  origin is not None and
                  'function square(x)' in origin['text'] and
                  'const b = 2;' in origin['text'],
                  origin['text'] if origin else None)
            check('quote %s: multi-line quote keeps its line breaks' % label,
                  origin is not None and '\n' in origin['inner'],
                  origin['inner'] if origin else None)
        return block

    # ---------------------------------------------------------------- phase 0
    driver.get(URL)
    wait.until(lambda d: d.find_element(By.ID, 'status').text.startswith(
        ('READY', 'FAILED')))
    ready = observe('user-markdown-00-ready')
    state['browser'] = js('return navigator.userAgent;')
    initial = js('''return {rows:document.querySelectorAll(
  '#transcript [data-chat-flow-kind="user"]').length,
 rich:document.querySelectorAll('.dshAnnoRich').length,
 errors:window.fixtureEvidence.errors,violations:window.fixtureEvidence.violations,
 network:window.fixtureEvidence.networkAttempts,sent:window.fixtureEvidence.sent.length};''')
    check('ready v0.17.3', 'READY v0.17.3' in ready['status'], ready['status'])
    check('version 0.17.3', ready['version'] == '0.17.3', ready['version'])
    check('initial fixture clean', initial['rows'] == 0 and initial['rich'] == 0 and
          initial['sent'] == 0 and initial['errors'] == [] and
          initial['violations'] == [] and initial['network'] == [], initial)

    # ------------------------------------------------- phase 1: markdown bubble
    set_draft(MARKDOWN_RAW)
    send(1)
    rich_wait('user-2')
    time.sleep(0.4)
    markdown_row = row_info('user-2')
    scroll_into_view(js('''return document.querySelector(
 '#transcript [data-chat-flow-kind="user"][data-chat-node-key="user-2"]');'''))
    wait_fonts_ready()
    observed = observe('user-markdown-01-formula', screenshot=True)
    rich = markdown_row['rich']
    check('sent raw text is the composed markdown',
          observed['fixture']['sent'][0] == MARKDOWN_RAW,
          observed['fixture']['sent'][0])
    check('user row key/turn', markdown_row['key'] == 'user-2' and
          markdown_row['turn'] == '2',
          {'key': markdown_row['key'], 'turn': markdown_row['turn']})
    check('row carries data-dsh-anno-rich-row',
          markdown_row['richRowAttr'] == 'user-2', markdown_row['richRowAttr'])
    check('exactly one .dshAnnoRich in the row and page',
          markdown_row['richCount'] == 1 and observed['richAll'] == 1,
          {'row': markdown_row['richCount'], 'page': observed['richAll']})
    check('container class keeps the bubble styling',
          'dshAnnoRich' in rich['cls'] and 'fixture-bubble' in rich['cls'],
          rich['cls'])
    check('container attributes',
          rich['for'] == 'user-2' and rich['textSource'] and rich['annotate'],
          {'for': rich['for'], 'textSource': rich['textSource'],
           'annotate': rich['annotate']})
    check('container sits after the bubble in the same userStack',
          rich['prevIsBubble'] and rich['sameParent'] and rich['visible'],
          {'prevIsBubble': rich['prevIsBubble'],
           'sameParent': rich['sameParent'], 'visible': rich['visible']})
    check('host bubble hidden',
          markdown_row['bubble']['display'] == 'none' and
          markdown_row['bubble']['hidden'] and
          markdown_row['bubble']['rects'] == 0, markdown_row['bubble'])
    check('inline + display math rendered',
          rich['katex'] >= 2 and rich['katexDisplay'] >= 1,
          {'katex': rich['katex'], 'display': rich['katexDisplay']})
    check('bold rendered', '粗体' in rich['strong'], rich['strong'])
    check('inline code rendered', 'inline' in rich['inlineCodes'],
          rich['inlineCodes'])
    check('fenced code keeps its exact body', EXPECTED_CODE in rich['preCodes'],
          rich['preCodes'])
    check('soft line break preserved', rich['brs'] >= 1, rich['brs'])
    text = rich['text']
    order = [text.find('M1 行内'), text.find('第二行 soft line'),
             text.find('结尾段落 END')]
    check('prose order preserved', -1 not in order and order == sorted(order), order)
    for phrase in ('M1 行内', '第二行 soft line', '结尾段落 END'):
        check('no duplicated prose: ' + phrase, text.count(phrase) == 1,
              text.count(phrase))
    check('snapshot raw text still the original',
          js('return window.fixtureUserRebuild.snapshotText(arguments[0]);',
             'user-2') == MARKDOWN_RAW, None)
    paragraphs = js('''const row=document.querySelector(
 '#transcript [data-chat-flow-kind="user"][data-chat-node-key="user-2"]');
const rich=row.querySelector('.dshAnnoRich');
return {p:rich.querySelectorAll('p').length};''')
    check('markdown paragraphs exist', paragraphs['p'] >= 1, paragraphs)

    # ---------------------------------------------- phase 2: plain text bubble
    set_draft(PLAIN_RAW)
    send(2)
    wait.until(lambda d: len(d.execute_script(
        'return document.querySelectorAll(\'#transcript [data-chat-flow-kind="user"]'
        ' .dshAnnoRich\')')) == 2)
    time.sleep(0.3)
    plain_row = row_info('user-3')
    plain_obs = observe('user-markdown-02b-plain-text')
    check('plain message raw text', plain_obs['fixture']['sent'][1] == PLAIN_RAW,
          plain_obs['fixture']['sent'][1])
    check('plain message rich container exists',
          plain_row['rich'] is not None and plain_row['richCount'] == 1,
          plain_row['richCount'])
    check('plain message text byte-identical (no lost/duplicated chars)',
          plain_row['rich']['text'] == PLAIN_RAW, plain_row['rich']['text'])
    check('plain message has no markdown structures',
          plain_row['rich']['katex'] == 0 and not plain_row['rich']['strong'] and
          not plain_row['rich']['inlineCodes'] and not plain_row['rich']['preCodes'],
          {'katex': plain_row['rich']['katex'],
           'strong': plain_row['rich']['strong'],
           'codes': plain_row['rich']['inlineCodes']})
    check('one container per sent row (2 sent)',
          js('return document.querySelectorAll(".dshAnnoRich").length') == 2, None)

    # ------------------------------------- phase 3: reference (rich quote) row
    math_paragraph = js("return [...document.querySelectorAll('#source-1 p')]"
                        ".find(p=>p.textContent.includes('文前'));")
    check('math paragraph located', bool(math_paragraph), None)
    question_a = create_question(math_paragraph, 0, 10)
    check('reference question created', question_a is not None, question_a['id'])
    set_draft('!' + question_a['id'] + '! ' + COMMENT_RICH)
    wait.until(lambda d: len(js('return window.fixtureState().occurrences')) == 1)
    wait.until(lambda d: len(d.find_elements(
        By.CSS_SELECTOR, '[data-composer-chip="annotate"]')) == 1)
    composer_chip = js('''const chip=document.querySelector(
 '[data-composer-chip="annotate"]');
return chip?{ref:chip.getAttribute('data-dsh-anno-tag'),text:chip.textContent}:null;''')
    check('composer chip for the reference',
          composer_chip is not None and composer_chip['ref'] == question_a['id'],
          composer_chip)
    send(3)
    wait.until(lambda d: (item(question_a['id']) or {}).get('note') == COMMENT_RICH)
    wait.until(lambda d: (item(question_a['id']) or {}).get('sentAt') is not None)
    rich_wait('user-4', require=('katex', 'tag'))
    time.sleep(0.4)
    ref_row = row_info('user-4')
    scroll_into_view(js('''return document.querySelector(
 '#transcript [data-chat-flow-kind="user"][data-chat-node-key="user-4"]');'''))
    wait_fonts_ready()
    ref_obs = observe('user-markdown-02-reference', screenshot=True)
    sent_message = ref_obs['fixture']['sent'][2]
    check('reference message keeps the quoted markdown',
          sent_message.lstrip().startswith('!' + question_a['id'] + '! “') and
          COMMENT_RICH in sent_message, sent_message)
    check('comment back-filled from the snapshot',
          (item(question_a['id']) or {}).get('note') == COMMENT_RICH,
          (item(question_a['id']) or {}).get('note'))
    check('quoted math rendered in the user bubble',
          ref_row['rich']['katex'] >= 1, ref_row['rich']['katex'])
    visible_tags = [tag for tag in ref_row['tags'] if tag['visible']]
    check('exactly one visible reference tag in the rich bubble',
          len(visible_tags) == 1 and
          visible_tags[0]['id'] == question_a['id'], visible_tags)
    check('reference tag has the jump attributes',
          visible_tags[0]['tagAttr'] == question_a['id'] and
          'dshAnnoUserTag' in visible_tags[0]['cls'], visible_tags[0])

    tag_selector = ('.dshAnnoRich [data-dsh-anno-user-tag="' +
                    question_a['id'] + '"]')
    click_real(tag_selector)
    wait.until(lambda d: len(d.find_elements(
        By.CSS_SELECTOR, '#source-1 .dshAnnoFlash')) > 0)
    jumped = observe('user-markdown-04-tag-jump')
    check('clicking the rich reference tag jumps and flashes the source',
          jumped['flash'] > 0 and jumped['readers'] == 0,
          {'flash': jumped['flash'], 'readers': jumped['readers']})
    move_away()
    time.sleep(1.5)

    hover(source_mark(question_a['id']))
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 1)
    time.sleep(0.5)
    tip_obs = observe('user-markdown-05-tip-rich')
    tip = tip_obs['tip']
    check('rich hover tooltip renders the comment formula',
          tip is not None and tip['katex'] >= 1 and tip['rich'] == 1, tip)
    check('hover tooltip uses the compact markdown variant',
          tip is not None and tip['variant'] >= 1, tip)
    check('hover tooltip shows only the comment, never the quoted text',
          tip is not None and ('追问 ' + question_a['id'] + ' ·') in tip['text'] and
          'COMMENT 含' in tip['text'] and '文前' not in tip['text'],
          tip['text'] if tip else None)
    hide_tip()

    # ---------------------------------------- phase 4: plain reference message
    plain_paragraph = js("return [...document.querySelectorAll('#source-1 p')]"
                         ".find(p=>p.textContent.includes('Alpha beta prose'))"
                         "||document.querySelector('#source-1 p');")
    question_b = create_question(plain_paragraph, 0, 5)
    set_draft('!' + question_b['id'] + '! ' + COMMENT_PLAIN)
    wait.until(lambda d: len(js('return window.fixtureState().occurrences')) == 1)
    send(4)
    wait.until(lambda d: (item(question_b['id']) or {}).get('note') == COMMENT_PLAIN)
    wait.until(lambda d: (item(question_b['id']) or {}).get('sentAt') is not None)
    rich_wait('user-5', require=('tag',))
    time.sleep(0.3)
    plain_ref_row = row_info('user-5')
    check('plain reference message rendered with one visible tag',
          plain_ref_row['richCount'] == 1 and
          len([tag for tag in plain_ref_row['tags'] if tag['visible']]) == 1,
          plain_ref_row['tags'])
    hover(source_mark(question_b['id']))
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoTip')) == 1)
    time.sleep(0.4)
    plain_tip = js('''const t=document.querySelector('.dshAnnoTip');
return t?{text:t.innerText,katex:t.querySelectorAll('.katex').length,
 rich:t.querySelectorAll('[data-dsh-anno-tip-rich]').length}:null;''')
    check('plain-text hover tooltip keeps the old innerText contract',
          plain_tip is not None and
          plain_tip['text'] == '追问 ' + question_b['id'] + ' · ' + COMMENT_PLAIN,
          plain_tip)
    check('plain-text note is not rendered as markdown',
          plain_tip is not None and plain_tip['katex'] == 0 and
          plain_tip['rich'] == 0, plain_tip)
    hide_tip()

    # ------------------------- phase 4b: v0.17.3 question quote blocks
    quote_helper()
    quote_evidence = {'version': state['version'], 'cases': {}, 'checks': []}

    # 1) The already-sent math reference (user-4): one quote block, weakened
    #    origin, normal comment, left rule and aligned left edges.
    scroll_into_view(js('return document.querySelector(\'#transcript '
                        '[data-chat-flow-kind="user"][data-chat-node-key="user-4"]\');'))
    wait_fonts_ready()
    single = quote_dump('user-4')
    single_block = check_quote_block(single, question_a['id'], 'single',
                                     expect_katex_origin=1)
    check('quote single: message has exactly one quote block',
          single['quoteCount'] == 1, single['quoteCount'])
    single_note = single_block['note']['text']
    check('quote single: comment text starts with the typed comment, no prefix',
          single_note.lstrip().startswith('COMMENT 含') and
          not single_note.lstrip().startswith(('—', '-', '>', '|')),
          single_note)
    check('quote single: comment formula rendered',
          single_block['note']['katex'] >= 1, single_block['note']['katex'])
    single_tags = [tag for tag in single_block['origin']['tags']
                   if tag['visible']]
    check('quote single: !id! chip stays visible inside origin',
          len(single_tags) == 1 and single_tags[0]['id'] == question_a['id'],
          single_block['origin']['tags'])
    check('quote single: origin and comment are in origin-before-comment order',
          single_block['origin']['rect']['top'] <=
          single_block['note']['rect']['top'] + 0.5, single_block)
    quote_evidence['cases']['single'] = {'key': 'user-4',
                                         'anno': question_a['id'],
                                         'dump': single}
    observe('quote-single', screenshot=True, extra={'quote': single})

    # The plain-comment reference (user-5) must show the typed comment verbatim:
    # no KaTeX duplication and no marker glyph in front of it.
    plain_quote = quote_dump('user-5')
    plain_block = check_quote_block(plain_quote, question_b['id'], 'plain')
    check('quote plain: message has exactly one quote block',
          plain_quote['quoteCount'] == 1, plain_quote['quoteCount'])
    check('quote plain: comment textContent equals the typed comment',
          plain_block['note']['text'].strip() == COMMENT_PLAIN,
          plain_block['note']['text'])
    check('quote plain: comment renders no math',
          plain_block['note']['katex'] == 0, plain_block['note']['katex'])
    check('quote plain: origin carries the quoted text and the !id! chip',
          'Alpha' in plain_block['origin']['text'] and
          any(tag['visible'] for tag in plain_block['origin']['tags']),
          plain_block['origin'])
    scroll_into_view(js('return document.querySelector(\'#transcript '
                        '[data-chat-flow-kind="user"][data-chat-node-key="user-5"]\');'))
    wait_fonts_ready()
    quote_evidence['cases']['plain_comment'] = {
        'key': 'user-5', 'anno': question_b['id'], 'dump': plain_quote}

    # 2) A whole-code selection sent as a quote: multi-line origin keeps the
    #    code block and a normal-coloured comment follows it.
    code_element = driver.find_element(By.CSS_SELECTOR, '#source-1 pre code')
    code_body = code_element.get_attribute('textContent')
    question_c = create_question(code_element, 0, len(code_body))
    set_draft('!' + question_c['id'] + '! CODE_COMMENT')
    wait.until(lambda d: len(js('return window.fixtureState().occurrences')) == 1)
    send(5)
    wait.until(lambda d: (item(question_c['id']) or {}).get('note') ==
               'CODE_COMMENT')
    wait.until(lambda d: (item(question_c['id']) or {}).get('sentAt') is not None)
    rich_wait('user-6', require=('tag',))
    time.sleep(0.5)
    scroll_into_view(js('return document.querySelector(\'#transcript '
                        '[data-chat-flow-kind="user"][data-chat-node-key="user-6"]\');'))
    wait_fonts_ready()
    code_quote = quote_dump('user-6')
    code_block = check_quote_block(code_quote, question_c['id'], 'code',
                                   expect_code=True)
    stored_c = item(question_c['id']) or {}
    check('quote code: stored quote is the verbatim code selection',
          stored_c.get('anchor', {}).get('quote') == code_body.strip(),
          stored_c.get('anchor', {}).get('quote'))
    # The rendered paragraph trims continuation indentation (Markdown), but the
    # text of every selected line must survive, in the original order.
    code_lines = [line.strip() for line in code_body.split('\n') if line.strip()]
    line_positions = [code_block['origin']['text'].find(line) for line in code_lines]
    check('quote code: quote keeps the selected code lines verbatim and in order',
          -1 not in line_positions and
          line_positions == sorted(line_positions),
          {'lines': code_lines, 'positions': line_positions})
    check('quote code: projected quote contains no fence characters',
          '```' not in code_block['origin']['text'] and
          '~~~' not in code_block['origin']['text'],
          code_block['origin']['text'])
    check('quote code: comment text equals CODE_COMMENT',
          code_block['note']['text'].strip() == 'CODE_COMMENT',
          code_block['note']['text'])
    quote_evidence['cases']['multi_line_code'] = {
        'key': 'user-6', 'anno': question_c['id'], 'dump': code_quote}
    observe('quote-multiline-code', screenshot=True, extra={'quote': code_quote})

    # 3) One message with two references -> two blocks in message order.
    after_paragraph = js("return [...document.querySelectorAll('#source-1 p')]"
                         ".find(p=>p.textContent.includes('After code final'));")
    question_d = create_question(plain_paragraph, 0, 5)
    question_e = create_question(after_paragraph, 0, 5)
    set_draft('!' + question_d['id'] + '! D_ONE\n!' + question_e['id'] + '! E_TWO')
    wait.until(lambda d: len(js('return window.fixtureState().occurrences')) == 2)
    send(6)
    wait.until(lambda d: (item(question_d['id']) or {}).get('note') == 'D_ONE')
    wait.until(lambda d: (item(question_e['id']) or {}).get('note') == 'E_TWO')
    rich_wait('user-7', require=('tag',))
    time.sleep(0.5)
    scroll_into_view(js('return document.querySelector(\'#transcript '
                        '[data-chat-flow-kind="user"][data-chat-node-key="user-7"]\');'))
    wait_fonts_ready()
    two_quotes = quote_dump('user-7')
    check('quote two: message has exactly two quote blocks',
          two_quotes['quoteCount'] == 2,
          [entry['id'] for entry in two_quotes['blocks']])
    check('quote two: blocks follow the message order',
          [entry['id'] for entry in two_quotes['blocks']] ==
          [question_d['id'], question_e['id']],
          [entry['id'] for entry in two_quotes['blocks']])
    check('quote two: blocks are laid out top to bottom',
          two_quotes['blocks'][0]['rect']['top'] <=
          two_quotes['blocks'][1]['rect']['top'] + 0.5,
          [entry['rect'] for entry in two_quotes['blocks']])
    d_block = check_quote_block(two_quotes, question_d['id'], 'two-d')
    e_block = check_quote_block(two_quotes, question_e['id'], 'two-e')
    check('quote two: first comment matches the typed text',
          d_block['note']['text'].strip() == 'D_ONE', d_block['note']['text'])
    check('quote two: second comment matches the typed text',
          e_block['note']['text'].strip() == 'E_TWO', e_block['note']['text'])
    quote_evidence['cases']['two_references'] = {
        'key': 'user-7', 'annos': [question_d['id'], question_e['id']],
        'dump': two_quotes}
    observe('quote-two-references', screenshot=True, extra={'quote': two_quotes})

    # 4) A reference sent without a comment -> origin only, no comment node.
    question_f = create_question(plain_paragraph, 0, 5)
    set_draft('!' + question_f['id'] + '!')
    wait.until(lambda d: len(js('return window.fixtureState().occurrences')) == 1)
    send(7)
    wait.until(lambda d: (item(question_f['id']) or {}).get('sentAt') is not None)
    rich_wait('user-8', require=('tag',))
    time.sleep(0.5)
    no_comment = quote_dump('user-8')
    no_comment_block = check_quote_block(
        no_comment, question_f['id'], 'no-comment', expect_note=False)
    check('quote no-comment: exactly one block and zero comment nodes',
          no_comment['quoteCount'] == 1 and no_comment['noteCount'] == 0,
          {'blocks': no_comment['quoteCount'], 'notes': no_comment['noteCount']})
    check('quote no-comment: origin still carries the !id! chip',
          any(tag['visible'] for tag in no_comment_block['origin']['tags']),
          no_comment_block['origin']['tags'])
    quote_evidence['cases']['no_comment'] = {
        'key': 'user-8', 'anno': question_f['id'], 'dump': no_comment}

    # 5) Messages without a reference keep the previous single-root Markdown.
    for normal_key in ('user-2', 'user-3'):
        normal = quote_dump(normal_key)
        check('quote normal %s: no quote block' % normal_key,
              normal['quoteCount'] == 0, normal['quoteCount'])
        check('quote normal %s: no rich part wrapper' % normal_key,
              normal['parts'] == [], normal['parts'])
        check('quote normal %s: single root structure preserved' % normal_key,
              len(normal['directChildren']) == 1 and
              not normal['directChildren'][0]['quote'] and
              not normal['directChildren'][0]['part'],
              normal['directChildren'])

    sent_total = len(js('return window.fixtureEvidence.sent;'))
    quote_evidence['sentTotal'] = sent_total
    quote_evidence['checks'] = [entry for entry in checks
                                if entry['name'].startswith('quote ')]
    (ROOT / 'evidence' / 'quote.json').write_text(
        json.dumps(quote_evidence, ensure_ascii=False, indent=2))

    # ------------------------------------------------------ phase 5: sidebar
    driver.find_element(By.ID, 'open-sidebar').click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoSbTab')) == 3)
    driver.find_element(
        By.CSS_SELECTOR, '[data-dsh-anno-tab="questions"]').click()
    wait.until(lambda d: len(d.find_elements(
        By.CSS_SELECTOR, '[data-dsh-anno-row="' + question_a['id'] + '"]')) == 1 and
        len(d.find_elements(
            By.CSS_SELECTOR, '[data-dsh-anno-row="' + question_b['id'] + '"]')) == 1)
    time.sleep(0.5)
    sidebar_obs = observe('user-markdown-05b-sidebar-state')
    side_by_id = {entry['id']: entry for entry in sidebar_obs['sidebarRows']}
    side_a = side_by_id.get(question_a['id'])
    side_b = side_by_id.get(question_b['id'])
    check('sidebar rich quote for the math annotation',
          side_a is not None and side_a['quote'] is not None and
          'dshAnnoSbRich' in side_a['quote']['cls'] and
          side_a['quote']['katex'] >= 1 and side_a['quote']['variant'] >= 1,
          side_a)
    check('sidebar rich note renders the comment formula',
          side_a is not None and side_a['note'] is not None and
          'dshAnnoSbRich' in side_a['note']['cls'] and
          side_a['note']['katex'] >= 1,
          side_a['note'] if side_a else None)
    check('plain sidebar quote is a plain text node',
          side_b is not None and side_b['quote'] is not None and
          'dshAnnoSbRich' not in side_b['quote']['cls'] and
          side_b['quote']['katex'] == 0 and side_b['quote']['variant'] == 0,
          side_b['quote'] if side_b else None)
    check('plain sidebar note is a plain text node',
          side_b is not None and side_b['note'] is not None and
          'dshAnnoSbRich' not in side_b['note']['cls'] and
          side_b['note']['katex'] == 0 and
          side_b['note']['text'] == COMMENT_PLAIN,
          side_b['note'] if side_b else None)
    side_row = driver.find_element(
        By.CSS_SELECTOR, '[data-dsh-anno-row="' + question_a['id'] + '"]')
    driver.execute_script('arguments[0].scrollIntoView({block:"center"});', side_row)
    wait_fonts_ready()
    observe('user-markdown-03-sidebar', screenshot=True)

    # --------------------------------------------------- phase 6: self-heal
    check('%d sent rows / %d containers before self-heal' % (sent_total, sent_total),
          js('return document.querySelectorAll(".dshAnnoRich").length') == sent_total,
          js('return document.querySelectorAll(".dshAnnoRich").length'))

    js('''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-2"]');const rich=row.querySelector('.dshAnnoRich');
window.__richProbe=rich;rich.setAttribute('data-identity-probe','user-2');''')
    stable_samples = []
    for _ in range(22):
        stable_samples.append(js(STABLE_SAMPLE, 'data-identity-probe', False))
        time.sleep(0.145)
    check('>=3s of ticks keep the same rich element (no flicker)',
          all(sample['same'] and sample['probe'] and sample['rowRich'] == 1 and
              sample['page'] == sent_total for sample in stable_samples),
          {'samples': len(stable_samples),
           'bad': [sample for sample in stable_samples
                   if not (sample['same'] and sample['probe'])]})

    started = time.monotonic()
    remount = js('return window.fixtureUserRebuild.remountBubble("user-2");')
    check('fixture remountBubble reported ok', remount['ok'] is True, remount)
    wait.until(lambda d: d.execute_script(
        '''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-2"]');const rich=row&&row.querySelector('.dshAnnoRich');
return !!(rich&&rich!==window.__richProbe&&
 row.querySelectorAll('.dshAnnoRich').length===1&&
 rich.querySelectorAll('.katex').length>=2);'''))
    remount_seconds = round(time.monotonic() - started, 3)
    remounted = row_info('user-2')
    check('bubble remount heals within 2s', remount_seconds <= 2.0, remount_seconds)
    check('bubble remount leaves exactly one rendered container',
          remounted['richCount'] == 1 and remounted['rich']['katex'] >= 2 and
          remounted['bubble']['hidden'],
          {'richCount': remounted['richCount'], 'bubble': remounted['bubble']})
    check('bubble remount restores the rich-row attribute',
          remounted['richRowAttr'] == 'user-2', remounted['richRowAttr'])

    started = time.monotonic()
    remount_ref = js('return window.fixtureUserRebuild.remountBubble("user-4");')
    check('reference remount reported ok', remount_ref['ok'] is True, remount_ref)
    wait.until(lambda d: d.execute_script(
        '''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-4"]');const rich=row&&row.querySelector('.dshAnnoRich');
return !!(rich&&rich.querySelectorAll('[data-dsh-anno-user-tag]').length>=1&&
 row.querySelectorAll('.dshAnnoRich').length===1);'''))
    ref_heal_seconds = round(time.monotonic() - started, 3)
    time.sleep(0.2)
    healed_ref = row_info('user-4')
    check('reference remount heals within 2s', ref_heal_seconds <= 2.0,
          ref_heal_seconds)
    visible_healed = [tag for tag in healed_ref['tags']
                      if tag['visible'] and tag['id'] == question_a['id']]
    check('reference tag restored after remount (visible, unique)',
          len(visible_healed) == 1 and healed_ref['rich']['katex'] >= 1,
          visible_healed)
    click_real('.dshAnnoRich [data-dsh-anno-user-tag="' +
               question_a['id'] + '"]')
    wait.until(lambda d: len(d.find_elements(
        By.CSS_SELECTOR, '#source-1 .dshAnnoFlash')) > 0)
    check('restored reference tag still jumps and flashes',
          len(driver.find_elements(By.CSS_SELECTOR, '#source-1 .dshAnnoFlash')) > 0,
          None)
    move_away()
    time.sleep(1.5)

    started = time.monotonic()
    rebuilt = js('return window.fixtureUserRebuild.rebuildRow("user-2");')
    check('fixture rebuildRow reported ok', rebuilt['ok'] is True, rebuilt)
    wait.until(lambda d: d.execute_script(
        '''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-2"]');const rich=row&&row.querySelector('.dshAnnoRich');
return !!(rich&&rich.getClientRects().length>0&&
 rich.querySelectorAll('.katex').length>=2&&
 row.querySelectorAll('.dshAnnoRich').length===1);'''))
    rebuild_seconds = round(time.monotonic() - started, 3)
    rebuilt_row = row_info('user-2')
    check('row rebuild heals within 2s', rebuild_seconds <= 2.0, rebuild_seconds)
    check('row rebuild keeps one container and its content',
          rebuilt_row['richCount'] == 1 and rebuilt_row['rich']['katex'] >= 2,
          {'richCount': rebuilt_row['richCount'],
           'katex': rebuilt_row['rich']['katex']})
    check('row rebuild keeps %d page containers' % sent_total,
          js('return document.querySelectorAll(".dshAnnoRich").length') ==
          sent_total, None)

    js('''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-2"]');const rich=row.querySelector('.dshAnnoRich');
window.__richProbe2=rich;rich.setAttribute('data-identity-probe2','user-2');''')
    stable_after = []
    for _ in range(22):
        stable_after.append(js(STABLE_SAMPLE, 'data-identity-probe2', True))
        time.sleep(0.145)
    check('>=3s after healing the element identity is stable again',
          all(sample['same'] and sample['probe'] and sample['rowRich'] == 1 and
              sample['page'] == sent_total for sample in stable_after),
          {'samples': len(stable_after),
           'bad': [sample for sample in stable_after
                   if not (sample['same'] and sample['probe'])]})
    per_row = js('''return [...document.querySelectorAll(
 '#transcript [data-chat-flow-kind="user"][data-chat-node-key]')]
 .map(r=>({key:r.getAttribute('data-chat-node-key'),
           rich:r.querySelectorAll('.dshAnnoRich').length}));''')
    check('every sent row has exactly one container after healing',
          all(entry['rich'] == 1 for entry in per_row) and
          len(per_row) == sent_total, per_row)

    # --------------------------- phase 7: row without a snapshot user node
    js('''const transcript=document.getElementById('transcript');
const row=document.createElement('div');
row.dataset.chatFlowKind='user';row.dataset.chatNodeKey='user-unbacked';
row.dataset.chatTurn='9';
const stack=document.createElement('div');stack.className='fixture-user-stack';
const bubble=document.createElement('div');bubble.className='fixture-bubble';
bubble.setAttribute('data-message-bubble','');
bubble.setAttribute('data-text-interaction-source','');
bubble.append(document.createTextNode('UNBACKED 纯文本行'));
stack.append(bubble);row.append(stack);transcript.append(row);''')
    time.sleep(1.4)
    unbacked = row_info('user-unbacked')
    check('row without a snapshot node stays host plain text',
          unbacked['richCount'] == 0 and unbacked['rich'] is None and
          unbacked['richRowAttr'] is None and unbacked['bubble']['rects'] > 0 and
          unbacked['bubble']['display'] != 'none', unbacked)
    check('no-snapshot row adds no container and no page error',
          js('return document.querySelectorAll(".dshAnnoRich").length') ==
          sent_total and
          js('return window.fixtureEvidence.errors.length') == 0,
          js('return window.fixtureEvidence.errors;'))
    js('''const row=document.querySelector('#transcript [data-chat-flow-kind="user"]'
  +'[data-chat-node-key="user-unbacked"]');if(row) row.remove();''')

    # --------------------------------------------------------- phase 8: dispose
    before_dispose = js('''
return {rich:document.querySelectorAll('.dshAnnoRich').length,
 richRows:document.querySelectorAll('[data-dsh-anno-rich-row]').length,
 hidden:document.querySelectorAll('[data-dsh-anno-rich-hidden]').length,
 sent:window.fixtureEvidence.sent};''')
    check('dispose precondition: %d containers / %d hidden bubbles' %
          (sent_total, sent_total),
          before_dispose['rich'] == sent_total and
          before_dispose['richRows'] == sent_total and
          before_dispose['hidden'] == sent_total, before_dispose)
    driver.find_element(By.ID, 'dispose').click()
    wait.until(lambda d: d.execute_script(
        'return window.fixtureEvidence.disposed;') is True)
    time.sleep(0.3)
    observe('user-markdown-06b-disposed')
    disposed_dom = js('''
return {rich:document.querySelectorAll('.dshAnnoRich').length,
 richRows:document.querySelectorAll('[data-dsh-anno-rich-row]').length,
 hidden:document.querySelectorAll('[data-dsh-anno-rich-hidden]').length,
 richAttr:document.querySelectorAll('[data-dsh-anno-rich]').length,
 quotes:document.querySelectorAll('[data-dsh-anno-quote]').length,
 parts:document.querySelectorAll('[data-dsh-anno-rich-part]').length,
 bubbles:[...document.querySelectorAll(
  '#transcript [data-chat-flow-kind="user"][data-chat-node-key] [data-message-bubble]')]
  .map(b=>({display:getComputedStyle(b).display,rects:b.getClientRects().length,
            text:b.textContent,tags:b.querySelectorAll('[data-dsh-anno-user-tag]').length})),
 version:document.documentElement.dataset.dshAnnotateVersion||'',
 marks:document.querySelectorAll('.dshAnnoMark').length,
 tags:document.querySelectorAll('.dshAnnoUserTag').length};''')
    check('dispose removes every rich container',
          disposed_dom['rich'] == 0 and disposed_dom['richRows'] == 0 and
          disposed_dom['hidden'] == 0 and disposed_dom['richAttr'] == 0,
          {k: disposed_dom[k] for k in ('rich', 'richRows', 'hidden', 'richAttr')})
    check('dispose removes every quote block and rich part',
          disposed_dom['quotes'] == 0 and disposed_dom['parts'] == 0,
          {'quotes': disposed_dom['quotes'], 'parts': disposed_dom['parts']})
    check('dispose restores the host bubbles visibly',
          all(bubble['display'] != 'none' and bubble['rects'] > 0
              for bubble in disposed_dom['bubbles']), disposed_dom['bubbles'])
    restored_texts = [bubble['text'] for bubble in disposed_dom['bubbles']]
    check('dispose restores the original message text',
          restored_texts == before_dispose['sent'], restored_texts)
    check('dispose leaves no plugin decoration',
          disposed_dom['marks'] == 0 and disposed_dom['tags'] == 0 and
          disposed_dom['version'] == '',
          {'marks': disposed_dom['marks'], 'tags': disposed_dom['tags'],
           'version': disposed_dom['version']})
    final = js('''return {errors:window.fixtureEvidence.errors,
 violations:window.fixtureEvidence.violations,
 network:window.fixtureEvidence.networkAttempts};''')
    check('no console error during the suite', final['errors'] == [], final['errors'])
    check('no CSP violation during the suite', final['violations'] == [],
          final['violations'])
    check('no network attempt during the suite', final['network'] == [],
          final['network'])
    write_evidence('PASS')


def run_degraded(driver, wait):
    js = driver.execute_script

    def observe(name):
        data = js(OBSERVE)
        data['name'] = name
        observations.append(data)
        write_evidence('PASS')
        return data

    driver.get(URL + '?nomarkdown=1')
    wait.until(lambda d: d.find_element(By.ID, 'status').text.startswith(
        ('READY', 'FAILED')))
    ready = observe('user-markdown-06-degraded-ready')
    check('degraded boot still READY v0.17.3',
          'READY v0.17.3' in ready['status'], ready['status'])
    check('degraded boot exposes the fixture switch',
          js('return window.fixtureNoMarkdown===true') and
          js('return window.fixtureEvidence.noMarkdown===true') and
          not js('return !!window.fixtureModules'
                 '["@deepseek-ai/dsh-client-ui-primitives"];'),
          {'flag': js('return window.fixtureNoMarkdown;')})
    raw = ('降级 $E=mc^2$ 与 **粗体**\n'
           '第二行 soft line\n'
           '```js\nconst a = 1;\n```\n'
           'END')
    js('const box=document.getElementById("draft");box.value=arguments[0];'
       'box.dispatchEvent(new Event("input",{bubbles:true}));'
       'document.getElementById("send").click();', raw)
    wait.until(lambda d: len(d.execute_script(
        'return window.fixtureEvidence.sent')) == 1)
    wait.until(lambda d: len(d.find_elements(
        By.CSS_SELECTOR, '#transcript [data-chat-flow-kind="user"] .dshAnnoRich')) == 1)
    time.sleep(0.6)
    degraded = js('''
const row=document.querySelector('#transcript [data-chat-flow-kind="user"][data-chat-node-key]');
const rich=row.querySelector('.dshAnnoRich');
const bubble=row.querySelector('[data-message-bubble]');
return {key:row.getAttribute('data-chat-node-key'),
 richRowAttr:row.getAttribute('data-dsh-anno-rich-row'),
 richCount:row.querySelectorAll('.dshAnnoRich').length,
 cls:rich&&rich.className,
 fallback:!!rich&&rich.classList.contains('dshAnnoRichFallback'),
 text:rich&&rich.textContent,textEquals:!!rich&&rich.textContent===arguments[0],
 katex:rich?rich.querySelectorAll('.katex').length:null,
 visible:rich?rich.getClientRects().length:null,
 bubble:{display:getComputedStyle(bubble).display,
   hidden:bubble.hasAttribute('data-dsh-anno-rich-hidden'),
   rects:bubble.getClientRects().length},
 errors:window.fixtureEvidence.errors,violations:window.fixtureEvidence.violations,
 network:window.fixtureEvidence.networkAttempts};''', raw)
    observe('user-markdown-07-degraded-bubble')
    check('degraded markdown falls back to plain text in the container',
          degraded['fallback'] and degraded['textEquals'] and
          degraded['text'] == raw and degraded['katex'] == 0, degraded)
    check('degraded container still hides the host bubble',
          degraded['bubble']['display'] == 'none' and
          degraded['bubble']['hidden'] and degraded['bubble']['rects'] == 0 and
          degraded['richCount'] == 1 and
          degraded['richRowAttr'] == degraded['key'], degraded['bubble'])
    check('degraded boot keeps the fixture safety counters empty',
          degraded['errors'] == [] and degraded['violations'] == [] and
          degraded['network'] == [],
          {k: degraded[k] for k in ('errors', 'violations', 'network')})
    # A reference-shaped message must stay one fallback plain-text container
    # with no quote blocks when the official Markdown renderer is missing.
    ref_raw = (' !9-1! “文前 $x^2+y^2=z^2$”\n'
               ' COMMENT 含 $\\frac{1}{2}$')
    injected = js('return window.fixtureInjectUserMessage('
                  '"user-degraded-ref", arguments[0]);', ref_raw)
    check('degraded reference-like injection accepted',
          injected.get('ok') is True, injected)
    wait.until(lambda d: d.execute_script(
        'const r=document.querySelector(\'#transcript [data-chat-flow-kind="user"]'
        '[data-chat-node-key="user-degraded-ref"]\');'
        'return !!r&&r.querySelector(".dshAnnoRich");'))
    time.sleep(0.6)
    degraded_ref = js('''
const row=document.querySelector('#transcript [data-chat-flow-kind="user"][data-chat-node-key="user-degraded-ref"]');
const rich=row.querySelector('.dshAnnoRich');
return {fallback:!!rich&&rich.classList.contains('dshAnnoRichFallback'),
 text:rich?rich.textContent:null,
 quoteCount:row.querySelectorAll('[data-dsh-anno-quote]').length,
 partCount:row.querySelectorAll('[data-dsh-anno-rich-part]').length,
 katex:rich?rich.querySelectorAll('.katex').length:null,
 richCount:row.querySelectorAll('.dshAnnoRich').length,
 errors:window.fixtureEvidence.errors};''')
    check('degraded reference message is one plain fallback container',
          degraded_ref['fallback'] and degraded_ref['richCount'] == 1 and
          degraded_ref['text'] == ref_raw and degraded_ref['katex'] == 0,
          degraded_ref)
    check('degraded reference message renders no quote block',
          degraded_ref['quoteCount'] == 0 and degraded_ref['partCount'] == 0,
          degraded_ref)
    check('degraded reference message adds no error',
          degraded_ref['errors'] == [], degraded_ref['errors'])
    driver.find_element(By.ID, 'open-sidebar').click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoSbTab')) == 3)
    check('degraded boot keeps the rest of the plugin working (sidebar)',
          len(driver.find_elements(By.CSS_SELECTOR, '.dshAnnoSbTab')) == 3 and
          js('return window.fixtureEvidence.errors.length') == 0, None)
    write_evidence('PASS')


LEGACY_RAW_A = '!3-1!\n\n1. ```\nscroll-factor 5.0 \n```\n\n很好, 我采用了这个.'
LEGACY_RAW_B = '1. ```\nscroll-factor 5.0 \n```\n\n很好, 我采用了这个.'

LEGACY_DUMP_DEF = r'''
window.__legacyAfterDump = function(container){
  const qs=(s)=>container.querySelectorAll(s);
  const rect=(el)=>{const r=el.getBoundingClientRect();
    return {top:r.top,bottom:r.bottom,height:r.height,left:r.left,right:r.right};};
  const topChildren=[...container.firstElementChild.children].map(el=>({
    tag:el.tagName.toLowerCase(), cls:el.className,
    text:el.textContent.slice(0,200), rect:rect(el)}));
  const commentEls=[...qs('p')].filter(p=>p.textContent.includes('很好'));
  return {
    counts:{mdCodeBlock:qs('.md-code-block').length,pre:qs('pre').length,
      code:qs('code').length,ol:qs('ol').length,li:qs('li').length,p:qs('p').length},
    bareFenceCount:(container.textContent.match(/```/g)||[]).length,
    emptyCodeBlocks:[...qs('pre')].filter(p=>!p.querySelector('code')||
      !p.querySelector('code').textContent.trim()).length,
    codeTexts:[...qs('pre code')].map(c=>c.textContent),
    mdCode:[...qs('.md-code-block')].map(b=>({
      code:[...b.querySelectorAll('code')].map(c=>c.textContent),
      inLi:!!b.closest('li'),rect:rect(b)})),
    topChildren:topChildren,
    commentPs:commentEls.map(p=>({text:p.textContent,inPre:!!p.closest('pre'),
      inMdCode:!!p.closest('.md-code-block'),rect:rect(p)})),
    commentInsideCode:commentEls.some(p=>!!p.closest('pre')||!!p.closest('.md-code-block')),
    liRect:qs('li').length?rect(qs('li')[0]):null,
    userTagCount:container.querySelectorAll('[data-dsh-anno-user-tag]').length,
    text:container.textContent
  };
};
'''
LEGACY_WAIT_RICH = ('const r=document.querySelector(\'#transcript '
                    '[data-chat-flow-kind="user"][data-chat-node-key="\'+arguments[0]+\'"]\');'
                    'return !!r&&r.querySelectorAll(".dshAnnoRich").length===1&&'
                    'r.querySelector(".dshAnnoRich").textContent.length>0;')
LEGACY_GET_ROW = ('return document.querySelector(\'#transcript '
                  '[data-chat-flow-kind="user"][data-chat-node-key="\'+arguments[0]+\'"]\');')


def run_legacy_fence_after(driver, wait):
    """v0.17.3 after regression for the legacy `1. ``` ` sent message.

    The user's already-sent message text (list marker and fence opener on the
    same line) is injected through the fixture helper and must now render as
    `ol > li > .md-code-block` with the comment back in a normal paragraph:
    no empty code block, no bare fence, and no list-marker/paragraph overlap.
    """
    js = driver.execute_script
    driver.get(URL)
    wait.until(lambda d: d.find_element(By.ID, 'status').text.startswith(
        ('READY', 'FAILED')))
    ready = js('''return {status:document.getElementById('status').textContent,
      version:document.documentElement.dataset.dshAnnotateVersion||'',
      errors:window.fixtureEvidence.errors,
      violations:window.fixtureEvidence.violations,
      network:window.fixtureEvidence.networkAttempts};''')
    check('legacy after: ready v0.17.3', 'READY v0.17.3' in ready['status'],
          ready['status'])
    check('legacy after: version 0.17.3', ready['version'] == '0.17.3',
          ready['version'])
    check('legacy after: fixture safety counters empty',
          ready['errors'] == [] and ready['violations'] == [] and
          ready['network'] == [], ready)
    js(LEGACY_DUMP_DEF)
    after = {'version': ready['version'],
             'browser': js('return navigator.userAgent;'),
             'raw': {'A': LEGACY_RAW_A, 'B': LEGACY_RAW_B}, 'rows': {}}
    screenshots_after = []
    for key, raw, label, shot_name in (
            ('user-legacy-a', LEGACY_RAW_A, 'A', 'legacy-fence-after'),
            ('user-legacy-b', LEGACY_RAW_B, 'B', 'legacy-fence-after-plain')):
        injected = js('return window.fixtureInjectUserMessage(arguments[0],arguments[1]);',
                      key, raw)
        check('legacy after %s: injected' % label,
              injected.get('ok') is True, injected)
        WebDriverWait(driver, 8).until(
            lambda d: d.execute_script(LEGACY_WAIT_RICH, key))
        time.sleep(0.8)
        row = js(LEGACY_GET_ROW, key)
        driver.execute_script('arguments[0].scrollIntoView({block:"center"});', row)
        wait.until(lambda d: js('return document.fonts.status') == 'loaded')
        time.sleep(0.3)
        shot = ROOT / (shot_name + '.png')
        driver.save_screenshot(str(shot))
        screenshots.append('.screenshots/refactor/' + shot_name + '.png')
        screenshots_after.append('.screenshots/refactor/' + shot_name + '.png')
        dump = js('return window.__legacyAfterDump('
                  'arguments[0].querySelector(".dshAnnoRich"));', row)
        rects = [child['rect'] for child in dump['topChildren']]
        overlaps = [{'previousBottom': a['bottom'], 'nextTop': b['top']}
                    for a, b in zip(rects, rects[1:])
                    if a['bottom'] > b['top'] + 0.5]
        after['rows'][label] = {'key': key, 'injected': injected, 'raw': raw,
                                'screenshot': str(shot), 'dump': dump,
                                'overlaps': overlaps}
        md_code = dump['mdCode'][0] if dump['mdCode'] else None
        check('legacy after %s: renders ol > li > .md-code-block' % label,
              dump['counts']['ol'] == 1 and dump['counts']['li'] == 1 and
              dump['counts']['mdCodeBlock'] == 1 and md_code is not None and
              md_code['inLi'], dump['counts'])
        check('legacy after %s: code block holds the authored line' % label,
              md_code is not None and
              any('scroll-factor 5.0' in text for text in md_code['code']),
              md_code['code'] if md_code else None)
        check('legacy after %s: comment is a plain paragraph' % label,
              dump['commentPs'] and not dump['commentInsideCode'] and
              any(entry['text'] == '很好, 我采用了这个.' and
                  not entry['inPre'] and not entry['inMdCode']
                  for entry in dump['commentPs']), dump['commentPs'])
        check('legacy after %s: no empty code block' % label,
              dump['emptyCodeBlocks'] == 0, dump['emptyCodeBlocks'])
        check('legacy after %s: no bare fence text' % label,
              dump['bareFenceCount'] == 0 and '```' not in dump['text'],
              dump['bareFenceCount'])
        check('legacy after %s: list item and paragraphs do not overlap' % label,
              not overlaps and dump['liRect'] is not None and
              dump['liRect']['height'] > 0,
              {'overlaps': overlaps, 'liRect': dump['liRect']})
        if label == 'A':
            check('legacy after A: literal !3-1! kept without a store record',
                  '!3-1!' in dump['text'] and dump['userTagCount'] == 0,
                  dump['text'])
        else:
            check('legacy after B: no orphan tag line',
                  '!3-1!' not in dump['text'], dump['text'])
    safety = js('''return {errors:window.fixtureEvidence.errors,
      violations:window.fixtureEvidence.violations,
      network:window.fixtureEvidence.networkAttempts};''')
    check('legacy after: no console/CSP/network error',
          safety['errors'] == [] and safety['violations'] == [] and
          safety['network'] == [], safety)
    after['screenshots'] = screenshots_after
    after['checks'] = [entry for entry in checks
                       if entry['name'].startswith('legacy after')]
    (ROOT / 'legacy-fence-after.json').write_text(
        json.dumps(after, ensure_ascii=False, indent=2))
    write_evidence('PASS')


try:
    with firefox('user-markdown') as driver:
        wait = WebDriverWait(driver, 20)
        try:
            run_suite(driver, wait)
        except Exception:
            try:
                failed = driver.execute_script(OBSERVE)
                failed['name'] = 'FAILED'
                observations.append(failed)
            except Exception:
                pass
            raise
    with firefox('user-markdown-degraded') as driver:
        wait = WebDriverWait(driver, 20)
        run_degraded(driver, wait)
    with firefox('user-markdown-legacy') as driver:
        wait = WebDriverWait(driver, 20)
        run_legacy_fence_after(driver, wait)
except Exception as error:
    write_evidence('FAIL', {'error': str(error),
                            'traceback': traceback.format_exc()})
    raise
else:
    write_evidence('PASS')
    print(json.dumps({'result': 'PASS', 'version': state['version'],
                      'checks': len(checks), 'states': len(observations),
                      'screenshots': screenshots}, ensure_ascii=False))
