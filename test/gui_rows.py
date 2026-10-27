#!/usr/bin/env python3
"""Inspect transcript row kinds and the text surface of assistant steps."""
import json
import shutil
import sys
import time

sys.path.insert(0, "/home/zjh/Code/agent/dsh-annotate/test")
from gui_probe import make_driver, mint_cookie, URL  # noqa: E402
from gui_open_session import open_session  # noqa: E402


def dump(driver, label):
    data = driver.execute_script(
        """
        const rows = [...document.querySelectorAll('[data-chat-flow-kind]')];
        return rows.map(r => ({
          kind: r.getAttribute('data-chat-flow-kind'),
          key: r.getAttribute('data-chat-node-key'),
          turn: r.getAttribute('data-chat-turn'),
          hidden: r.hidden || r.offsetParent === null,
          text: (r.innerText || '').replace(/\\s+/g,' ').slice(0, 90)
        }));
        """
    )
    print(f"--- {label}: {len(data)} rows")
    for row in data:
        print(f"  {row['kind']:<16} turn={row['turn']:<4} hidden={row['hidden']!s:<5} key={str(row['key'])[:28]:<28} {row['text']}")


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2)
        open_session(driver, "知乎UI重构与元素精简")
        time.sleep(3)
        dump(driver, "initial")

        # Expand the last turn-process group and re-dump.
        driver.execute_script(
            """
            const groups = [...document.querySelectorAll('[data-step-process]')];
            const last = groups[groups.length-1];
            if (last) {
              const head = last.querySelector('button, [role="button"]') || last.firstElementChild;
              if (head) head.click();
            }
            return groups.length;
            """
        )
        time.sleep(1.2)
        dump(driver, "after expand")

        html = driver.execute_script(
            """
            const steps = [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')];
            const last = steps[steps.length-1];
            if (!last) return null;
            return last.outerHTML.slice(0, 4000);
            """
        )
        print("--- assistant-step outerHTML")
        print(html)
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
