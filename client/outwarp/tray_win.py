"""Windows-only fixes layered on top of pystray's win32 backend.

* The context menu is anchored to the work area, so the taskbar never covers
  its last entry.
* The "OutWarp keeps running in the background" balloon carries the tray icon
  as it is now (with the state dot), not the executable's static icon.

Both reach into pystray internals, so each one degrades to pystray's own
behaviour if those internals are not what we expect.
"""
from __future__ import annotations

import ctypes
import logging
import sys
from ctypes import wintypes
from typing import Any

log = logging.getLogger(__name__)

_NIM_MODIFY = 0x1
_NIF_INFO = 0x10
_NIIF_USER = 0x4
_NIIF_LARGE_ICON = 0x20
_MONITOR_DEFAULTTONEAREST = 2


class _MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


def clamp_to_work_area(
    x: int, y: int, work: tuple[int, int, int, int],
) -> tuple[int, int]:
    """Keep a menu anchor inside ``work`` = (left, top, right, bottom). The
    menu is bottom-aligned to the anchor, so a cursor resting on the taskbar
    would put the menu's last entry underneath it."""
    left, top, right, bottom = work
    return min(max(x, left), right), min(max(y, top), bottom)


def _work_area_at(x: int, y: int) -> tuple[int, int, int, int] | None:
    user32 = ctypes.windll.user32
    user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
    user32.MonitorFromPoint.restype = wintypes.HANDLE
    mon = user32.MonitorFromPoint(wintypes.POINT(x, y), _MONITOR_DEFAULTTONEAREST)
    info = _MONITORINFO()
    info.cbSize = ctypes.sizeof(_MONITORINFO)
    user32.GetMonitorInfoW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_MONITORINFO)]
    if not mon or not user32.GetMonitorInfoW(mon, ctypes.byref(info)):
        return None
    w = info.rcWork
    return w.left, w.top, w.right, w.bottom


def install_menu_fix(icon: Any) -> None:
    """Replace pystray's right-click handler with one that clamps the anchor."""
    if sys.platform != "win32":
        return
    try:
        from pystray._util import win32

        handlers = icon._message_handlers
        original = handlers[win32.WM_NOTIFY]
    except Exception:
        log.debug("tray menu fix unavailable", exc_info=True)
        return

    def _on_notify(wparam: int, lparam: int) -> None:
        if lparam != win32.WM_RBUTTONUP or not icon._menu_handle:
            return original(wparam, lparam)
        win32.SetForegroundWindow(icon._hwnd)
        point = wintypes.POINT()
        win32.GetCursorPos(ctypes.byref(point))
        x, y = point.x, point.y
        try:
            work = _work_area_at(x, y)
            if work is not None:
                x, y = clamp_to_work_area(x, y, work)
        except Exception:
            log.debug("tray menu: work area lookup failed", exc_info=True)
        hmenu, descriptors = icon._menu_handle
        index = win32.TrackPopupMenuEx(
            hmenu,
            win32.TPM_RIGHTALIGN | win32.TPM_BOTTOMALIGN | win32.TPM_RETURNCMD,
            x, y, icon._menu_hwnd, None,
        )
        if index > 0:
            descriptors[index - 1](icon)

    handlers[win32.WM_NOTIFY] = _on_notify


def notify_with_state_icon(icon: Any, body: str, title: str) -> bool:
    """Show a balloon whose icon is the tray icon's current image. False if
    it could not be done (the caller falls back to ``icon.notify``)."""
    if sys.platform != "win32":
        return False
    try:
        handle = icon._icon_handle
        if not handle:
            return False
        icon._message(
            _NIM_MODIFY, _NIF_INFO,
            szInfo=body, szInfoTitle=title,
            dwInfoFlags=_NIIF_USER | _NIIF_LARGE_ICON,
            hBalloonIcon=handle,
        )
        return True
    except Exception:
        log.debug("balloon with state icon failed", exc_info=True)
        return False
