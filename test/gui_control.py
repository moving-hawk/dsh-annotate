#!/usr/bin/env python3
"""Interactive Firefox controller for the dsh-annotate audit.

A driver, not a test script: real GUI actions (click/type/hover/context/drag/
scroll/keys) plus read-only observations (text/DOM/attribute/screenshot).
There is no command that mutates page state through JavaScript.  Type ``help``
in the REPL; ``--script FILE`` and ``-c 'CMD'`` run batches.  All writable state
lives under ``.screenshots/audit-runtime/``; production ``~/.dsh`` and the
user's Firefox profile are never read or written.  The host target opens the
runtime login URL saved by audit_host.py; the official handshake sets the
cookie and the token is never printed.
"""
from __future__ import annotations

import argparse
import os
import shlex
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audit_runtime as rt  # noqa: E402

from selenium.common.exceptions import WebDriverException  # noqa: E402
from selenium.webdriver.common.by import By  # noqa: E402
from selenium.webdriver.common.keys import Keys  # noqa: E402
from selenium.webdriver.support.ui import Select, WebDriverWait  # noqa: E402

KEY_NAMES = {
    'ENTER': Keys.ENTER,
    'RETURN': Keys.RETURN,
    'TAB': Keys.TAB,
    'ESCAPE': Keys.ESCAPE,
    'ESC': Keys.ESCAPE,
    'BACKSPACE': Keys.BACKSPACE,
    'DELETE': Keys.DELETE,
    'SPACE': Keys.SPACE,
    'UP': Keys.UP,
    'DOWN': Keys.DOWN,
    'LEFT': Keys.LEFT,
    'RIGHT': Keys.RIGHT,
    'HOME': Keys.HOME,
    'END': Keys.END,
    'PAGE_UP': Keys.PAGE_UP,
    'PAGE_DOWN': Keys.PAGE_DOWN,
}


class Controller:
    def __init__(self, driver, shots: Path):
        self.driver = driver
        self.shots = shots
        self.shots.mkdir(parents=True, exist_ok=True)
        self.counter = 0

    # -- helpers ---------------------------------------------------------
    def _shot_path(self, name: str) -> Path:
        name = name.strip().replace(' ', '_') or 'shot'
        if not name.endswith('.png'):
            name += '.png'
        self.counter += 1
        return self.shots / f'{self.counter:02d}_{name}'

    @staticmethod
    def _split_sel(arg: str):
        """Split an optional quoted CSS selector from the remaining arguments."""
        arg = arg.strip()
        if arg[:1] in ('"', "'"):
            quote = arg[0]
            end = arg.find(quote, 1)
            if end < 0:
                raise ValueError('unterminated quoted selector')
            return arg[1:end], arg[end + 1:].strip()
        selector, _, rest = arg.partition(' ')
        return selector, rest.strip()

    def _find(self, selector: str):
        return self.driver.find_element(By.CSS_SELECTOR, selector)

    def _find_text(self, text: str, exact: bool = False):
        expr = 'normalize-space(.)=%r' % text if exact else 'contains(.,%r)' % text
        # Prefer a real control; fall back to the smallest visible element with
        # that text (session rows and menu items are often plain divs).
        selectors = [
            f'//*[self::button or self::a or self::label or @role="button"][{expr}]',
            f'//*[{expr}]',
        ]
        for xpath in selectors:
            candidates = [el for el in self.driver.find_elements(By.XPATH, xpath) if el.is_displayed()]
            if candidates:
                return min(
                    candidates,
                    key=lambda el: (lambda r: r['width'] * r['height'])(el.rect),
                )
        raise LookupError(f'no visible element with text {text!r}')

    # -- commands --------------------------------------------------------
    def cmd_help(self, _):
        print(HELP)

    def cmd_goto(self, arg):
        url = arg.strip()
        if url in ('fixture', 'host'):
            final = rt.open_target(self.driver, url)
        else:
            self.driver.get(url)
            final = self.driver.current_url
        print('URL:', final)

    def cmd_url(self, _):
        print('URL:', self.driver.current_url)

    def cmd_title(self, _):
        print('TITLE:', self.driver.title)

    def cmd_ready(self, arg):
        timeout = float(arg or 30)
        WebDriverWait(self.driver, timeout).until(
            lambda d: d.execute_script('return document.readyState') == 'complete'
        )
        print('READY: document.readyState=complete')

    def cmd_wait(self, arg):
        selector, rest = self._split_sel(arg)
        timeout = float(rest) if rest else 15
        WebDriverWait(self.driver, timeout).until(
            lambda d: d.find_element(By.CSS_SELECTOR, selector).is_displayed()
        )
        print('VISIBLE:', selector)

    def cmd_text(self, arg):
        el = self._find(arg.strip())
        print(el.text)

    def cmd_html(self, arg):
        parts = shlex.split(arg)
        el = self._find(parts[0])
        limit = int(parts[1]) if len(parts) > 1 else 4000
        print(el.get_attribute('outerHTML')[:limit])

    def cmd_attr(self, arg):
        selector, name = self._split_sel(arg)
        print(self._find(selector).get_attribute(name))

    def cmd_prop(self, arg):
        selector, name = self._split_sel(arg)
        print(self._find(selector).get_property(name))

    def cmd_visible(self, arg):
        el = self._find(arg.strip())
        print('DISPLAYED' if el.is_displayed() else 'HIDDEN')

    def cmd_count(self, arg):
        print(len(self.driver.find_elements(By.CSS_SELECTOR, arg.strip())))

    def _click_element(self, el):
        from selenium.webdriver.common.actions.action_builder import ActionBuilder

        try:
            el.click()
        except WebDriverException:
            # Element.click/move_to_element can refuse when virtualization or
            # an overlay changes the box between lookup and click; click the
            # observed viewport point with a real W3C pointer instead.
            rect = el.rect
            if rect['width'] <= 0 or rect['height'] <= 0:
                raise
            actions = ActionBuilder(self.driver)
            actions.pointer_action.move_to_location(
                int(rect['x'] + rect['width'] / 2), int(rect['y'] + rect['height'] / 2)
            )
            actions.pointer_action.click()
            actions.perform()

    def cmd_click(self, arg):
        el = self._find(arg.strip())
        self._click_element(el)
        print('CLICKED:', arg.strip())

    def cmd_clicktext(self, arg):
        text = arg.strip().strip('"\'')
        self._click_element(self._find_text(text))
        print('CLICKED TEXT:', text)

    def cmd_clickxy(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        x, y = (int(v) for v in shlex.split(arg))
        vw, vh = self.driver.execute_script('return [window.innerWidth, window.innerHeight]')
        body = self.driver.find_element(By.TAG_NAME, 'body')
        ActionChains(self.driver).move_to_element_with_offset(
            body, x - vw / 2, y - vh / 2
        ).click().perform()
        print('CLICKXY:', x, y)

    def cmd_type(self, arg):
        selector, text = self._split_sel(arg)
        if not text:
            raise ValueError('usage: type <css-selector> <text>')
        text = text.replace('\\n', '\n').replace('\\t', '\t')
        el = self._find(selector)
        el.click()
        # Lexical's contenteditable swallows batched send_keys on this Firefox
        # build; type character by character so every keystroke is real.
        for ch in text:
            el.send_keys(ch)
            time.sleep(0.01)
        print('TYPED:', len(text), 'chars into', selector)

    def cmd_clear(self, arg):
        self._find(arg.strip()).clear()
        print('CLEARED:', arg.strip())

    def cmd_key(self, arg):
        selector, name = self._split_sel(arg)
        name = name or 'ENTER'
        key = KEY_NAMES.get(name.upper())
        if key is None:
            raise ValueError(f'unknown key {name!r}')
        self._find(selector).send_keys(key)
        print('KEY:', name)

    def cmd_select(self, arg):
        selector, value = self._split_sel(arg)
        select = Select(self._find(selector))
        if value.startswith('label:'):
            select.select_by_visible_text(value[6:])
        else:
            select.select_by_value(value)
        print('SELECTED:', value)

    def cmd_scroll(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains, ScrollOrigin

        selector, dy = self._split_sel(arg)
        dy = int(dy)
        ActionChains(self.driver).scroll_from_origin(
            ScrollOrigin.from_element(self._find(selector)), 0, dy
        ).perform()
        print('SCROLLED:', selector, dy)

    def cmd_keycombo(self, arg):
        """Real modifier combination, e.g. `keycombo #draft CONTROL+C`."""
        selector, combo = self._split_sel(arg)
        combo = combo.upper()
        *mods, final = combo.split('+')
        keys = [getattr(Keys, mod) for mod in mods]
        key = KEY_NAMES.get(final) if len(final) > 1 else final
        if key is None:
            raise ValueError(f'unknown key {final!r}')
        self._find(selector).send_keys(*keys, key)
        print('KEYCOMBO:', combo)

    def cmd_resize(self, arg):
        w, h = (int(x) for x in shlex.split(arg))
        self.driver.set_window_size(w, h)
        print('SIZE:', w, 'x', h)

    def cmd_shot(self, arg):
        path = self._shot_path(arg)
        self.driver.save_screenshot(str(path))
        print('SHOT:', path)

    def cmd_shotel(self, arg):
        selector, name = self._split_sel(arg)
        if not name:
            raise ValueError('usage: shotel <css-selector> <name>')
        path = self._shot_path(name + '_el')
        self._find(selector).screenshot(str(path))
        print('SHOTEL:', path)

    def cmd_hover(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        selector = arg.strip()
        ActionChains(self.driver).move_to_element(self._find(selector)).perform()
        print('HOVER:', selector)

    def cmd_context(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        selector = arg.strip()
        ActionChains(self.driver).context_click(self._find(selector)).perform()
        print('CONTEXTCLICK:', selector)

    def cmd_doubleclick(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        selector = arg.strip()
        ActionChains(self.driver).double_click(self._find(selector)).perform()
        print('DOUBLECLICK:', selector)

    def cmd_dragbetween(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        source, target = shlex.split(arg)
        ActionChains(self.driver).click_and_hold(self._find(source)).move_to_element(
            self._find(target)
        ).release().perform()
        print('DRAGBETWEEN:', source, '->', target)

    def cmd_dragtext(self, arg):
        """Press, move, release across an element, as a user selecting text.

        Offsets are relative to the element's centre and may be negative.
        """
        from selenium.webdriver.common.action_chains import ActionChains

        selector, x1, y1, x2, y2 = shlex.split(arg)
        el = self._find(selector)
        x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
        chain = ActionChains(self.driver)
        chain.move_to_element_with_offset(el, x1, y1).click_and_hold()
        chain.move_by_offset((x2 - x1) // 2, (y2 - y1) // 2)
        chain.move_by_offset((x2 - x1) // 2, (y2 - y1) // 2)
        chain.move_by_offset(x2 - x1 - 2 * ((x2 - x1) // 2), y2 - y1 - 2 * ((y2 - y1) // 2))
        chain.release().perform()
        print('DRAGTEXT:', selector, (x1, y1), '->', (x2, y2))

    def cmd_dragxy(self, arg):
        """Press at viewport (x1,y1), drag to (x2,y2), release. Pixels."""
        from selenium.webdriver.common.action_chains import ActionChains

        x1, y1, x2, y2 = (int(v) for v in shlex.split(arg))
        self._drag_viewport(x1, y1, x2, y2)
        print('DRAGXY:', (x1, y1), '->', (x2, y2))

    def _drag_viewport(self, x1, y1, x2, y2):
        from selenium.webdriver.common.actions.action_builder import ActionBuilder

        # W3C pointer origin "viewport": absolute CSS pixels, no dependence on
        # the body element's offset or the viewport-centre approximation.
        actions = ActionBuilder(self.driver)
        pointer = actions.pointer_action
        pointer.move_to_location(x1, y1)
        pointer.click_and_hold()
        steps = 4
        for i in range(1, steps + 1):
            pointer.move_to_location(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps)
        pointer.release()
        actions.perform()

    def cmd_selecttext(self, arg):
        """Select a literal text run inside an element with a real mouse drag."""
        parts = arg.split(None, 1)
        if len(parts) != 2:
            raise ValueError('usage: selecttext <css-selector> <literal text>')
        selector, needle = parts
        rect = self.driver.execute_script(
            """
            const [root, needle] = arguments;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let node, index = -1;
            while ((node = walker.nextNode())) {
              index = node.nodeValue.indexOf(needle);
              if (index >= 0) break;
            }
            if (!node || index < 0) return null;
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + needle.length);
            const rects = [...range.getClientRects()];
            if (!rects.length) return null;
            const first = rects[0], last = rects[rects.length - 1];
            return {x1: first.left + 2, y1: first.top + first.height / 2,
                    x2: last.right, y2: last.top + last.height / 2,
                    text: range.toString()};
            """,
            self._find(selector),
            needle,
        )
        if rect is None:
            raise LookupError(f'text run not found in {selector}: {needle!r}')
        self._drag_viewport(rect['x1'], rect['y1'], rect['x2'], rect['y2'])
        print('SELECTTEXT:', rect['text'])

    def cmd_dragdrop(self, arg):
        from selenium.webdriver.common.action_chains import ActionChains

        source, target = shlex.split(arg)
        ActionChains(self.driver).drag_and_drop(self._find(source), self._find(target)).perform()
        print('DRAGDROP:', source, '->', target)

    def cmd_file(self, arg):
        """Attach a real local file through an <input type=file>. Path must exist."""
        selector, path = self._split_sel(arg)
        target = Path(path).expanduser().resolve()
        if not target.is_file():
            raise FileNotFoundError(target)
        self._find(selector).send_keys(str(target))
        print('FILE:', target)

    def cmd_paste(self, arg):
        """Focus a field and press Ctrl+V, then report the resulting value."""
        selector, _ = self._split_sel(arg)
        el = self._find(selector)
        el.click()
        el.send_keys(Keys.CONTROL, 'v')
        time.sleep(0.2)
        value = el.get_property('value')
        print('PASTED VALUE:', value)

    def cmd_jsread(self, arg):
        """Read-only expression evaluated in the page; return value is printed."""
        print('JSREAD:', repr(self.driver.execute_script(f'return ({arg})')))

    def cmd_sleep(self, arg):
        time.sleep((float(arg) if arg.strip() else 300) / 1000)
        print('SLEPT')

    def cmd_quit(self, _):
        raise EOFError

    def dispatch(self, line: str) -> None:
        line = line.strip()
        if not line or line.startswith('#'):
            return
        command, _, arg = line.partition(' ')
        method = getattr(self, f'cmd_{command}', None)
        if method is None:
            raise ValueError(f'unknown command {command!r}; type help')
        method(arg)


HELP = """Commands (selectors are CSS unless noted):
  goto fixture|host|<url>     navigate (host reuses the saved official login URL)
  url | title | ready [sec]   page identity / load state
  wait <sel> [sec]            wait until visible
  text <sel>                  visible text
  html <sel> [maxchars]       outerHTML (read-only)
  attr <sel> <name>           attribute
  prop <sel> <name>           DOM property (value, checked, ...)
  visible <sel>               DISPLAYED / HIDDEN
  count <sel>                 element count
  click <sel>                 real mouse click
  clicktext <text>            click a visible button/link by its text
  type <sel> <text>           real keystrokes (\\n allowed; click focuses first)
  clear <sel>
  key <sel> ENTER|TAB|ESC|... real key press
  keycombo <sel> CONTROL+C    real modifier combination (CONTROL/SHIFT/ALT/META)
  select <sel> <value|label:text>   native <select>
  scroll <sel> <dy>           native wheel scroll over that element
  resize <w> <h>              viewport/window size
  shot <name>                 screenshot into --shots dir
  shotel <sel> <name>         screenshot of just that element
  hover <sel>                 move the mouse over an element (real hover)
  context <sel>               right-click
  doubleclick <sel>           double-click
  dragbetween <src> <dst>     press on src, drag to dst, release
  dragtext <sel> x1 y1 x2 y2  press/move/release over an element (offsets from centre)
  dragxy x1 y1 x2 y2          press/move/release at viewport pixels
  selecttext <sel> <text>     select a literal text run with a real mouse drag
  dragdrop <src> <dst>        HTML5 drag and drop
  file <sel> <path>           choose a real local file on an <input type=file>
  paste <sel>                 focus the field, press Ctrl+V, print its value
  jsread <expr>               read-only JS expression, value printed
  sleep <ms>                  wait
  quit                        close Firefox and exit
Screenshots are numbered and named for the test point (e.g. shot t1_after).
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', default='fixture', help='fixture | host | URL')
    parser.add_argument('--shots', default=str(rt.AUDIT_EVIDENCE))
    parser.add_argument('--headed', action='store_true', help='show the Firefox window')
    parser.add_argument('--size', default='1440x1000')
    parser.add_argument('--script', help='run commands from this file, then quit')
    parser.add_argument('-c', '--command', action='append', default=[], help='run one command')
    args = parser.parse_args()

    width, height = (int(x) for x in args.size.split('x'))
    with rt.firefox('gui-control', headless=not args.headed, size=(width, height)) as driver:
        ctl = Controller(driver, Path(args.shots))
        print(f'Firefox ready (headless={not args.headed}); shots -> {ctl.shots}')
        print('URL:', rt.open_target(driver, args.target) if args.target in ('fixture', 'host') else args.target)
        if args.target not in ('fixture', 'host'):
            driver.get(args.target)
            print('URL:', driver.current_url)

        if args.script:
            for line in Path(args.script).read_text().splitlines():
                print('>>>', line)
                ctl.dispatch(line)
            return 0

        if args.command:
            for line in args.command:
                print('>>>', line)
                ctl.dispatch(line)
            return 0

        print('Interactive controller. Type help for commands, quit to exit.')
        while True:
            try:
                line = input('gui> ')
            except EOFError:
                break
            try:
                ctl.dispatch(line)
            except EOFError:
                break
            except Exception as error:  # keep the session alive for the next probe
                print(f'ERROR: {type(error).__name__}: {error}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
