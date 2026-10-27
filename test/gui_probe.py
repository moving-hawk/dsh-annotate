#!/usr/bin/env python3
"""Read-only probe of the live DSH Web GUI for dsh-annotate work.

Mints the local browser-session cookie from ~/.dsh/.credentials.yaml, opens the
app headless, and prints the facts we need (session id, chat rows, whether the
plugin installed its style/DOM). Screenshots go to the workspace.
"""
import base64
import hashlib
import hmac
import json
import os
import pathlib
import re
import shutil
import sys
import time

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.firefox_profile import FirefoxProfile
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

URL = "http://127.0.0.1:3080/"
SHOT_DIR = pathlib.Path("/home/zjh/Code/agent/dsh-annotate/.screenshots")
SHOT_DIR.mkdir(parents=True, exist_ok=True)


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def mint_cookie(authority: str = "127.0.0.1:3080"):
    yaml_text = (pathlib.Path.home() / ".dsh" / ".credentials.yaml").read_text()
    match = re.search(
        r"client-connection/browser-session:[\s\S]*?payload:[\s\S]*?secret:\s*([A-Za-z0-9_\-=+/]+)",
        yaml_text,
    )
    if not match:
        raise SystemExit("browser-session secret not found")
    secret = base64.urlsafe_b64decode(match.group(1) + "=" * (-len(match.group(1)) % 4))
    now = int(time.time() * 1000)
    payload = {
        "version": 1,
        "authority": authority,
        "issuedAt": now,
        "expiresAt": now + 86400000,
    }
    body = b64u(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(secret, body.encode(), hashlib.sha256).digest()
    value = f"v1.{body}.{b64u(sig)}"
    name = "dsh-auth-" + b64u(hashlib.sha256(authority.encode()).digest())
    return name, value


def make_driver():
    profile = FirefoxProfile()
    profile.set_preference("extensions.enabledScopes", 0)
    profile.set_preference("extensions.autoDisableScopes", 15)
    profile.set_preference("browser.startup.homepage", "about:blank")
    opts = Options()
    opts.binary_location = "/usr/lib/firefox/firefox"
    opts.add_argument("--headless")
    opts.profile = profile
    driver = webdriver.Firefox(service=Service(), options=opts)
    driver.set_window_size(1440, 1000)
    return driver, profile


def main():
    name, value = mint_cookie()
    driver, profile = make_driver()
    try:
        driver.get(URL)
        driver.add_cookie({"name": name, "value": value, "path": "/", "domain": "127.0.0.1"})
        driver.get(URL)
        time.sleep(2.5)
        print("URL:", driver.current_url)
        print("TITLE:", driver.title)

        info = driver.execute_script(
            """
            const body = document.body;
            const rows = [...document.querySelectorAll('[data-chat-flow-kind]')];
            const kinds = {};
            for (const r of rows) kinds[r.getAttribute('data-chat-flow-kind')] = (kinds[r.getAttribute('data-chat-flow-kind')]||0)+1;
            const seat = document.querySelector('[data-composer-seat]');
            return {
              session: (document.querySelector('[data-conversation-session]')||{}).getAttribute
                ? document.querySelector('[data-conversation-session]').getAttribute('data-conversation-session') : null,
              pluginStyle: !!document.getElementById('dsh-annotate-style'),
              pluginDom: document.querySelectorAll('[data-dsh-annotate]').length,
              kinds,
              rows: rows.length,
              turns: [...document.querySelectorAll('[data-chat-turn]')].map(e=>e.getAttribute('data-chat-turn')).slice(-6),
              seat: seat ? seat.getBoundingClientRect().toJSON() : null,
              textarea: !!document.querySelector('[data-composer-seat] textarea, [data-composer-seat] [contenteditable]'),
              bodyText: (body.innerText || '').slice(0, 400)
            };
            """
        )
        print(json.dumps(info, ensure_ascii=False, indent=2))
        driver.save_screenshot(str(SHOT_DIR / "probe.png"))
        print("SHOT:", SHOT_DIR / "probe.png")
    finally:
        driver.quit()
        shutil.rmtree(profile.path, ignore_errors=True)


if __name__ == "__main__":
    main()
