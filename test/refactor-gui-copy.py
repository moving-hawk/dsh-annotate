#!/usr/bin/env python3
"""Trusted Ctrl+C plus native Ctrl+V for the DOM -> plain-text projection.

Only formula delimiters survive: $...$ for inline math and $$...$$ for a whole
display formula. Markdown decorators (**bold**, *italic*, ~~strike~~, inline
code, links) and heading/list/blockquote prefixes are dropped, so prose and code
copy as plain text (no ``` fence, no language marker). Inline math stays one
atomic `$...$` atom even when the drag covers a single glyph; a display formula
copies the TeX source of the selected fragment when the drag covers part of it. The
body and the reader source share the same projection. No clipboard mock and no
JS selection mutation is used.
"""
from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
import json
import time

observations = []
LINK = 'https://example.com/docs'


with firefox('copy') as driver:
    wait = WebDriverWait(driver, 20)

    def observe(name):
        value = driver.execute_script(
            'return {fixture:window.fixtureEvidence,state:window.fixtureState?.(),'
            'selection:window.getSelection()?.toString(),'
            'pasted:document.getElementById("clipboard").value,'
            'body:document.body.innerText,'
            'codeDom:document.querySelector("#source-1 .md-code-block")?.outerHTML};')
        value['name'] = name
        value['screenshot'] = str(ROOT / 'evidence' / ('copy-' + name + '.png'))
        driver.save_screenshot(value['screenshot'])
        observations.append(value)
        (ROOT / 'evidence' / 'copy.json').write_text(
            json.dumps(observations, ensure_ascii=False, indent=2))
        return value

    def point(element, index):
        return driver.execute_script(
            '''const el=arguments[0],index=arguments[1];
const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,{acceptNode:n=>
  n.parentElement.closest('.katex-mathml,.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
let offset=index,n;while(n=walker.nextNode()){
  if(offset<=n.length){const r=document.createRange();
    if(offset===n.length&&offset>0){r.setStart(n,offset-1);r.setEnd(n,offset);
      const b=r.getBoundingClientRect();return{x:b.right,y:b.y+b.height/2};}
    r.setStart(n,offset);r.setEnd(n,Math.min(n.length,offset+1));
    const b=r.getBoundingClientRect();return{x:b.x,y:b.y+b.height/2};}
  offset-=n.length;}throw new Error('Point offset missing');''', element, index)

    def length(element):
        return driver.execute_script(
            '''const w=document.createTreeWalker(arguments[0],NodeFilter.SHOW_TEXT,{acceptNode:n=>
  n.parentElement.closest('.katex-mathml,.dshAnnoTag')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
let n,total=0;while(n=w.nextNode())total+=n.length;return total;''', element)

    def select(start_element, start, end_element, end):
        # The synthetic transcript scrolls; geometry must be computed while the
        # target block is actually inside the scrollport.
        driver.execute_script(
            'arguments[0].scrollIntoView({block:"center"});', start_element)
        time.sleep(0.15)
        a, b = point(start_element, start), point(end_element, end)
        actions = ActionChains(driver)
        actions.w3c_actions.pointer_action.move_to_location(
            round(a['x']), round(a['y']))
        actions.click_and_hold()
        actions.w3c_actions.pointer_action.move_to_location(
            round(b['x']), round(b['y']))
        actions.release().perform()

    def copy_paste(name, expected):
        selected = observe(name + '-selected')
        assert selected['selection'], selected
        ActionChains(driver).key_down(Keys.CONTROL).send_keys('c').key_up(
            Keys.CONTROL).perform()
        observe(name + '-ctrl-c')
        box = driver.find_element(By.ID, 'clipboard')
        box.click()
        observe(name + '-focus')
        box.send_keys(Keys.CONTROL, 'a')
        observe(name + '-select-pastebox')
        box.send_keys(Keys.CONTROL, 'v')
        result = observe(name + '-native-paste')
        assert result['fixture']['copyEvents'][-1]['trusted'], result
        assert result['pasted'] == expected, (name, result['pasted'], expected)
        return result['pasted']

    def case(name, element, start, end, expected):
        select(element, start, element, end)
        return copy_paste(name, expected)

    try:
        driver.get('http://127.0.0.1:38173/fixture/app.html')
        wait.until(lambda d: d.find_element(By.ID, 'status').text.startswith(
            ('READY', 'FAILED')))
        ready = observe('00-ready')
        assert 'READY' in ready['body'], ready
        assert ready['fixture']['errors'] == [], ready['fixture']['errors']
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '#source-1 .katex')) == 2)
        print('Environment preparation is complete; formal testing is beginning.', flush=True)

        # Inline math stays atomic: a one-glyph drag selects the whole $...$.
        # Display math is different: a partial drag copies only its fragment.
        inline = driver.find_element(By.CSS_SELECTOR, '#source-1 p .katex-html')
        case('01-inline-partial', inline, 0, 1, '$x^2+y^2=z^2$')
        mixed = driver.find_elements(By.CSS_SELECTOR, '#source-1 p')[1]
        case('02-prose-math', mixed, 0, length(mixed),
             '文前 $x^2+y^2=z^2$ 文后。')
        display = driver.find_element(By.CSS_SELECTOR, '#source-1 .katex-display .katex-html')
        partial_display = case('03-display-partial', display, 0, 1, '\\int')
        assert '$' not in partial_display, partial_display
        case('03b-display-whole', display, 0, length(display),
             '$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$')
        # A multi-glyph fragment returns its TeX source slice (not ∫01).
        case('03c-display-left', display, 0, 3, '\\int_0^1')
        # v0.17.2: selecting code copies it verbatim - no ``` fence, no language.
        code = driver.find_element(By.CSS_SELECTOR, '#source-1 pre code')
        code_text = code.get_attribute('textContent')
        start = code_text.index('  const')
        end = start + len('  const b = 2;')
        select(code, start, code, end)
        actual_selected = driver.execute_script('return getSelection().toString()')
        partial_code = copy_paste('04-code-partial', actual_selected.strip())
        assert '```' not in partial_code and 'javascript' not in partial_code, partial_code
        whole_code = case('05-code-whole', code, 0, len(code_text), code_text.strip())
        assert '```' not in whole_code and 'javascript' not in whole_code, whole_code
        # Cross-block prose + formula + code selection uses the real mouse range.
        select(mixed, 0, code, len(code_text))
        # The mixed case has no single exact value; assert its parts instead.
        ActionChains(driver).key_down(Keys.CONTROL).send_keys('c').key_up(
            Keys.CONTROL).perform()
        box = driver.find_element(By.ID, 'clipboard')
        box.click()
        box.send_keys(Keys.CONTROL, 'a')
        box.send_keys(Keys.CONTROL, 'v')
        mixed_result = observe('06-mixed-code-native-paste')
        combined = mixed_result['pasted']
        assert '文前 $x^2+y^2=z^2$ 文后。' in combined, combined
        assert 'const b = 2;' in combined, combined
        assert 'function square(x) {' in combined, combined
        assert '```' not in combined and 'javascript' not in combined, combined

        # Only formula delimiters survive: decorators and block prefixes are
        # dropped from whole and partial selections alike.
        strong = driver.find_elements(By.CSS_SELECTOR, '#source-1 strong')[0]
        case('07-strong-partial', strong, 0, 1, '粗')
        em = driver.find_element(By.CSS_SELECTOR, '#source-1 em')
        case('08-em', em, 0, length(em), '斜体')
        strike = driver.find_element(By.CSS_SELECTOR, '#source-1 del')
        case('09-strike', strike, 0, length(strike), '删除')
        inline_code = driver.find_element(By.CSS_SELECTOR, '#source-1 p code')
        case('10-inline-code-partial', inline_code, 0, 2, '行内')
        link = driver.find_element(By.CSS_SELECTOR, '#source-1 a')
        # HTML anchors are natively draggable, so start the mouse range before
        # the link and drag into it; the plain-text projection keeps its label.
        select(em, 0, link, length(link))
        copy_paste('11-inline-plain-mixed',
                   '斜体 与 删除 与 行内代码 与 链接')
        heading = driver.find_element(By.CSS_SELECTOR, '#source-1 h2')
        case('12-heading', heading, 0, length(heading), 'Markdown 标记段')
        item = driver.find_elements(By.CSS_SELECTOR, '#source-1 li')[0]
        case('13-list-item', item, 0, length(item), '列表一')
        quote = driver.find_element(By.CSS_SELECTOR, '#source-1 blockquote p')
        case('14-blockquote', quote, 0, length(quote), '引用行 粗体引用')

        # Reference a partial formula, then exercise copy from the actual reader source.
        inline = driver.find_element(By.CSS_SELECTOR, '#source-1 p .katex-html')
        select(inline, 0, inline, 1)
        observe('15-reader-reference-selected')
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="question"]').click()
        created = observe('15-reader-reference-created')
        assert not created['fixture']['insertions'], created['fixture']['insertions']
        assert not driver.find_elements(By.CSS_SELECTOR, '[data-composer-chip="annotate"]')
        # The question only creates a record; the reference chip is hand-typed.
        draft = driver.find_element(By.ID, 'draft')
        draft.click()
        draft.send_keys('!2-1!')
        wait.until(lambda d: len(d.find_elements(
            By.CSS_SELECTOR, '[data-composer-chip="annotate"]')) == 1)
        chip = driver.find_element(By.CSS_SELECTOR, '[data-composer-chip="annotate"]')
        ActionChains(driver).context_click(chip).perform()
        wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, '.dshAnnoReader .katex')) == 2)
        observe('15-reader-open')
        preview_math = driver.find_element(By.CSS_SELECTOR, '.dshAnnoReader p .katex-html')
        case('16-reader-inline', preview_math, 0, 1, '$x^2+y^2=z^2$')
        preview_strong = driver.find_element(By.CSS_SELECTOR, '.dshAnnoReader strong')
        case('17-reader-strong', preview_strong, 0, length(preview_strong), '粗体')
        preview_code = driver.find_element(By.CSS_SELECTOR, '.dshAnnoReader pre code')
        preview_text = preview_code.get_attribute('textContent')
        reader_code = case('18-reader-code', preview_code, 0, len(preview_text),
                           preview_text.strip())
        assert '```' not in reader_code and 'javascript' not in reader_code, reader_code

        # Toolbar copy must independently prove the Clipboard API user-gesture path.
        ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        observe('19-toolbar-close-reader')
        display = driver.find_element(By.CSS_SELECTOR, '#source-1 .katex-display .katex-html')
        select(display, 0, display, 1)
        toolbar_expected = '\\int'
        assert '$' not in toolbar_expected, toolbar_expected
        observe('19-toolbar-formula-selected')
        driver.find_element(By.CSS_SELECTOR, '[data-dsh-anno-action="copy"]').click()
        observe('19-toolbar-copy-clicked')
        pastebox = driver.find_element(By.ID, 'clipboard')
        pastebox.click()
        observe('19-toolbar-paste-focus')
        pastebox.send_keys(Keys.CONTROL, 'a')
        observe('19-toolbar-paste-select')
        pastebox.send_keys(Keys.CONTROL, 'v')
        toolbar = observe('19-toolbar-native-paste')
        assert toolbar['pasted'] == toolbar_expected, toolbar
        assert not driver.execute_script('return window.fixtureEvidence.errors')
        assert not driver.execute_script('return window.fixtureEvidence.networkAttempts')
        print(json.dumps({
            'result': 'PASS',
            'copyCases': 20,
            'method': '19 trusted Ctrl+C and 1 real toolbar Clipboard API click, '
                      'each followed by native Ctrl+V',
            'states': len(observations)
        }, ensure_ascii=False))
    except Exception:
        observe('FAILED')
        raise
