"""Recover a window that came up blank.

When Windows starts OutWarp at logon, WebView2 can finish initialising before
the page has loaded (or load it into a renderer that never paints), leaving
an empty white window. The page tells Python when it has mounted
(``Api.ui_ready``); if that never happens, or the DOM is empty when the user
opens the window, we reload it.
"""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any

log = logging.getLogger(__name__)

_ROOT_CHILDREN_JS = (
    "(function(){var r=document.getElementById('root');"
    "return r ? r.childElementCount : -1;})()"
)


def dom_is_empty(window: Any, timeout: float = 3.0) -> bool:
    """True when the page has no rendered content, or does not answer."""
    result: list[Any] = []

    def _probe() -> None:
        try:
            result.append(window.evaluate_js(_ROOT_CHILDREN_JS))
        except Exception:
            result.append(None)

    t = threading.Thread(target=_probe, daemon=True, name="ui-probe")
    t.start()
    t.join(timeout)
    if not result:
        return True
    return not (isinstance(result[0], int) and result[0] > 0)


class UiWatchdog:
    def __init__(
        self,
        window: Any,
        url: str,
        is_ready: Callable[[], bool],
        *,
        attempts: int = 3,
        wait: float = 12.0,
    ) -> None:
        self._window = window
        self._url = url
        self._is_ready = is_ready
        self._attempts = attempts
        self._wait = wait
        self._lock = threading.Lock()
        self._stop = threading.Event()

    def reload(self, reason: str) -> None:
        log.warning("UI looks blank (%s): reloading the page", reason)
        try:
            self._window.load_url(self._url)
        except Exception:
            log.exception("could not reload the UI")

    def start(self) -> None:
        """Watch the first load: reload while the page has not reported in."""
        threading.Thread(target=self._boot, daemon=True, name="ui-watchdog").start()

    def stop(self) -> None:
        self._stop.set()

    def _boot(self) -> None:
        for _ in range(self._attempts):
            if self._stop.wait(self._wait):
                return
            if self._is_ready():
                return
            with self._lock:
                self.reload("page never reported ready")
        if self._stop.wait(self._wait) or self._is_ready():
            return
        log.error("UI still not ready after %d reloads", self._attempts)

    def check_on_show(self) -> None:
        """Called when the user opens the window from the tray."""
        def _run() -> None:
            if self._stop.is_set():
                return
            with self._lock:
                if not self._is_ready() or dom_is_empty(self._window):
                    self.reload("window opened with an empty page")

        threading.Thread(target=_run, daemon=True, name="ui-show-check").start()
