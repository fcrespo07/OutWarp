from __future__ import annotations

import threading

from outwarp.tray_win import clamp_to_work_area
from outwarp.ui_watchdog import UiWatchdog, dom_is_empty


class _Win:
    def __init__(self, js=1):
        self.js = js
        self.loaded: list[str] = []

    def evaluate_js(self, _code):
        if isinstance(self.js, Exception):
            raise self.js
        return self.js

    def load_url(self, url):
        self.loaded.append(url)


def test_clamp_keeps_menu_above_taskbar():
    work = (0, 0, 1920, 1040)
    assert clamp_to_work_area(1800, 1060, work) == (1800, 1040)
    assert clamp_to_work_area(1800, 500, work) == (1800, 500)
    assert clamp_to_work_area(-5, 2000, work) == (0, 1040)


def test_dom_is_empty():
    assert not dom_is_empty(_Win(3))
    assert dom_is_empty(_Win(0))
    assert dom_is_empty(_Win(None))
    assert dom_is_empty(_Win(RuntimeError("x")))


def test_boot_reloads_until_ready():
    w = _Win()
    ready = {"v": False}
    wd = UiWatchdog(w, "file:///ui", lambda: ready["v"], attempts=3, wait=0.01)
    wd._boot()
    assert w.loaded == ["file:///ui"] * 3


def test_boot_does_nothing_when_ready():
    w = _Win()
    UiWatchdog(w, "u", lambda: True, wait=0.01)._boot()
    assert w.loaded == []


def test_show_check_reloads_empty_page():
    w = _Win(0)
    wd = UiWatchdog(w, "u", lambda: True)
    done = threading.Event()
    orig = wd.reload
    wd.reload = lambda r: (orig(r), done.set())
    wd.check_on_show()
    assert done.wait(5)
    assert w.loaded == ["u"]


def test_boot_quiet_when_last_reload_works(caplog):
    w = _Win()
    calls = {"n": 0}

    def ready():
        calls["n"] += 1
        return len(w.loaded) >= 3

    UiWatchdog(w, "u", ready, attempts=3, wait=0.01)._boot()
    assert w.loaded == ["u"] * 3
    assert "still not ready" not in caplog.text
