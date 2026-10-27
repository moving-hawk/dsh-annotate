#!/usr/bin/env python3
"""Open a historical session and dump assistant-row facts."""
import json
import shutil
import sys
import time

from selenium.webdriver.common.by import By

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL, SHOT_DIR  # noqa: E402


def open_session(driver, title_part):
    return driver.execute_script(
        """
        const part = arguments[0];
        const all = [...document.querySelectorAll('div,span,a,button,li')];
        const hit = all.find(el => el.children.length === 0 && (el.textContent||'').includes(part));
        if (!hit) return {ok:false, reason:'text not found'};
        const row = hit.closest('[data-row-key], [role="button"], a, li') || hit;
        row.click();
        return {ok:true, tag:row.tagName, key:row.getAttribute('data-row-key')};
        """,
        title_part,
    )


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.0)
        print("CLICK:", open_session(driver, "知乎UI重构与元素精简"))
        time.sleep(3.0)
        info = driver.execute_script(
            """
            const rows = [...document.querySelectorAll('[data-chat-flow-kind][data-chat-node-key]')];
            const kinds = {};
            for (const r of rows) kinds[r.getAttribute('data-chat-flow-kind')] = (kinds[r.getAttribute('data-chat-flow-kind')]||0)+1;
            const assistants = rows.filter(r => r.getAttribute('data-chat-flow-kind') === 'assistant');
            const sample = assistants.slice(-3).map(r => ({
              key: r.getAttribute('data-chat-node-key'),
              turn: r.getAttribute('data-chat-turn'),
              streaming: r.hasAttribute('data-streaming'),
              text: (r.innerText||'').slice(0,240)
            }));
            const seat = document.querySelector('[data-composer-seat]');
            const editable = seat ? seat.querySelector('[contenteditable="true"], textarea') : null;
            return {
              session: (document.querySelector('[data-conversation-session]')||{getAttribute:()=>null}).getAttribute('data-conversation-session'),
              kinds, assistants: assistants.length,
              sample,
              composerText: editable ? (editable.innerText || editable.value || '').slice(0,300) : null,
              pluginStyle: !!document.getElementById('dsh-annotate-style')
            };
            """
        )
        print(json.dumps(info, ensure_ascii=False, indent=2))
        driver.save_screenshot(str(SHOT_DIR / "probe2.png"))
        print("SHOT:", SHOT_DIR / "probe2.png")
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
