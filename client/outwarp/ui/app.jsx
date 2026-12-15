// OutWarp client — runtime app shell.
//
// Interactive UI built on the design tokens in styles.css; every control is
// wired to window.pywebview.api. Two looks from the original design: the
// consumer one by default, the "developer/instrument" one when
// settings.advanced = true.

const { useState, useEffect, useCallback, useRef } = React;

// ── pywebview bridge helpers ───────────────────────────────────────
function waitForBridge() {
  return new Promise((resolve) => {
    const tick = () => {
      // pywebview creates window.pywebview.api before it has attached the
      // Python methods to it (they arrive just before "pywebviewready"), so
      // checking only for the object lets the first call hit
      // "get_status is not a function". Wait until a real method exists.
      const api = window.pywebview && window.pywebview.api;
      if (api && typeof api.get_status === "function") return resolve(api);
      setTimeout(tick, 30);
    };
    tick();
  });
}

function useBridgeEvent(name, handler) {
  useEffect(() => {
    const wrapped = (e) => handler(e.detail);
    window.addEventListener(`outwarp:${name}`, wrapped);
    return () => window.removeEventListener(`outwarp:${name}`, wrapped);
  }, [handler]);
}

// ── formatters (shared.jsx, so the UI tests can load them) ─────────
const { fmtBps, fmtBytes, fmtAgo, fmtDuration } = window.OWfmt;
const fmtClock = (epoch) => {
  const d = new Date(epoch * 1000);  // local time, not UTC
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0")).join(":");
};

// ── Confirm modal ──────────────────────────────────────────────────
// Replaces window.confirm so destructive actions match the app's design.
// useConfirmState returns [confirm, dialogElement]: render the element inside
// the themed tree, then `await confirm({...})` resolves to a boolean.
// Keyboard focus for a modal while `open`: it moves to the dialog's last
// button (the main action; the first, Cancel, when `safeFirst` because the
// action destroys something), Tab cycles inside it, and on close it goes back to
// what had it, so keys never reach the page behind the overlay.
function useModalFocus(boxRef, open, safeFirst = false) {
  useEffect(() => {
    if (!open || !boxRef.current) return undefined;
    const box = boxRef.current;
    const prev = document.activeElement;
    const buttons = () => Array.from(box.querySelectorAll("button:not([disabled])"));
    const initial = buttons();
    if (initial.length) initial[safeFirst ? 0 : initial.length - 1].focus();
    const onKey = (e) => {
      if (e.key !== "Tab") return;
      const all = buttons();
      if (!all.length) return;
      const first = all[0], last = all[all.length - 1];
      if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (prev && prev.focus && document.contains(prev)) prev.focus();
    };
  }, [boxRef, open, safeFirst]);
}

const ConfirmDialog = ({ title, message, confirmLabel, cancelLabel, danger, onResult }) => {
  const boxRef = useRef(null);
  useModalFocus(boxRef, true, !!danger);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); onResult(false); }
      // A focused button already answers Enter with its own click.
      else if (e.key === "Enter" && !(e.target && e.target.tagName === "BUTTON")) { e.preventDefault(); onResult(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onResult]);
  return (
    <div className="ow-overlay ow-overlay--dim" onMouseDown={(e) => { if (e.target === e.currentTarget) onResult(false); }}>
      <div ref={boxRef} className="ow-modal" role="dialog" aria-modal="true"
        aria-labelledby={title ? "ow-confirm-title" : undefined} aria-describedby="ow-confirm-body">
        {title && <div id="ow-confirm-title" style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>{title}</div>}
        <div id="ow-confirm-body" style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.55 }}>{message}</div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
          <window.Btn kind="ghost" size="md" onClick={() => onResult(false)}>{cancelLabel}</window.Btn>
          <window.Btn kind={danger ? "danger" : "primary"} size="md" onClick={() => onResult(true)}>{confirmLabel}</window.Btn>
        </div>
      </div>
    </div>
  );
};

function useConfirmState() {
  const [pending, setPending] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => {
    setPending({ ...opts, resolve });
  }), []);
  const dialog = pending
    ? <ConfirmDialog {...pending} onResult={(val) => { pending.resolve(val); setPending(null); }}/>
    : null;
  return [confirm, dialog];
}

// ── App root ───────────────────────────────────────────────────────
// Samples the home chart keeps: one a second, three minutes (it was one).
const HISTORY_POINTS = 180;

function App() {
  const [api, setApi] = useState(null);
  const [status, setStatus] = useState("empty");
  const [profiles, setProfiles] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [stats, setStats] = useState({ tx_bps: 0, rx_bps: 0, tx_total: 0, rx_total: 0, session_start: 0, last_handshake: 0 });
  const [logs, setLogs] = useState([]);
  const [settings, setSettings] = useState({ language: "auto", theme: "auto", advanced: false, allow_tls_intercept: false });
  const [screen, setScreen] = useState("home");
  // Errors logged while another screen was open; cleared on opening the Log.
  const [unseenErrors, setUnseenErrors] = useState(0);
  const screenRef = useRef("home");
  useEffect(() => {
    screenRef.current = screen;
    if (screen === "logs") setUnseenErrors(0);
  }, [screen]);
  const [busyMsg, setBusyMsg] = useState("");
  const [connError, setConnError] = useState("");
  const [attemptInfo, setAttemptInfo] = useState({ attempt: 0, max_attempts: 0 });
  // Connect-progress hint emitted by the manager: "" between attempts,
  // "resolve"|"tls"|"wg"|"ws"|"done" while connecting. Drives the stepper.
  const [phase, setPhase] = useState("");
  // Which fallback rung carried the connection ({id, label, port}) or null.
  const [route, setRoute] = useState(null);
  const [ready, setReady] = useState(false);
  // Non-empty when bootstrap itself threw — the splash shows a retry instead of
  // spinning forever on a half-initialised bridge.
  const [bootError, setBootError] = useState("");
  // Frameless window chrome: caps tells us whether the host supports native
  // drag/edge-resize (Windows); maximized drives the max/restore glyph.
  const [caps, setCaps] = useState({ native_drag_resize: false, maximized: false });
  const [maximized, setMaximized] = useState(false);
  const [confirm, confirmDialog] = useConfirmState();
  // Rolling window of (rx_bps, tx_bps) samples for the Home throughput chart.
  // Fed from the outwarp:stats heartbeat (1 Hz) so the chart and the stat
  // cards never disagree. Capped at 60 samples ≈ 60 s of history.
  const [history, setHistory] = useState([]);
  // Startup integrity report (missing/empty critical files — typically a
  // Defender quarantine of wstunnel.exe). Computed once by Python and
  // fetched at bootstrap; user can dismiss for the session.
  const [integrity, setIntegrity] = useState({ ok: true, likely_av: false, issues: [] });
  const [integrityDismissed, setIntegrityDismissed] = useState(false);

  // Hostile-network detection. Populated by the `outwarp:hostile` event the
  // Python side emits from Tunnel.connect() when detect_hostile_network()
  // flags DNS interception. Cleared when the user dismisses or when a
  // successful disconnect/import resets the relevant state.
  const [hostile, setHostile] = useState(null);
  const [hostileDismissed, setHostileDismissed] = useState(false);
  // "Check for updates on startup": one check once the bridge is up; a newer
  // version is flagged in the sidebar (it used to check only when Settings
  // was opened, despite the setting's name).
  const [updateAvail, setUpdateAvail] = useState("");
  const updateChecked = useRef(false);

  // bootstrap
  useEffect(() => {
    waitForBridge().then(async (a) => {
      setApi(a);
      try {
        const [s, ps, st, lg, wc, ig] = await Promise.all([
          a.get_status(), a.list_profiles(), a.get_settings(), a.get_logs(0),
          a.get_window_caps(),
          // get_integrity is new in 0.4.0; tolerate older Python that hasn't
          // shipped yet (dev/test contexts) so a missing method doesn't break
          // bootstrap entirely.
          a.get_integrity ? a.get_integrity() : Promise.resolve(null),
        ]);
        setStatus(s.status);
        setActiveId(s.active_profile_id);
        setStats(s.stats);
        setConnError(s.error || "");
        setAttemptInfo({ attempt: s.attempt || 0, max_attempts: s.max_attempts || 0 });
        setPhase(s.phase || "");
        setRoute(s.route || null);
        setProfiles(ps);
        setSettings(st);
        setLogs(lg);
        if (wc) { setCaps(wc); setMaximized(!!wc.maximized); }
        if (ig) setIntegrity(ig);
        setReady(true);
        try { a.ui_ready?.(); } catch (_) {}
      } catch (e) {
        try { a?.report_ui_error?.(`bootstrap failed: ${(e && (e.stack || e.message)) || e}`); } catch (_) {}
        setBootError(String((e && e.message) || e));
      }
    });
  }, []);

  useBridgeEvent("status", useCallback((d) => {
    setStatus(d.status);
    setActiveId(d.active_profile_id);
    setConnError(d.error || "");
    setAttemptInfo({ attempt: d.attempt || 0, max_attempts: d.max_attempts || 0 });
    setPhase(d.phase || "");
    if ("route" in d) setRoute(d.route || null);
    if (d.status === "connected" || d.status === "disconnected" || d.status === "empty") setBusyMsg("");
  }, []));
  useBridgeEvent("stats", useCallback((d) => {
    setStats(d);
    setHistory((h) => {
      const next = h.concat({ rx: d.rx_bps || 0, tx: d.tx_bps || 0, lat: d.latency_ms || 0 });
      return next.length > HISTORY_POINTS ? next.slice(-HISTORY_POINTS) : next;
    });
  }, []));
  useBridgeEvent("log",     useCallback((e) => {
    setLogs((l) => [...l.slice(-1999), e]);
    if (e && e.level === "error" && screenRef.current !== "logs") setUnseenErrors((n) => n + 1);
  }, []));
  useBridgeEvent("settings", useCallback((d) => setSettings(d), []));
  useBridgeEvent("hostile", useCallback((d) => {
    if (d && d.detected) {
      setHostile({ reason: d.reason || "", mode: d.mode || "auto" });
      setHostileDismissed(false);
    } else {
      setHostile(null);
    }
  }, []));
  useBridgeEvent("window",   useCallback((d) => setMaximized(!!d.maximized), []));
  // Tray "View logs" → jump to a screen from the Python side.
  useBridgeEvent("navigate", useCallback((d) => { if (d && d.screen) setScreen(d.screen); }, []));

  // Reset the throughput history whenever the tunnel isn't actively
  // transferring — leaving stale samples on screen after a disconnect would
  // be lying about what's happening now.
  useEffect(() => {
    if (status !== "connected") setHistory([]);
  }, [status]);

  // JS-side poll — same reasoning as the server: evaluate_js from a Python
  // background thread can be silently dropped on some platform/backend
  // combinations. Polling from JS guarantees the connection state and stats
  // stay live regardless of threading or window-focus throttling.
  useEffect(() => {
    if (!api) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      try {
        const s = await api.get_status();
        setStatus(s.status);
        setActiveId(s.active_profile_id);
        setStats(s.stats);
        setConnError(s.error || "");
        setAttemptInfo({ attempt: s.attempt || 0, max_attempts: s.max_attempts || 0 });
        setPhase(s.phase || "");
        setRoute(s.route || null);
      } catch (_) {}
      if (alive) setTimeout(tick, 1000);
    };
    setTimeout(tick, 1000);
    return () => { alive = false; };
  }, [api]);

  // resolve theme
  const isDark = settings.theme === "dark" ||
    (settings.theme === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
  const theme = isDark ? "dark" : "light";

  // language strings
  const lang = window.OWi18n.resolveLang(settings.language, window.OWi18n.systemLangs());
  const T = window.OWi18n.stringsFor(window.STR, lang);
  useEffect(() => {
    // Lets the browser pick the right CJK glyph variants for the language.
    document.documentElement.lang = lang;
    if (api && api.set_ui_language) api.set_ui_language(lang);
  }, [api, lang]);
  // A file dropped where no drop zone takes it would make the webview open it
  // in place of the app (an .owcfg shown as raw JSON, private key included).
  useEffect(() => {
    const block = (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) e.preventDefault(); };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => { window.removeEventListener("dragover", block); window.removeEventListener("drop", block); };
  }, []);

  const active = profiles.find((p) => p.active) || profiles.find((p) => p.id === activeId)
    || profiles[0] || null;

  const onConnect = async () => {
    if (!api) return;
    setBusyMsg(T.connecting);
    const r = await api.connect(activeId);
    if (!r.ok) setBusyMsg(r.error || T.error);
  };
  const onDisconnect = async () => api?.disconnect();
  const onReconnect = async () => api?.reconnect();

  const onImport = async (text) => {
    if (!api) return { ok: false };
    return api.import_profile(text);
  };
  const refreshProfiles = async () => {
    if (!api) return;
    const ps = await api.list_profiles();
    setProfiles(ps);
  };
  // The tray, the TUI or `outwarp profile use` can switch profiles too; the
  // status event carries the new id, so follow it.
  useEffect(() => { refreshProfiles(); }, [api, activeId]);
  const onRemoveProfile = async (profile) => {
    if (!api || !profile) return;
    const ok = await confirm({
      title: T.profiles_removeTitle,
      message: T.profiles_removeConfirm.replace("{name}", profile.name),
      confirmLabel: T.profiles_remove,
      cancelLabel: T.cancel,
      danger: true,
    });
    if (!ok) return { ok: false };
    const r = await api.remove_profile(profile.id);
    if (r && r.ok) setActiveId(r.active_profile_id);
    await refreshProfiles();
    return r;
  };
  // One tunnel at a time: switching disconnects the current one (confirmed
  // when it is up) and leaves the new profile disconnected.
  const onSwitchProfile = async (profile) => {
    if (!api || !profile) return { ok: false };
    if (status === "connected" || status === "connecting" || status === "reconnecting") {
      const ok = await confirm({
        title: T.profiles_switchTitle,
        message: T.profiles_switchConfirm.replace("{name}", profile.name),
        confirmLabel: T.profiles_use,
        cancelLabel: T.cancel,
      });
      if (!ok) return { ok: false };
    }
    const r = await api.set_active_profile(profile.id);
    if (r && r.ok) setActiveId(profile.id);
    await refreshProfiles();
    return r;
  };

  // onSetting returns the bridge result so children can show an inline error
  // when a side-effecting setting (kill_switch / start_at_boot) fails. The
  // persisted value is rolled back server-side and re-broadcast via
  // outwarp:settings, so the toggle's visual state recovers on its own.
  const onSetting = async (k, v) => {
    if (!api) return { ok: false, error: "no bridge" };
    return api.set_settings({ [k]: v });
  };

  useEffect(() => {
    if (!ready || !api || updateChecked.current || !settings.check_updates_on_start) return;
    updateChecked.current = true;
    api.check_for_updates().then((r) => { if (r && r.available && r.latest) setUpdateAvail(r.latest); }).catch(() => {});
  }, [ready, api, settings.check_updates_on_start]);

  // Hold the first paint until the bridge has answered — otherwise the app
  // briefly renders the "empty / import" screen even when a profile exists.
  // The title bar renders in both states so the window stays draggable and
  // closable while the bridge is still warming up.
  if (!ready) {
    return (
      <div data-theme={theme} className="ow-root">
        <TitleBar T={T} api={api} caps={caps} maximized={maximized}/>
        <div style={{ flex: 1, display: "grid", placeItems: "center", minHeight: 0, padding: 24 }}>
          {bootError ? (
            <div style={{ maxWidth: 460, textAlign: "center" }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{T.bootError}</div>
              <pre style={{ marginTop: 12, maxHeight: 140, overflow: "auto", textAlign: "left", background: "var(--bg-sunk)", border: "1px solid var(--line)", borderRadius: 8, padding: 12, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-2)", whiteSpace: "pre-wrap" }}>{bootError}</pre>
              <window.Btn kind="primary" size="md" onClick={() => window.location.reload()} style={{ marginTop: 14 }}>{T.retry}</window.Btn>
            </div>
          ) : (
            <window.WSLogoMark size={40}/>
          )}
        </div>
        {caps.native_drag_resize && !maximized && <ResizeHandles api={api}/>}
      </div>
    );
  }

  return (
    <div data-theme={theme} className="ow-root">
      <TitleBar T={T} api={api} caps={caps} maximized={maximized}/>
      {!integrity.ok && !integrityDismissed && (
        <IntegrityBanner T={T} api={api} report={integrity} onDismiss={() => setIntegrityDismissed(true)}/>
      )}
      {hostile && !hostileDismissed && (
        <HostileBanner T={T} report={hostile} onDismiss={() => setHostileDismissed(true)}/>
      )}
      <div className="ow-body">
        <Sidebar
          T={T}
          screen={screen}
          onScreen={setScreen}
          status={status}
          profileName={active?.name}
          profiles={profiles}
          activeId={active?.id}
          onSwitch={onSwitchProfile}
          advanced={!!settings.advanced}
          update={updateAvail}
          unseenErrors={unseenErrors}
        />
        <main style={{ overflow: "auto", padding: "28px 36px 36px", minWidth: 0 }} className="ws-scroll">
          {screen === "home" && (
            <Home
              T={T}
              lang={lang}
              status={status}
              active={active}
              stats={stats}
              history={history}
              advanced={!!settings.advanced}
              busyMsg={busyMsg}
              connError={connError}
              attemptInfo={attemptInfo}
              phase={phase}
              onConnect={onConnect}
              onDisconnect={onDisconnect}
              onReconnect={onReconnect}
              onImport={() => setScreen("import")}
              onLogs={() => setScreen("logs")}
              onSettings={() => setScreen("settings")}
              route={route}
              killSwitch={!!settings.kill_switch}
              profiles={profiles}
              onSwitch={onSwitchProfile}
              api={api}
              onImported={async (p) => { setActiveId(p.id); await refreshProfiles(); }}
            />
          )}
          {screen === "import"  && <Import T={T} api={api} active={active} profiles={profiles} confirm={confirm} onImported={async (p) => { setActiveId(p.id); await refreshProfiles(); setScreen("home"); }} onRemove={onRemoveProfile} onSwitch={onSwitchProfile} onProfilesChanged={refreshProfiles}/>}
          {screen === "logs"     && <Logs T={T} logs={logs} api={api} onClear={() => setLogs([])}/>}
          {screen === "settings" && <Settings T={T} api={api} settings={settings} onSetting={onSetting}/>}
          {screen === "about"    && <About T={T} api={api} settings={settings}/>}
        </main>
      </div>
      {caps.native_drag_resize && !maximized && <ResizeHandles api={api}/>}
      {confirmDialog}
    </div>
  );
}

// ── Integrity banner ──────────────────────────────────────────────
// Shown at the top of the window when api.get_integrity() reports any
// missing/empty critical file. The most common trigger is Windows
// Defender quarantining wstunnel.exe (a long-standing false positive);
// the banner shows the AV-specific guidance when `likely_av` is set.
const IntegrityBanner = ({ T, api, report, onDismiss }) => {
  const [open, setOpen] = useState(false);
  const issues = Array.isArray(report?.issues) ? report.issues : [];
  const headline = report?.likely_av ? T.integrity_av : T.integrity_generic;
  const cta = report?.likely_av ? T.integrity_av_cta : null;
  return (
    <div className="ow-integrity" role="alert" aria-live="polite">
      <div className="ow-integrity-row">
        <span className="ow-integrity-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </span>
        <div className="ow-integrity-text">
          <div className="ow-integrity-headline">{headline}</div>
          {cta && <div className="ow-integrity-cta">{cta}</div>}
        </div>
        <div className="ow-integrity-actions">
          <button className="ow-integrity-btn" onClick={() => setOpen((v) => !v)}>
            {open ? T.integrity_hide : T.integrity_details}
          </button>
          {report?.likely_av && (
            <button
              className="ow-integrity-btn"
              onClick={() => api?.open_url("https://github.com/fcrespo07/OutWarp#windows-defender")}
            >
              {T.integrity_help}
            </button>
          )}
          <button className="ow-integrity-btn ow-integrity-btn--ghost" onClick={onDismiss} aria-label={T.integrity_dismiss}>
            ×
          </button>
        </div>
      </div>
      {open && issues.length > 0 && (
        <ul className="ow-integrity-list">
          {issues.map((it, i) => (
            <li key={i}>
              <span className="ow-integrity-tag">{it.kind}</span>
              <code>{it.name}</code>
              {it.path && <span className="ow-integrity-path"> — {it.path}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ── Hostile-network banner ────────────────────────────────────────
// Surfaces detect_hostile_network() hits to the user. Two flavours:
//   - mode "auto" → Python already applied the DNS-bypass flags; banner
//     informs the user it happened (no action needed).
//   - mode "off"  → user disabled bypass; banner suggests flipping it to "on"
//     if the connection keeps failing.
// Mode "on" is silent: the user opted in and we don't need to warn them.
const HostileBanner = ({ T, report, onDismiss }) => {
  const headline = T.hostile_headline;
  // mode "auto" is purely informational — the bypass already happened, so render
  // it in the brand/info palette with a shield icon, distinct from the orange
  // warning-triangle IntegrityBanner (which signals files the user must repair).
  const isInfo = report.mode === "auto";
  const body = isInfo ? T.hostile_auto_on : T.hostile_auto_off;
  return (
    <div className={isInfo ? "ow-integrity ow-hostile" : "ow-integrity"} role="alert" aria-live="polite">
      <div className="ow-integrity-row">
        <span className="ow-integrity-icon" aria-hidden="true">
          {isInfo ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>
              <path d="m9 12 2 2 4-4"/>
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>
              <line x1="12" y1="9" x2="12" y2="13"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          )}
        </span>
        <div className="ow-integrity-text">
          <div className="ow-integrity-headline">{headline}</div>
          <div className="ow-integrity-cta">{body}</div>
          {report.reason && (
            <div className="ow-integrity-cta" style={{ opacity: 0.75, marginTop: 2 }}>
              <code style={{ fontSize: 11 }}>{report.reason}</code>
            </div>
          )}
        </div>
        <div className="ow-integrity-actions">
          <button className="ow-integrity-btn ow-integrity-btn--ghost" onClick={onDismiss} aria-label={T.hostile_dismiss}>
            ×
          </button>
        </div>
      </div>
    </div>
  );
};

// ── Custom title bar (frameless window chrome) ─────────────────────
// The native OS title bar is hidden (frameless=True); this draws one in the
// app's palette. Dragging + double-click-maximize + edge-resize are native on
// Windows (api.window_start_move / window_start_resize → WM_NCLBUTTONDOWN);
// elsewhere the drag region uses pywebview's built-in "pywebview-drag-region".
const TitleBar = ({ T, api, caps, maximized }) => {
  const native = !!caps.native_drag_resize;

  const onDragMouseDown = (e) => {
    if (e.button !== 0 || !native || !api) return;
    // Let clicks on the window buttons through (they're outside this element,
    // but guard anyway) and hand the press to the OS move loop.
    api.window_start_move();
  };
  // Native caption already handles double-click; only wire it for the
  // drag-region fallback so non-Windows still gets double-click-to-maximize.
  const onDragDoubleClick = () => { if (!native && api) api.window_toggle_maximize(); };

  return (
    <div className="ow-titlebar">
      <div
        className={native ? "ow-titlebar-drag" : "ow-titlebar-drag pywebview-drag-region"}
        onMouseDown={onDragMouseDown}
        onDoubleClick={onDragDoubleClick}
      >
        <window.WSWordmark size={13} color="var(--text)" accent="var(--brand)"/>
      </div>
      <div className="ow-titlebar-controls">
        <button className="ow-winbtn" title={T.win_minimize} aria-label={T.win_minimize}
          onClick={() => api && api.window_minimize()}>
          <svg width="11" height="11" viewBox="0 0 12 12"><line x1="2" y1="6.5" x2="10" y2="6.5" stroke="currentColor" strokeWidth="1.1"/></svg>
        </button>
        <button className="ow-winbtn" title={maximized ? T.win_restore : T.win_maximize} aria-label={maximized ? T.win_restore : T.win_maximize}
          onClick={() => api && api.window_toggle_maximize()}>
          {maximized ? (
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1">
              <rect x="2" y="3.5" width="6" height="6"/><path d="M4 3.5 V2 H10 V8 H8.5"/>
            </svg>
          ) : (
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1">
              <rect x="2.2" y="2.2" width="7.6" height="7.6"/>
            </svg>
          )}
        </button>
        <button className="ow-winbtn close" title={T.win_close} aria-label={T.win_close}
          onClick={() => api && api.window_close()}>
          <svg width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.1"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>
        </button>
      </div>
    </div>
  );
};

// Invisible native edge/corner grips for the frameless window (Windows only).
// mousedown hands the matching hit-test code to the OS resize loop.
const RESIZE_EDGES = ["t", "b", "l", "r", "tl", "tr", "bl", "br"];
const ResizeHandles = ({ api }) => (
  <>
    {RESIZE_EDGES.map((edge) => (
      <div key={edge} className={`ow-resize-h ${edge}`}
        onMouseDown={(e) => { if (e.button === 0 && api) { e.preventDefault(); api.window_start_resize(edge); } }}/>
    ))}
  </>
);

// ── Sidebar ──────────────────
// Day-to-day destinations on top; Settings and About sit apart at the bottom.
// Each row can carry a small badge: tunnel state on Connection, new errors on
// the Log, a pending update on Settings. The profile card opens a switcher.
const NAV_MAIN = [
  ["home",     "nav_home",     "M3 11 L12 3 L21 11 M5 10 V20 H19 V10"],
  ["import",   "nav_profiles", "M12 8 m-4 0 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0 M4 21 C4 16 8 14 12 14 C16 14 20 16 20 21"],
  ["logs",     "nav_logs",     "M5 4 H19 V20 H5 Z M8 8 H16 M8 12 H16 M8 16 H13"],
];
const NAV_FOOT = [
  // Sliders: the previous dot-with-four-ticks did not read as "settings".
  ["settings", "nav_settings", "M4 6 H13 M17 6 H20 M15 4 V8 M4 12 H7 M11 12 H20 M9 10 V14 M4 18 H14 M18 18 H20 M16 16 V20"],
  ["about",    "nav_about",    "M3 12 a9 9 0 1 1 18 0 a9 9 0 1 1 -18 0 M12 11 V16 M12 8 V8.01"],
];
const NavBadge = ({ tone, count }) => (
  <span className={`ow-badge ow-badge--${tone}${count ? " ow-badge--count" : ""}`} aria-hidden="true">{count ? (count > 9 ? "9+" : count) : ""}</span>
);

const SidebarProfile = ({ T, profiles, activeId, profileName, tone, pulse, label, advanced, onSwitch, onManage }) => {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const list = profiles || [];
  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <button type="button" className="ow-sidebar-foot ow-sidebar-foot--btn" onClick={() => setOpen((o) => !o)}
        aria-expanded={open} aria-haspopup="menu" title={`${T.profile}: ${profileName || T.profile_none} · ${label}`}
        style={{
          appearance: "none", font: "inherit", color: "inherit", textAlign: "left", cursor: "pointer", width: "100%",
          padding: 12, borderRadius: advanced ? 0 : 12, background: "var(--bg-sunk)",
          border: "1px solid " + (advanced ? "var(--line-strong)" : "var(--line)"),
        }}>
        <div className="ow-sidebar-foot-text ow-sidebar-foot-head" style={{ fontSize: 11, fontWeight: 500, color: "var(--text-3)", letterSpacing: ".06em", textTransform: "uppercase" }}>
          <span style={{ flex: 1 }}>{T.profile}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 14l5-5 5 5"/></svg>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
          <window.StatusDot tone={tone} pulse={pulse}/>
          <div className="ow-sidebar-foot-text" style={{ fontSize: 13, fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{profileName || T.profile_none}</div>
        </div>
        <div className="ow-sidebar-foot-text" style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2, fontFamily: "var(--font-mono)" }}>{label}</div>
      </button>
      {open && (
        <div className="ow-pop ow-pop--up" role="menu">
          {list.map((p) => {
            const on = p.id === activeId;
            return (
              <button key={p.id} type="button" role="menuitemradio" aria-checked={on} className="ow-pop-item"
                onClick={() => { setOpen(false); if (!on) onSwitch(p); }}>
                <window.StatusDot tone={on ? tone : "neutral"} pulse={on && pulse}/>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                  <span style={{ display: "block", fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{p.endpoint}</span>
                </span>
                {on && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10"/></svg>}
              </button>
            );
          })}
          {list.length > 0 && <div className="ow-pop-sep"/>}
          <button type="button" role="menuitem" className="ow-pop-item" onClick={() => { setOpen(false); onManage(); }}>{T.home_manage}</button>
        </div>
      )}
    </div>
  );
};

const Sidebar = ({ T, screen, onScreen, status, profileName, profiles, activeId, onSwitch, advanced, update, unseenErrors }) => {
  const tone =
    status === "connected" ? "good" :
    (status === "connecting" || status === "reconnecting") ? "warn" :
    status === "error" ? "bad" : "neutral";
  const label =
    status === "connected" ? T.connected :
    status === "connecting" ? T.connecting :
    status === "reconnecting" ? T.reconnecting :
    status === "error" ? T.error :
    status === "empty" ? T.notConnected : T.disconnected;
  const pulse = status === "connecting" || status === "reconnecting" || status === "connected";

  // Badge per row: [tone, count]; the title carries the same news in words.
  const badgeFor = (id) => {
    if (id === "home" && status !== "empty" && status !== "disconnected") return { tone, text: label };
    if (id === "logs" && unseenErrors > 0) return { tone: "bad", count: unseenErrors };
    if (id === "settings" && update) return { tone: "brand", text: T.upd_sidebar.replace("{v}", update) };
    return null;
  };
  const renderNav = ([id, key, d], i, offset) => {
    const lbl = T[key];
    const active = id === screen;
    const badge = badgeFor(id);
    const hint = badge && badge.text ? `${lbl} · ${badge.text}` : lbl;
    return (
      <button key={id} onClick={() => onScreen(id)}
        className={`ow-nav${active ? " is-active" : ""}`}
        title={hint} aria-label={hint} aria-current={active ? "page" : undefined}
        style={{
          appearance: "none", border: "none", font: "inherit", textAlign: "left", width: "100%",
          display: advanced ? "grid" : "flex",
          gridTemplateColumns: advanced ? "auto 1fr auto" : undefined,
          alignItems: "center", gap: 10,
          padding: "9px 10px",
          borderRadius: advanced ? 0 : 8,
          fontSize: 13, fontWeight: active ? 600 : 500,
        }}>
        <span style={{ position: "relative", display: "inline-flex" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={active ? "var(--brand)" : "var(--text-3)"} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d={d}/>
          </svg>
          {badge && <NavBadge tone={badge.tone} count={badge.count}/>}
        </span>
        <span className="ow-nav-label">{lbl}</span>
        {!advanced && id === "settings" && update && <span className="ow-nav-label ow-nav-chip">{"↑ " + update}</span>}
        {advanced && <span className="ow-nav-num" style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-3)" }}>0{i + offset + 1}</span>}
      </button>
    );
  };

  return (
    <aside className="ow-sidebar" style={{
      background: "var(--bg-2)",
      borderRight: advanced ? "1px solid var(--line-strong)" : "1px solid var(--line)",
      display: "flex", flexDirection: "column", padding: "22px 14px",
    }}>
      {/* Wordmark moved to the window title bar (frameless chrome). */}
      {advanced && (
        <div style={{ padding: "0 8px 14px", fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-3)", letterSpacing: ".08em", textTransform: "uppercase" }}>
          dev mode
        </div>
      )}

      <nav style={{ display: "flex", flexDirection: "column", gap: advanced ? 0 : 2 }}>
        {NAV_MAIN.map((it, i) => renderNav(it, i, 0))}
      </nav>

      <nav className="ow-nav-foot" style={{ display: "flex", flexDirection: "column", gap: advanced ? 0 : 2, marginTop: "auto", marginBottom: 12 }}>
        {NAV_FOOT.map((it, i) => renderNav(it, i, NAV_MAIN.length))}
      </nav>

      <SidebarProfile T={T} profiles={profiles} activeId={activeId} profileName={profileName}
        tone={tone} pulse={pulse} label={label} advanced={advanced}
        onSwitch={onSwitch} onManage={() => onScreen("import")}/>
    </aside>
  );
};

// ── Home ───────────────────────────────────────────────────────────
const Home = (props) => {
  const { T, status, active, busyMsg, connError, attemptInfo, phase, onReconnect, onImport, onLogs } = props;
  if (status === "empty" || !active) {
    return <EmptyHome T={T} api={props.api} onImport={onImport} onImported={props.onImported}/>;
  }
  if (status === "connected") return <ConnectedHome {...props}/>;
  if (status === "connecting" || status === "reconnecting") {
    return <ConnectingHome T={T} active={active} busyMsg={busyMsg} reconnecting={status === "reconnecting"} attemptInfo={attemptInfo} phase={phase} onCancel={props.onDisconnect}/>;
  }
  if (status === "error") return <ErrorHome T={T} active={active} connError={connError} killSwitch={props.killSwitch} profiles={props.profiles} onReconnect={onReconnect} onDisconnect={props.onDisconnect} onImport={onImport} onLogs={onLogs} onSwitch={props.onSwitch}/>;
  return <DisconnectedHome {...props}/>;
};

// The card says "drop the .owcfg here", so dropping one has to import it
// (it used to do nothing).
const EmptyHome = ({ T, api, onImport, onImported }) => {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const onDrop = async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (!f || !api || busy) return;
    setError("");
    setBusy(true);
    try {
      const r = await api.import_profile(await f.text());
      if (r && r.ok) onImported(r.profile);
      else setError((r && r.error) || T.errorUnknown);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
  <div className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 720 }}>
    <Header title={T.welcomeTitle} sub={T.welcomeSub}/>
    <section onDragOver={(e) => e.preventDefault()} onDrop={onDrop}
      style={{ background: "var(--bg-2)", border: "1.5px dashed var(--line-strong)", borderRadius: "var(--radius-lg)", padding: 36, textAlign: "center" }}>
      <div style={{ width: 56, height: 56, borderRadius: 14, background: "color-mix(in srgb, var(--brand) 12%, transparent)", color: "var(--brand)", display: "grid", placeItems: "center", margin: "0 auto" }}>
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16 V4 M6 10 L12 4 L18 10"/><path d="M4 20 H20"/></svg>
      </div>
      <div style={{ fontSize: 16, fontWeight: 600, marginTop: 12 }}>{T.importDrop}</div>
      <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>{T.importHint}</div>
      <div style={{ marginTop: 18 }}>
        <window.Btn kind="primary" size="md" onClick={onImport} disabled={busy}>{T.importFile}</window.Btn>
      </div>
      {error && <div role="alert" style={{ marginTop: 14, fontSize: 12.5, color: "var(--brand-bad)" }}>{error}</div>}
    </section>
    {/* First launch with nothing to import: say where the file comes from. */}
    <div className="ow-hint">
      <span style={{ color: "var(--text-3)" }}>{HomeIcon(<><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></>, 18)}</span>
      <span><b>{T.empty_noFileTitle}</b> {T.empty_noFileBody}</span>
    </div>
  </div>
  );
};

// A menu to switch to another profile without going through the Profiles
// screen; with only one profile it links to Profiles to import another.
const ProfileSwitcher = ({ T, active, profiles, onSwitch, onManage }) => {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const list = profiles || [];
  const others = list.filter((p) => p.id !== active.id);
  return (
    <div ref={boxRef} style={{ position: "relative", display: "inline-block" }}>
      <window.Btn kind="ghost" size="md" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu"
        icon={HomeIcon(<><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></>, 14)}>
        {T.home_switch}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ marginLeft: 2 }}><path d="M6 9l6 6 6-6"/></svg>
      </window.Btn>
      {open && (
        <div className="ow-pop" role="menu" style={{ textAlign: "left" }}>
          {(others.length ? list : []).map((p) => {
            const on = p.id === active.id;
            return (
            <button key={p.id} type="button" role="menuitemradio" aria-checked={on} className="ow-pop-item"
              onClick={() => { setOpen(false); if (!on) onSwitch(p); }}>
              <window.StatusDot tone="neutral"/>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                <span style={{ display: "block", fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{p.endpoint}</span>
              </span>
              {on && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>}
            </button>
            );
          })}
          {others.length > 0 && <div className="ow-pop-sep"/>}
          <button type="button" role="menuitem" className="ow-pop-item" onClick={() => { setOpen(false); onManage(); }}>{T.home_manage}</button>
        </div>
      )}
    </div>
  );
};

// What the user wants to know about the connection before and while it is
// up. Replaces three static marketing tiles, one of which ("pinned
// certificate, no dynamic DNS") was false for CA-verified profiles.
const DetailItem = ({ icon, k, v, action, tone }) => (
  <div className="ow-detail">
    <div className="ow-detail-ic" style={tone ? { color: tone } : undefined}>{icon}</div>
    <div style={{ minWidth: 0 }}>
      <div className="ow-detail-k">{k}</div>
      <div className="ow-detail-v" title={typeof v === "string" ? v : undefined}>{v}</div>
    </div>
    {action || <span/>}
  </div>
);
const ConnectionDetails = ({ T, active, killSwitch, route, onSettings }) => (
  <section className="ow-card ow-card--md" style={{ padding: "6px 18px 4px" }}>
    <div style={{ fontSize: 11, color: "var(--text-3)", letterSpacing: ".06em", textTransform: "uppercase", fontWeight: 600, padding: "12px 0 2px" }}>{T.home_details}</div>
    <div className="ow-details">
      <DetailItem icon={<IconRoute size={15}/>} k={T.home_server} v={active.endpoint}/>
      <DetailItem icon={<IconLock size={15}/>} k={T.home_security} v={active.tls_verify === "ca" ? T.sec_ca : T.sec_pin} tone="var(--brand-2)"/>
      <DetailItem icon={<IconShield size={15}/>} k={T.home_killSwitch} v={killSwitch ? T.ks_on : T.ks_off}
        tone={killSwitch ? "var(--brand-2)" : undefined}
        action={<button type="button" className="ow-link" onClick={onSettings}>{T.home_change}</button>}/>
      {route
        ? <DetailItem icon={HomeIcon(<path d="M4 12h16M14 6l6 6-6 6"/>, 15)} k={T.home_route} v={window.OWfmt.routeLabel(route, T)}/>
        : <DetailItem icon={HomeIcon(<><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></>, 15)}
            k={T.home_expires} v={active.expires_at ? window.OWfmt.fmtDate(active.expires_at, document.documentElement.lang) : T.home_never} tone={active.expired ? "var(--brand-bad)" : undefined}/>}
    </div>
  </section>
);

const DisconnectedHome = ({ T, active, profiles, killSwitch, onConnect, onSwitch, onImport, onSettings }) => (
  <div className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
    <Header title={T.nav_home} sub={T.home_subOff}/>
    <section className="ow-hero">
      <div className="ow-hero-grid">
        <div style={{ minWidth: 0 }}>
          <div className="ow-hero-status" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <window.StatusDot tone="neutral"/>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)", letterSpacing: ".06em", textTransform: "uppercase" }}>{T.disconnected}</span>
          </div>
          <div style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1.1, overflowWrap: "anywhere" }}>{active.name}</div>
          <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 6 }}>{T.home_clickToConnect}</div>
          <div className="ow-hero-actions" style={{ marginTop: 18, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <ProfileSwitcher T={T} active={active} profiles={profiles} onSwitch={onSwitch} onManage={onImport}/>
          </div>
        </div>
        <Dial status="disconnected" onClick={onConnect} label={T.connect}/>
      </div>
      <BgGlow/>
    </section>
    <ConnectionDetails T={T} active={active} killSwitch={killSwitch} onSettings={onSettings}/>
  </div>
);

// Order matches outwarp.tunnel.Tunnel.connect(): probe TCP, verify TLS pin,
// install the WG service, launch wstunnel, settle on CONNECTED. There is no
// separate "route" step — bypass IPs are excluded from WG AllowedIPs at
// config-build time.
const CONNECT_STEPS = [
  ["resolve", "step_resolve"],
  ["tls",     "step_tls"],
  ["wg",      "step_wg"],
  ["ws",      "step_ws"],
  ["done",    "step_done"],
];

const ConnectingHome = ({ T, active, busyMsg, reconnecting, attemptInfo, phase, onCancel }) => {
  const showAttempt = reconnecting && attemptInfo && attemptInfo.attempt > 0;
  // -1 when phase is empty (between attempts) so every step renders pending.
  const currentIdx = phase
    ? Math.max(0, CONNECT_STEPS.findIndex(([k]) => k === phase))
    : -1;
  return (
    <div className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <Header title={T.nav_home} sub={T.home_subConnecting}/>
      <section className="ow-hero">
        <div className="ow-hero-grid">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <window.StatusDot tone="warn"/>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--brand-warn)", letterSpacing: ".06em", textTransform: "uppercase" }}>
                {reconnecting ? T.reconnecting : T.connecting}
              </span>
            </div>
            <div style={{ fontSize: 24, fontWeight: 600, letterSpacing: "-0.02em" }}>{active.name}</div>
            <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 6 }}>{active.endpoint}</div>
            {showAttempt && (
              <div style={{ fontSize: 12, color: "var(--brand-warn)", marginTop: 8, fontFamily: "var(--font-mono)" }}>
                {T.reconnectAttempt} {attemptInfo.attempt}/{attemptInfo.max_attempts}
              </div>
            )}
          </div>
          <Dial status={reconnecting ? "reconnecting" : "connecting"} label={reconnecting ? T.reconnecting : T.connecting}
            onClick={onCancel} hint={onCancel ? T.dial_cancelHint : undefined} ariaLabel={onCancel ? T.cancel : undefined}/>
        </div>
        <Stepper T={T} currentIdx={currentIdx}/>
        {onCancel && (
          <div style={{ marginTop: 18 }}>
            <window.Btn kind="ghost" size="md" onClick={onCancel}>{T.cancel}</window.Btn>
          </div>
        )}
        {busyMsg && (
          <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 14, fontFamily: "var(--font-mono)" }}>
            {busyMsg}
          </div>
        )}
      </section>
    </div>
  );
};

const Stepper = ({ T, currentIdx }) => (
  <ol style={{
    listStyle: "none", padding: 0, margin: "24px 0 0",
    display: "flex", flexDirection: "column", gap: 10,
  }}>
    {CONNECT_STEPS.map(([key, strKey], i) => {
      const state = i < currentIdx ? "done" : i === currentIdx ? "active" : "pending";
      return (
        <li key={key} style={{
          display: "grid", gridTemplateColumns: "20px 1fr",
          gap: 12, alignItems: "center",
        }}>
          <StepIcon state={state}/>
          <div style={{
            fontSize: 13,
            fontWeight: state === "active" ? 600 : 500,
            color: state === "pending" ? "var(--text-3)"
                 : state === "active"  ? "var(--text)"
                 :                       "var(--text-2)",
          }}>
            {T[strKey]}
          </div>
        </li>
      );
    })}
  </ol>
);

const StepIcon = ({ state }) => {
  if (state === "done") return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
         stroke="var(--brand-2)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" fill="color-mix(in srgb, var(--brand-2) 14%, transparent)" stroke="none"/>
      <path d="M7 12 L11 16 L17 9"/>
    </svg>
  );
  if (state === "active") return (
    <span style={{ position: "relative", display: "inline-block", width: 20, height: 20 }}>
      <span style={{
        position: "absolute", inset: 0, borderRadius: 999,
        border: "2px solid var(--brand-warn)", borderTopColor: "transparent",
        animation: "ws-spin 0.9s linear infinite",
      }}/>
    </span>
  );
  return (
    <svg width="20" height="20" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--line-strong)" strokeWidth="1.5"/>
    </svg>
  );
};

const ConnectedHome = ({ T, lang, active, stats, history, advanced, route, killSwitch, profiles, onDisconnect, onLogs, onSwitch, onImport, onSettings }) => {
  const sessionSec = stats.session_start ? (Date.now() / 1000 - stats.session_start) : 0;
  // Latency trend (was mistakenly fed download bytes, on the latency card).
  const spark = (history || []).slice(-12).map((s) => s.lat || 0);
  const lastHs = stats.last_handshake ? fmtAgo(stats.last_handshake, lang) : "—";
  const via = window.OWfmt.routeLabel(route, T);
  // The profile is the headline (it is what the user picked); the exit IP and
  // place go underneath once the probe has them.
  const exitLine = [stats.exit_ip && `${T.home_exit} ${stats.exit_ip}`, stats.exit_location].filter(Boolean).join(" · ");
  return (
    <div className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Header title={T.nav_home} sub={T.home_ribbon}/>

      <section className="ow-hero">
        <div className="ow-hero-grid">
          <div style={{ minWidth: 0 }}>
            <div className="ow-hero-status" style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <window.StatusDot tone="good" pulse/>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--brand-2)", letterSpacing: ".06em", textTransform: "uppercase" }}>{T.connected}</span>
              <span style={{ fontSize: 12, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>· {fmtDuration(sessionSec)}</span>
            </div>
            <div style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1.1, overflowWrap: "anywhere" }}>{active.name}</div>
            <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 6 }}>{exitLine || active.endpoint}</div>
            <div className="ow-chips" style={{ marginTop: 14 }}>
              {via && <span className="ow-chip ow-chip--brand">{HomeIcon(<path d="M4 12h16M14 6l6 6-6 6"/>, 12)}{via}</span>}
              <span className="ow-chip ow-chip--good"><IconLock size={12}/>{active.tls_verify === "ca" ? T.sec_ca : T.sec_pin}</span>
              {killSwitch && <span className="ow-chip ow-chip--good"><IconShield size={12}/>{T.home_killSwitch}</span>}
            </div>
            <div className="ow-hero-actions" style={{ marginTop: 16, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <ProfileSwitcher T={T} active={active} profiles={profiles} onSwitch={onSwitch} onManage={onImport}/>
              <window.Btn kind="ghost" size="md" icon={<IconLogs size={14}/>} onClick={onLogs}>{T.nav_logs}</window.Btn>
            </div>
          </div>
          <Dial status="connected" onClick={onDisconnect} label={T.disconnect}/>
        </div>
        <BgGlow/>
      </section>

      <div className="ow-stats-grid">
        <Stat label={T.latency}     value={stats.latency_ms ? `${stats.latency_ms} ms` : "—"} trend={spark.length >= 2 ? <Spark data={spark} good/> : null}/>
        <Stat label={T.download}    value={fmtBps(stats.rx_bps)} sub={`↓ ${fmtBytes(stats.rx_total)} total`}/>
        <Stat label={T.upload}      value={fmtBps(stats.tx_bps)} sub={`↑ ${fmtBytes(stats.tx_total)} total`}/>
        <Stat label={T.sessionTime} value={fmtDuration(sessionSec)} sub={`${T.lastHandshake} · ${lastHs}`}/>
      </div>

      <ThroughputChart T={T} history={history || []}/>

      {advanced && (
        <section className="ow-card ow-card--md" style={{ padding: 18, fontFamily: "var(--font-mono)", fontSize: 12 }}>
          <div style={{ fontSize: 11, color: "var(--text-3)", letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 10, fontFamily: "var(--font-sans)", fontWeight: 600 }}>{T.techDetails}</div>
          <KV k={T.endpoint} v={active.endpoint}/>
          <KV k={T.fingerprint} v={active.fingerprint || "—"}/>
          <KV k={T.clientIp} v={active.client_address || "—"}/>
          <KV k="DNS" v={(active.dns || []).join(", ") || "—"}/>
          <KV k={T.home_route} v={route ? `${route.id} · ${route.label}` : "—"} last/>
        </section>
      )}
      {!advanced && <ConnectionDetails T={T} active={active} killSwitch={killSwitch} route={route} onSettings={onSettings}/>}
    </div>
  );
};

// Plain-language hint first, from the kind of failure; the raw message the
// tunnel raised stays one click away under "Technical details".
const ErrorHome = ({ T, active, connError, killSwitch, profiles, onReconnect, onDisconnect, onImport, onLogs, onSwitch }) => {
  const kind = window.OWfmt.classifyError(connError);
  const hint = {
    unreachable: T.err_hint_unreachable, cert: T.err_hint_cert, token: T.err_hint_token,
    blocked: T.err_hint_blocked, network: T.err_hint_network, expired: T.err_hint_expired,
  }[kind] || T.error_genericBody;
  return (
    <div className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Header title={T.nav_home} sub={T.home_subError}/>
      <section className="ow-hero" style={{ padding: 28 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <window.StatusDot tone="bad"/>
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--brand-bad)", letterSpacing: ".06em", textTransform: "uppercase" }}>{T.error}</span>
          <span style={{ fontSize: 12, color: "var(--text-3)" }}>· {active.name}</span>
        </div>
        <div style={{ fontSize: 24, fontWeight: 600, letterSpacing: "-0.02em" }}>{T.error_title}</div>
        <div className="ow-hint" style={{ marginTop: 14 }} role="alert">
          <span style={{ color: "var(--brand-warn)" }}>{HomeIcon(<><path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/></>, 18)}</span>
          <span>{hint}</span>
        </div>
        {kind !== "network" && kind !== "blocked" && (
          <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 8 }}>{T.err_notAdmin}</div>
        )}
        {/* With the kill switch on, FAILED keeps every connection blocked: say
            so, and offer the way out (Disconnect releases it). */}
        {killSwitch && (
          <div className="ow-hint" style={{ marginTop: 10 }}>
            <span style={{ color: "var(--brand-bad)" }}><IconShield size={18}/></span>
            <span>{T.err_ksBlocking}</span>
          </div>
        )}
        {connError && (
          <details className="ow-raw" style={{ marginTop: 12 }}>
            <summary>{T.err_details}</summary>
            <pre>{connError}</pre>
          </details>
        )}
        <div style={{ marginTop: 18, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <window.Btn kind="primary" size="md" onClick={onReconnect}>{T.retry}</window.Btn>
          {onDisconnect && <window.Btn kind="ghost" size="md" onClick={onDisconnect}>{T.disconnect}</window.Btn>}
          <window.Btn kind="ghost" size="md" icon={<IconLogs size={14}/>} onClick={onLogs}>{T.err_viewLog}</window.Btn>
          {(kind === "token" || kind === "expired" || kind === "cert") &&
            <window.Btn kind="ghost" size="md" onClick={onImport}>{T.error_importNew}</window.Btn>}
          {/* The failure may be this server's: let the user try another
              profile without going through Profiles. */}
          {onSwitch && (profiles || []).length > 1 &&
            <ProfileSwitcher T={T} active={active} profiles={profiles} onSwitch={onSwitch} onManage={onImport}/>}
        </div>
      </section>
    </div>
  );
};

const Header = ({ title, sub, right }) => (
  <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
    <div>
      <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>{title}</div>
      {sub && <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>{sub}</div>}
    </div>
    {right && <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginLeft: "auto" }}>{right}</div>}
  </header>
);

// Mirror-stacked area chart: download grows downward from the centre line,
// upload upward. Auto-scales to the max sample in the window so a low
// constant signal doesn't flatten to nothing. Renders a placeholder until
// we have at least two samples — one point doesn't define a line.
const ThroughputChart = ({ T, history }) => {
  const W = 760, H = 140, P = 8;
  const span = history.length < 120 ? `${history.length} s` : `${Math.round(history.length / 60)} min`;
  const window_s = T.throughput_window.replace("{n}", span);
  const peak = history.reduce((m, s) => Math.max(m, s.rx || 0, s.tx || 0), 0);
  // Floor the scale so tiny constant traffic still draws a visible band.
  // 64 KB/s = 524288 b/s; one cell-tower screenshot's worth of upload, ish.
  const scale = Math.max(peak, 64 * 1024);
  const mid = H / 2;
  const innerH = mid - P;
  const innerW = W - P * 2;
  const xAt = (i) => history.length <= 1 ? P : P + (i * innerW) / (history.length - 1);
  const ptsFor = (key, sign) => history.map((s, i) => {
    const v = (s[key] || 0) / scale;
    return [xAt(i), mid + sign * v * innerH];
  });
  // Catmull-Rom → cubic bézier so the trace reads as a smooth curve instead of
  // a spiky polyline. 1/6 is the standard uniform Catmull-Rom tangent weight;
  // endpoints clamp to themselves so the ends don't fly off.
  const smooth = (pts) => {
    if (pts.length === 0) return "";
    let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return d;
  };
  const line = (key, sign) => smooth(ptsFor(key, sign));
  const area = (key, sign) => {
    const pts = ptsFor(key, sign);
    if (pts.length === 0) return "";
    return `${smooth(pts)} L ${(W - P).toFixed(1)} ${mid} L ${P} ${mid} Z`;
  };

  return (
    <section className="ow-card ow-card--md" style={{ padding: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>
          {T.throughput_title}
          <span style={{ color: "var(--text-3)", fontWeight: 400, marginLeft: 8, fontFamily: "var(--font-mono)", fontSize: 12 }}>
            · {window_s}
          </span>
        </div>
        <div style={{ display: "flex", gap: 14, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-2)" }}>
          <span><span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: "var(--brand)", marginRight: 6, verticalAlign: 1 }}/>{T.download}</span>
          <span><span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: "var(--brand-2)", marginRight: 6, verticalAlign: 1 }}/>{T.upload}</span>
        </div>
      </div>
      {history.length < 2 ? (
        // The frame of the chart from the first second (centre line and the
        // scale the samples will use), so it does not jump from text to chart.
        <div style={{ position: "relative", height: H }}>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" aria-hidden>
            <line x1="0" y1={mid} x2={W} y2={mid} stroke="var(--line)" strokeDasharray="2 4"/>
            <line x1="0" y1={mid - innerH / 2} x2={W} y2={mid - innerH / 2} stroke="var(--line)" strokeDasharray="1 6" opacity=".6"/>
            <line x1="0" y1={mid + innerH / 2} x2={W} y2={mid + innerH / 2} stroke="var(--line)" strokeDasharray="1 6" opacity=".6"/>
          </svg>
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "var(--text-3)", fontSize: 12, fontFamily: "var(--font-mono)" }}>
            {T.throughput_empty}
          </div>
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none">
          <defs>
            {/* objectBoundingBox: each band fades across its own height — fully
               saturated next to the trace, transparent at the mid axis — so even
               a small upload band still colours right up to its line. rx grows
               downward (colour at bottom), tx upward (colour at top). */}
            <linearGradient id="ow-tp-rx" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--brand)" stopOpacity="0"/>
              <stop offset="1" stopColor="var(--brand)" stopOpacity="0.55"/>
            </linearGradient>
            <linearGradient id="ow-tp-tx" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--brand-2)" stopOpacity="0.55"/>
              <stop offset="1" stopColor="var(--brand-2)" stopOpacity="0"/>
            </linearGradient>
          </defs>
          <line x1="0" y1={mid} x2={W} y2={mid} stroke="var(--line)" strokeDasharray="2 4"/>
          <path d={area("rx", +1)} fill="url(#ow-tp-rx)"/>
          <path d={line("rx", +1)} stroke="var(--brand)" fill="none" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"/>
          <path d={area("tx", -1)} fill="url(#ow-tp-tx)"/>
          <path d={line("tx", -1)} stroke="var(--brand-2)" fill="none" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"/>
        </svg>
      )}
    </section>
  );
};

const Stat = ({ label, value, sub, trend }) => (
  <div className="ow-card" style={{ padding: 14 }}>
    <div style={{ fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: ".06em", fontWeight: 600 }}>{label}</div>
    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginTop: 6 }}>
      <div className="ow-stat-value" title={typeof value === "string" ? value : undefined}>{value}</div>
      {trend}
    </div>
    {sub && <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 4, fontFamily: "var(--font-mono)" }}>{sub}</div>}
  </div>
);

// ── Design atoms ─────────────────────────
const BgGlow = () => (
  <div aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden", borderRadius: "var(--radius-lg)" }}>
    <div style={{ position: "absolute", right: -80, top: -80, width: 280, height: 280, background: "radial-gradient(circle, color-mix(in srgb, var(--brand) 22%, transparent), transparent 60%)" }}/>
  </div>
);

// Auto-scaling sparkline. Feeds off the live throughput history; flat/short
// series fall back to a single baseline segment rather than a misleading line.
const Spark = ({ data = [], good }) => {
  const w = 48, h = 14;
  const peak = data.reduce((m, v) => Math.max(m, v || 0), 0) || 1;
  const pts = data.map((v, i) => {
    const x = data.length <= 1 ? 0 : (i * w) / (data.length - 1);
    const y = h - 2 - ((v || 0) / peak) * (h - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ flexShrink: 0 }}>
      <polyline points={pts} fill="none" stroke={good ? "var(--brand-2)" : "var(--brand-bad)"} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
};

const HomeIcon = (d, s = 16) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;
const IconShield = ({ size }) => HomeIcon(<path d="M12 3 L4 6 V12 C4 17 8 20 12 21 C16 20 20 17 20 12 V6 Z"/>, size);
const IconLock   = ({ size }) => HomeIcon(<><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11 V8 a4 4 0 0 1 8 0 V11"/></>, size);
const IconRoute  = ({ size }) => HomeIcon(<><circle cx="6" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6 8 V14 a4 4 0 0 0 4 4 H16"/></>, size);
const IconLogs   = ({ size }) => HomeIcon(<><path d="M5 4 H19 V20 H5 Z"/><path d="M8 8 H16 M8 12 H16 M8 16 H13"/></>, size);

const KV = ({ k, v, last }) => (
  <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 12, padding: "8px 0", borderBottom: last ? "none" : "1px dashed var(--line)" }}>
    <div style={{ color: "var(--text-3)" }}>{k}</div>
    <div style={{ color: "var(--text)", wordBreak: "break-all" }}>{v}</div>
  </div>
);

const PowerGlyph = ({ size = 30, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color}
       strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 3 V11"/><path d="M6.6 6.6 a7.5 7.5 0 1 0 10.8 0"/>
  </svg>
);

// The dial is the primary connect/disconnect control, not decoration.
// - disconnected/empty: a real button; clicking calls onClick (connect).
// - connected: a button labelled with the disconnect action.
// - connecting/reconnecting: the ring spins and a click cancels the attempt
//   (stop() also ends the retry schedule).
// State (Connected/…) is shown by the hero's StatusDot + pill; the dial label
// is always the *action* the click performs, mirroring Mullvad/Proton.
const Dial = ({ status = "disconnected", onClick, label, hint, ariaLabel }) => {
  const connected = status === "connected";
  const busy = status === "connecting" || status === "reconnecting";
  // While connecting or retrying the dial cancels (the caller passes onCancel),
  // so a user who does not want to wait is never stuck in the retry loop.
  const interactive = !!onClick;
  const puckColor = connected ? "#fff" : "var(--text)";

  const body = (
    <>
      {/* overflow: visible — the connected glow (r 92 + stroke + blur) reaches past the
          200 px box, and the SVG root clips whatever leaves it: the aura showed a hard
          square edge. */}
      <svg width="200" height="200" viewBox="0 0 200 200" style={{ overflow: "visible" }}>
        <defs>
          <linearGradient id="dial-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--brand)"/>
            <stop offset="1" stopColor="var(--brand-2)"/>
          </linearGradient>
        </defs>
        <circle cx="100" cy="100" r="86" stroke="var(--line-strong)" strokeWidth="1" fill="none"/>
        <circle cx="100" cy="100" r="72" stroke="var(--line)" strokeWidth="1" fill="none" strokeDasharray="2 4"/>
        {/* Connected: a closed ring. It used to be a fixed 78 % arc left over
            from the design mock, which read as half-done progress (B-043). */}
        {connected && <>
          <circle className="ow-dial-live" cx="100" cy="100" r="92" stroke="url(#dial-grad)" strokeWidth="8" fill="none" style={{ filter: "blur(6px)" }}/>
          <circle cx="100" cy="100" r="86" stroke="url(#dial-grad)" strokeWidth="3" fill="none"/>
        </>}
        {busy && (
          <circle className="ow-dial-spin" cx="100" cy="100" r="86" stroke="var(--brand-warn)"
            strokeWidth="3" fill="none"
            strokeDasharray={`${2*Math.PI*86*0.25} ${2*Math.PI*86}`} strokeLinecap="round"/>
        )}
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
        <div style={{
          width: 118, height: 118, borderRadius: 999,
          background: connected ? "linear-gradient(135deg, var(--brand), var(--brand-2))" : "var(--bg-sunk)",
          border: connected ? "none" : "1px solid var(--line-strong)",
          display: "flex", flexDirection: "column", gap: 6, alignItems: "center", justifyContent: "center",
          color: puckColor,
          boxShadow: connected ? "0 14px 30px -10px color-mix(in srgb, var(--brand) 55%, transparent)" : "none",
        }}>
          {connected
            ? <window.WSLogoMark size={34} colors={["rgba(255,255,255,.45)", "rgba(255,255,255,.72)", "#fff"]}/>
            : <PowerGlyph size={30} color={busy ? "var(--brand-warn)" : "var(--brand)"}/>}
          {label && <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: "-0.01em" }}>{label}</span>}
          {hint && <span style={{ fontSize: 10.5, color: "var(--text-3)", marginTop: -3 }}>{hint}</span>}
        </div>
      </div>
    </>
  );

  if (interactive) {
    return (
      <button type="button" className="ow-dial" role="button" aria-label={ariaLabel || label} onClick={onClick}>
        {body}
      </button>
    );
  }
  return <div className="ow-dial" aria-live="polite">{body}</div>;
};

// ── Import / Profiles ──────────────────────────────────────────────
const Import = ({ T, api, active, profiles, confirm, onImported, onRemove, onSwitch, onProfilesChanged }) => {
  const fileRef = useRef(null);
  const [mode, setMode] = useState("file");      // "file" | "paste"
  const [paste, setPaste] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [showEditor, setShowEditor] = useState(false);

  // Single import path used by both the file picker / drop and the textarea.
  // `source` only controls a UX detail (clearing the textarea after a paste).
  const submit = async (text, source) => {
    setError("");
    if (!text || !text.trim()) {
      setError(T.errorUnknown);
      return;
    }
    setMsg(T.importReading);
    try {
      const r = await api.import_profile(text);
      if (r.ok) {
        setMsg(`✓ ${r.profile.name}`);
        if (source === "paste") setPaste("");
        onImported(r.profile);
      } else {
        setMsg("");
        setError(r.error || T.errorUnknown);
      }
    } catch (e) {
      setMsg("");
      setError(String(e));
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    try {
      const text = await file.text();
      await submit(text, "file");
    } catch (e) {
      setError(String(e));
    }
  };

  // Container-level drop so dropping anywhere on the Import screen works —
  // not just on the dashed dropzone, and not just on the empty-state view.
  // Useful when a profile already exists and the user drops a replacement.
  const onContainerDragOver = (e) => e.preventDefault();
  const onContainerDrop = (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  };

  return (
    <div onDragOver={onContainerDragOver} onDrop={onContainerDrop} className="ow-screen"
         style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 720 }}>
      <Header
        title={active ? T.profiles_title : T.welcomeTitle}
        sub={active ? T.profiles_importHint : T.welcomeSub}
      />

      {profiles.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {profiles.map((p) => (
            <ProfileRow key={p.id} T={T} profile={p}
              onEdit={p.active ? () => setShowEditor((v) => !v) : null}
              onUse={p.active ? null : () => onSwitch(p)}
              onRemove={() => onRemove(p)}/>
          ))}
        </div>
      )}
      {showEditor && active && (
        <ProfileEditor
          T={T} api={api} active={active} confirm={confirm}
          onUpdated={onProfilesChanged}
          onClose={() => setShowEditor(false)}/>
      )}
      {active && (
        <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>{T.profiles_add}</div>
      )}

      <input ref={fileRef} type="file"
             accept=".owcfg,.warpcfg,.json,.txt" hidden
             onChange={(e) => handleFile(e.target.files[0])}/>

      <div style={{
        display: "inline-flex", gap: 4, padding: 4,
        background: "var(--bg-sunk)", borderRadius: 10, width: "fit-content",
      }}>
        <ImportTabBtn active={mode === "file"}  onClick={() => setMode("file")}>{T.import_tabFile}</ImportTabBtn>
        <ImportTabBtn active={mode === "paste"} onClick={() => setMode("paste")}>{T.import_tabPaste}</ImportTabBtn>
      </div>

      {mode === "file" && (
        <DropZone T={T}
          onPick={() => fileRef.current?.click()}
          onFile={handleFile}/>
      )}
      {mode === "paste" && (
        <PasteArea T={T}
          value={paste}
          onChange={setPaste}
          onSubmit={() => submit(paste, "paste")}
          disabled={!paste.trim()}/>
      )}

      {msg && (
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--brand-2)" }}>
          {msg}
        </div>
      )}
      {error && (
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--brand-bad)" }}>
          {error}
        </div>
      )}

    </div>
  );
};

const ImportTabBtn = ({ active, onClick, children }) => (
  <button onClick={onClick} type="button"
    style={{
      all: "unset", padding: "6px 14px", borderRadius: 8, cursor: "pointer",
      fontSize: 12, fontWeight: 600,
      background: active ? "var(--bg)" : "transparent",
      color: active ? "var(--text)" : "var(--text-3)",
      boxShadow: active ? "0 1px 2px rgba(0,0,0,.12)" : "none",
      transition: "background .15s, color .15s",
    }}>{children}</button>
);

const DropZone = ({ T, onPick, onFile }) => (
  <div
    onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
    onDrop={(e) => {
      // stopPropagation: the outer container also listens for drop so users
      // can drop anywhere on the screen. Without it the same file is handed
      // to handleFile twice and import_profile runs twice — that races two
      // TunnelManagers, both binding wstunnel on UDP :51820 → port crash.
      e.preventDefault();
      e.stopPropagation();
      const f = e.dataTransfer.files?.[0];
      if (f) onFile(f);
    }}
    style={{
      border: "1.5px dashed var(--line-strong)", borderRadius: "var(--radius-md)", padding: 32,
      background: "var(--bg-2)", textAlign: "center",
    }}>
    <div style={{
      width: 48, height: 48, borderRadius: 12,
      background: "color-mix(in srgb, var(--brand) 12%, transparent)",
      color: "var(--brand)", display: "grid", placeItems: "center",
      margin: "0 auto",
    }}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 16 V4 M6 10 L12 4 L18 10"/><path d="M4 20 H20"/>
      </svg>
    </div>
    <div style={{ fontSize: 15, fontWeight: 600, marginTop: 10 }}>{T.importDrop}</div>
    <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>{T.importHint}</div>
    <div style={{ marginTop: 16 }}>
      <window.Btn kind="primary" size="md" onClick={onPick}>{T.importFile}</window.Btn>
    </div>
  </div>
);

const PasteArea = ({ T, value, onChange, onSubmit, disabled }) => (
  <div className="ow-card ow-card--md" style={{ padding: 18 }}>
    <div style={{ fontSize: 13, fontWeight: 600 }}>{T.importPaste}</div>
    <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>{T.importHint}</div>
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      spellCheck={false}
      placeholder='{ "server": { ... }, "wireguard": { ... } }'
      style={{
        marginTop: 12, width: "100%", height: 220, resize: "vertical",
        background: "var(--bg)", color: "var(--text)",
        border: "1px solid var(--line-strong)", borderRadius: 10,
        padding: "10px 12px", outline: "none",
        fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.55,
        boxSizing: "border-box",
      }}/>
    <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
      <window.Btn kind="primary" size="md" disabled={disabled} onClick={onSubmit}>
        {T.import_loadFromPaste}
      </window.Btn>
    </div>
  </div>
);

const ProfileRow = ({ T, profile, onEdit, onUse, onRemove }) => (
  <div className="ow-card" style={{
    padding: 14,
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
    borderColor: profile.active ? "var(--brand)" : undefined,
  }}>
    <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 10 }}>
      <window.StatusDot tone={profile.active ? "good" : "idle"} pulse={false}/>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, display: "flex", gap: 8, alignItems: "center" }}>
          {profile.name}
          {profile.active && <window.Pill tone="good">{T.profiles_active}</window.Pill>}
          {profile.expired && <window.Pill tone="bad">{T.profiles_expired}</window.Pill>}
        </div>
        <div style={{
          fontSize: 12, color: "var(--text-3)", marginTop: 2, fontFamily: "var(--font-mono)",
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>{profile.endpoint}</div>
        <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 3 }}>
          {profile.tls_verify === "ca" ? T.sec_ca : T.sec_pin}
          {profile.expires_at ? ` · ${T.home_expires} ${window.OWfmt.fmtDate(profile.expires_at, document.documentElement.lang)}` : ""}
        </div>
      </div>
    </div>
    <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
      {onUse && <window.Btn kind="primary" size="sm" onClick={onUse}>{T.profiles_use}</window.Btn>}
      {onEdit && <window.Btn kind="ghost" size="sm" onClick={onEdit}>{T.edit_open}</window.Btn>}
      <window.Btn kind="danger" size="sm" onClick={onRemove}>{T.profiles_remove}</window.Btn>
    </div>
  </div>
);

// ── Profile editor ─────────────────────────────────────────────────
// Lets the user tweak the connection settings the server baked into the
// .owcfg (name, MTU, DNS, client IP, bypass routes, reconnect backoff).
// Gated behind a disclaimer because a wrong value breaks the tunnel; the
// "reset to defaults" button restores the pristine imported config.
const ProfileEditor = ({ T, api, active, confirm, onUpdated, onClose }) => {
  const [ack, setAck] = useState(false);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!active) { setForm(null); return; }
    setForm({
      name: active.name || "",
      client_address: active.client_address || "",
      mtu: String(active.mtu ?? 1380),
      dns: (active.dns || []).join(", "),
      bypass_ips: (active.bypass_ips || []).join(", "),
      reconnect_max_attempts: String(active.reconnect_max_attempts ?? 5),
      reconnect_delays: (active.reconnect_delays || []).join(", "),
    });
    setAck(false);
  }, [active]);

  const warnRef = useRef(null);
  const editorRef = useRef(null);
  useModalFocus(warnRef, !ack && !!form);
  // Once the warning is accepted, start on the first field.
  useEffect(() => {
    if (!ack || !editorRef.current) return;
    const first = editorRef.current.querySelector("input:not([disabled])");
    if (first) first.focus();
  }, [ack]);

  useEffect(() => {
    if (ack || !form) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ack, form, onClose]);

  if (!form) return null;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (!api) return;
    setBusy(true); setErr(""); setMsg("");
    const r = await api.update_profile(active.id, { ...form });
    setBusy(false);
    if (r && r.ok) { setMsg(T.edit_saved); await onUpdated?.(); }
    else { setErr((r && r.error) || T.error); }
  };

  const reset = async () => {
    if (!api) return;
    const ok = await confirm({
      title: T.edit_resetTitle,
      message: T.edit_resetConfirm,
      confirmLabel: T.confirm_reset,
      cancelLabel: T.cancel,
      danger: true,
    });
    if (!ok) return;
    setBusy(true); setErr(""); setMsg("");
    const r = await api.reset_profile(active.id);
    setBusy(false);
    if (r && r.ok) { setMsg(T.edit_resetDone); await onUpdated?.(); }
    else { setErr((r && r.error) || T.error); }
  };

  // Plain render function (not a component) — defining a component inside the
  // render would remount the <input> on every keystroke and drop focus.
  const field = (label, k, { hint = "", mono = true } = {}) => (
    <div key={k} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-2)" }}>{label}</label>
      <input
        className="ow-input"
        value={form[k]}
        disabled={!ack || busy}
        onChange={(e) => set(k, e.target.value)}
        style={{ width: "100%", fontFamily: mono ? "var(--font-mono)" : "var(--font-sans)" }}
      />
      {hint && <div style={{ fontSize: 11, color: "var(--text-3)" }}>{hint}</div>}
    </div>
  );

  return (
    <section className="ow-card ow-card--md" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{T.edit_title}</div>
        <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2 }}>{T.edit_sub}</div>
      </div>

      {!ack && (
        <div
          className="ow-overlay ow-overlay--dim"
          onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
        >
          <div ref={warnRef} className="ow-modal" role="alertdialog" aria-modal="true" aria-labelledby="ow-edit-warn-title" aria-describedby="ow-edit-warn-body">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--brand-warn)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 L22 20 H2 Z"/><path d="M12 10 V14 M12 17 V17.5"/></svg>
              <div id="ow-edit-warn-title" style={{ fontSize: 15, fontWeight: 600, color: "var(--brand-warn)" }}>{T.edit_disclaimerTitle}</div>
            </div>
            <div id="ow-edit-warn-body" style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.55 }}>{T.edit_disclaimerBody}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
              <window.Btn kind="ghost" size="md" onClick={onClose}>{T.edit_cancel}</window.Btn>
              <window.Btn kind="primary" size="md" onClick={() => { setMsg(""); setErr(""); setAck(true); }}>{T.edit_disclaimerAck}</window.Btn>
            </div>
          </div>
        </div>
      )}

      <div ref={editorRef} className="ow-form-grid">
        {field(T.edit_name, "name", { mono: false })}
        {field(T.edit_mtu, "mtu", { hint: T.edit_mtuHint })}
        {field(T.edit_clientIp, "client_address", { hint: T.edit_clientIpHint })}
        {field(T.edit_dns, "dns", { hint: T.edit_dnsHint })}
        {field(T.edit_bypass, "bypass_ips", { hint: T.edit_bypassHint })}
        {field(T.edit_maxAttempts, "reconnect_max_attempts")}
        <div style={{ gridColumn: "1 / -1" }}>
          {field(T.edit_delays, "reconnect_delays", { hint: T.edit_delaysHint })}
        </div>
      </div>

      {ack && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <window.Btn kind="primary" size="md" onClick={save} disabled={busy}>{T.edit_save}</window.Btn>
          <window.Btn kind="danger" size="md" onClick={reset} disabled={busy}>{T.edit_reset}</window.Btn>
          <window.Btn kind="ghost" size="md" onClick={onClose} disabled={busy}>{T.edit_cancel}</window.Btn>
          <span style={{ fontSize: 11, color: "var(--text-3)" }}>{T.edit_reconnectNote}</span>
        </div>
      )}

      {msg && <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--brand-2)" }}>{msg}</div>}
      {err && <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--brand-bad)" }}>{err}</div>}
    </section>
  );
};

// ── Logs ───────────────────────────────────────────────────────────
// The line arrives as "2026-09-30 13:47:16,527 [INFO] logger: text": the time
// and level already have their own columns, so drop that prefix from the text.
const logText = (msg) => String(msg).replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[,.]\d+ \[[A-Z]+\] /, "");
const LOG_LEVEL_COLOR = {
  error: "var(--brand-bad)", warn: "var(--brand-warn)", debug: "var(--text-3)",
};
const Logs = ({ T, logs, api, onClear }) => {
  const ref = useRef(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [filter, setFilter] = useState("");
  const [level, setLevel] = useState("all");
  const [exportMsg, setExportMsg] = useState("");

  // Auto-scroll only when the user is already at the bottom — don't yank them
  // down while they're scrolled up reading history.
  useEffect(() => {
    const el = ref.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [logs.length]);
  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const isBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    atBottomRef.current = isBottom;
    setAtBottom(isBottom);
  };
  const jumpToBottom = () => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const filtered = logs.filter((l) =>
    (level === "all" || l.level === level) &&
    (!filter || l.msg.toLowerCase().includes(filter.toLowerCase()))
  );

  const doClear = async () => { await api?.clear_logs?.(); onClear(); };
  const doExport = async () => {
    const r = await api?.export_logs?.();
    if (r && r.ok) { setExportMsg(T.logs_exported); setTimeout(() => setExportMsg(""), 3000); }
  };

  const levels = [
    ["all", T.logs_levelAll], ["info", "INFO"], ["warn", "WARN"],
    ["error", "ERROR"], ["debug", "DEBUG"],
  ];

  return (
    <section className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 14, height: "100%" }}>
      <Header title={T.logs_title} sub={T.logs_sub} right={
        <>
          <select className="ow-input" value={level} onChange={(e) => setLevel(e.target.value)}
            aria-label={T.logs_level} style={{ width: "auto", height: 30, fontSize: 12 }}>
            {levels.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input className="ow-input" value={filter} onChange={(e) => setFilter(e.target.value)}
            placeholder={T.logs_filter} style={{ width: 200, height: 30, fontSize: 12 }}/>
          <window.Btn kind="ghost" size="sm" onClick={doExport}>{T.logs_export}</window.Btn>
          <window.Btn kind="ghost" size="sm" onClick={doClear}>{T.logs_clear}</window.Btn>
        </>
      }/>
      {exportMsg && <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--brand-2)" }}>{exportMsg}</div>}
      <div style={{ position: "relative", flex: 1, minHeight: 360 }}>
        <div ref={ref} onScroll={onScroll} style={{
          background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: "var(--radius-sm)",
          fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.65,
          padding: 14, color: "var(--text-2)", overflow: "auto",
          height: "100%", cursor: "text",
        }} className="ws-scroll ow-logs">
          {filtered.map((l) => (
            <div key={l.seq} style={{ display: "grid", gridTemplateColumns: "84px 60px 1fr", gap: 10 }}>
              <span style={{ color: "var(--text-3)" }}>{fmtClock(l.ts)}</span>
              <span style={{ color: LOG_LEVEL_COLOR[l.level] || "var(--text-2)", textTransform: "uppercase" }}>{l.level}</span>
              <span style={{ color: "var(--text)", wordBreak: "break-word" }}>{logText(l.msg)}</span>
            </div>
          ))}
          {filtered.length === 0 && <div style={{ opacity: .5 }}>{T.logs_empty}</div>}
        </div>
        {!atBottom && (
          <button onClick={jumpToBottom} className="ow-logs-jump" type="button">
            ↓ {T.logs_jumpBottom}
          </button>
        )}
      </div>
    </section>
  );
};

// ── Settings ───────────────────────────────────────────────────────
const SettingsCard = ({ title, children }) => (
  <div>
    {title && (
      <div style={{
        fontSize: 11, fontWeight: 600, color: "var(--text-3)",
        letterSpacing: ".06em", textTransform: "uppercase",
        margin: "0 4px 8px",
      }}>{title}</div>
    )}
    <div className="ow-card ow-card--md" style={{ padding: "0 18px" }}>{children}</div>
  </div>
);

const SettingsRow = ({ title, sub, warn, control, isLast }) => (
  <div style={{
    display: "grid", gridTemplateColumns: "1fr auto", gap: 16,
    alignItems: "center", padding: "14px 0",
    borderBottom: isLast ? "none" : "1px solid var(--line)",
  }}>
    <div>
      <div style={{ fontSize: 13, fontWeight: 500 }}>{title}</div>
      {sub && <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 2, lineHeight: 1.45 }}>{sub}</div>}
      {warn && <div role="note" style={{ fontSize: 12, color: "var(--brand-warn)", marginTop: 6, lineHeight: 1.45, display: "flex", gap: 6, alignItems: "flex-start" }}>
        <span aria-hidden="true" style={{ flex: "none", marginTop: 1 }}>{HomeIcon(<><path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/></>, 14)}</span>
        <span>{warn}</span>
      </div>}
    </div>
    <div>{control}</div>
  </div>
);

const SettingsSelect = ({ value, onChange, options }) => (
  <select className="ow-input" value={value} onChange={(e) => onChange(e.target.value)}
    style={{ height: 30, fontSize: 13, width: "auto" }}>
    {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select>
);

const Settings = ({ T, api, settings, onSetting }) => {
  // Side-effecting toggles (kill_switch on Linux/macOS, start_at_boot on a
  // platform where the registry write fails, etc.) return {ok:false}. Surface
  // the error inline; the persisted value is rolled back by the backend and
  // arrives via outwarp:settings, so the toggle's visual state self-corrects.
  const [error, setError] = useState("");
  const apply = async (k, v) => {
    setError("");
    const r = await onSetting(k, v);
    if (r && r.ok === false && r.error) setError(r.error);
  };
  const [isLinux, setIsLinux] = useState(false);
  const [svc, setSvc] = useState(null);
  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.get_app_info().then((d) => { if (alive && d) setIsLinux(String(d.platform || "").toLowerCase().startsWith("linux")); });
    if (api.get_service_state) api.get_service_state().then((s) => { if (alive && s) setSvc(s); });
    return () => { alive = false; };
  }, [api]);
  const applyService = async (v) => {
    setError("");
    if (!api || !api.set_service_enabled) return;
    const r = await api.set_service_enabled(v);
    if (r && r.ok === false && r.error) setError(r.error);
    if (api.get_service_state) api.get_service_state().then((s) => { if (s) setSvc(s); });
  };

  const groups = [
    { key: "appearance", title: T.set_groupAppearance, rows: [
      { title: T.set_language, control: (
        <SettingsSelect value={settings.language} onChange={(v) => apply("language", v)}
          options={[["auto", T.set_languageAuto],
            ...window.OWi18n.LANGS.map((l) => [l, window.OWi18n.LANG_NAMES[l]])]}/>
      )},
      { title: T.set_theme, control: (
        <SettingsSelect value={settings.theme} onChange={(v) => apply("theme", v)}
          options={[["auto", T.set_themeAuto], ["light", T.set_themeLight], ["dark", T.set_themeDark]]}/>
      )},
    ]},
    { key: "connection", title: T.set_groupConnection, rows: [
      { title: T.set_autoconnectLaunch, sub: T.set_autoconnectLaunchSub, control: (
        <window.Toggle on={!!settings.auto_connect} onChange={(v) => apply("auto_connect", v)}/>
      )},
      { title: T.set_autoconnect, sub: T.set_autoconnectSub, control: (
        <window.Toggle on={!!settings.auto_reconnect} onChange={(v) => apply("auto_reconnect", v)}/>
      )},
    ]},
    { key: "security", title: T.set_groupSecurity, rows: [
      { title: T.set_killSwitch, sub: T.set_killSwitchSub, control: (
        <window.Toggle on={!!settings.kill_switch} onChange={(v) => apply("kill_switch", v)}/>
      )},
      { title: T.set_tlsIntercept, sub: T.set_tlsInterceptSub, warn: settings.allow_tls_intercept ? T.set_tlsInterceptOn : null, control: (
        <window.Toggle on={!!settings.allow_tls_intercept} onChange={(v) => apply("allow_tls_intercept", v)}/>
      )},
    ]},
    { key: "startup", title: T.set_groupStartup, rows: [
      { title: T.set_startup, sub: T.set_startupSub, control: (
        <window.Toggle on={!!settings.start_at_boot} onChange={(v) => apply("start_at_boot", v)}/>
      )},
      { title: T.set_minimizeTray, sub: T.set_minimizeTraySub, control: (
        <window.Toggle on={!!settings.minimize_to_tray} onChange={(v) => apply("minimize_to_tray", v)}/>
      )},
      { title: T.set_closeTray, sub: T.set_closeTraySub, control: (
        <window.Toggle on={settings.close_to_tray !== false} onChange={(v) => apply("close_to_tray", v)}/>
      )},
    ]},
  ];
  const advancedRows = [
    { title: T.set_advanced, sub: T.set_advancedSub, control: (
      <window.Toggle on={!!settings.advanced} onChange={(v) => apply("advanced", v)}/>
    )},
    // Linux only: the .desktop entry runs `outwarp launch`, which honours
    // preferred_ui. On Windows the GUI is the only UI, so the row is noise.
    ...(isLinux ? [{ title: T.set_preferTui, sub: T.set_preferTuiSub, control: (
      <window.Toggle on={settings.preferred_ui === "tui"} onChange={(v) => apply("preferred_ui", v ? "tui" : "auto")}/>
    )}] : []),
    // Linux only: hand the tunnel to the systemd user unit (same toggle as
    // the TUI). Not a settings.json key — it is system state read live.
    ...(isLinux && svc && svc.supported ? [{ title: T.set_service, sub: T.set_serviceSub + (svc.active ? " " + T.set_serviceActive : ""), control: (
      <window.Toggle on={!!svc.active} onChange={applyService}/>
    )}] : []),
  ];

  return (
    <section className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 22, maxWidth: 720 }}>
      <Header title={T.nav_settings} sub={T.set_subtitle}/>

      {error && (
        <div style={{
          background: "color-mix(in srgb, var(--brand-bad) 12%, transparent)",
          border: "1px solid color-mix(in srgb, var(--brand-bad) 35%, transparent)",
          color: "var(--brand-bad)",
          borderRadius: "var(--radius-sm)", padding: "12px 14px", fontSize: 13,
        }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>{T.set_errorTitle}</div>
          <div style={{ color: "var(--text-2)", fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.5 }}>{error}</div>
        </div>
      )}

      <div>
        <div style={{
          fontSize: 11, fontWeight: 600, color: "var(--text-3)",
          letterSpacing: ".06em", textTransform: "uppercase", margin: "0 4px 8px",
        }}>{T.set_groupUpdates}</div>
        <div className="ow-card ow-card--md" style={{ padding: "4px 18px 18px" }}>
          <SettingsRow title={T.set_checkUpdates} sub={T.set_checkUpdatesSub} isLast control={
            <window.Toggle on={!!settings.check_updates_on_start} onChange={(v) => apply("check_updates_on_start", v)}/>
          }/>
          <UpdatePanel T={T} api={api} autoCheck={!!settings.check_updates_on_start}/>
        </div>
      </div>

      {groups.map((g) => (
        <SettingsCard key={g.key} title={g.title}>
          {g.rows.map((r, i) => (
            <SettingsRow key={r.title} title={r.title} sub={r.sub} warn={r.warn}
              control={r.control} isLast={i === g.rows.length - 1}/>
          ))}
        </SettingsCard>
      ))}

      <SettingsCard title={T.set_groupAdvanced}>
        {advancedRows.map((r, i) => (
          <SettingsRow key={r.title} title={r.title} sub={r.sub}
            control={r.control} isLast={i === advancedRows.length - 1}/>
        ))}
      </SettingsCard>
    </section>
  );
};

// ── Update panel (lives inside About) ──────────────────────────────
// Drives the "check for updates" → "update now" flow. Checking is synchronous
// over the bridge; applying (Windows) runs in the background and reports
// download progress + phases via the outwarp:update event. On Linux there is
// no .exe to apply, so check_for_updates() returns {manual, command} and we
// show the install one-liner instead.
const UpdatePanel = ({ T, api, autoCheck }) => {
  const [state, setState] = useState("idle"); // idle|checking|current|available|downloading|applying|error
  const [info, setInfo] = useState(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const doCheck = useCallback(async () => {
    if (!api) return;
    setState("checking");
    setError("");
    const r = await api.check_for_updates();
    setInfo(r);
    if (r.error) { setState("error"); setError(r.error); return; }
    setState(r.available ? "available" : "current");
  }, [api]);

  // Auto-check once on mount when the user opted in.
  useEffect(() => { if (autoCheck) doCheck(); }, [autoCheck, doCheck]);

  // Progress + phase events emitted by apply_update() on Windows.
  useBridgeEvent("update", useCallback((d) => {
    if (d.phase === "downloading") { setState("downloading"); setProgress(d.progress || 0); }
    else if (d.phase === "applying") { setState("applying"); }
    else if (d.phase === "error") { setState("error"); setError(d.error || ""); }
    else if (d.phase === "current") { setState("current"); }
  }, []));

  const doApply = async () => { if (api) await api.apply_update(); };
  const copyCmd = async (cmd) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (_) {}
  };

  const wrap = { marginTop: 18, paddingTop: 18, borderTop: "1px solid var(--line)" };

  if (state === "checking")
    return <div style={wrap}><span style={{ fontSize: 13, color: "var(--text-3)" }}>{T.upd_checking}</span></div>;

  if (state === "downloading")
    return (
      <div style={{ ...wrap, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 13, color: "var(--text-2)" }}>{T.upd_downloading} {progress}%</div>
        <div style={{ height: 6, borderRadius: 4, background: "var(--line)", overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${progress}%`, background: "var(--brand)", transition: "width .2s" }}/>
        </div>
      </div>
    );

  if (state === "applying")
    return <div style={wrap}><span style={{ fontSize: 13, color: "var(--text-2)" }}>{T.upd_applying}</span></div>;

  if (state === "error")
    return (
      <div style={{ ...wrap, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 13, color: "var(--brand-bad)" }}>{T.upd_error}</div>
        {error && <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-3)", wordBreak: "break-all" }}>{error}</div>}
        <div style={{ display: "flex", gap: 8 }}>
          <window.Btn kind="ghost" size="sm" onClick={doCheck}>{T.upd_check}</window.Btn>
          {info?.html_url && <window.Btn kind="ghost" size="sm" onClick={() => api?.open_url(info.html_url)}>{T.upd_seeReleases}</window.Btn>}
        </div>
      </div>
    );

  if (state === "current")
    return (
      <div style={{ ...wrap, display: "flex", alignItems: "center", gap: 10 }}>
        <window.Pill tone="good">v{info?.latest || info?.current}</window.Pill>
        <span style={{ fontSize: 13, color: "var(--text-2)", flex: 1 }}>{T.upd_current}</span>
        <window.Btn kind="ghost" size="sm" onClick={doCheck}>{T.upd_check}</window.Btn>
      </div>
    );

  if (state === "available" && info)
    return (
      <div style={{ ...wrap, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>{T.upd_available}</span>
          <window.Pill tone="brand">v{info.latest}</window.Pill>
        </div>
        {info.notes && (
          <div className="ws-scroll" style={{
            background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 10,
            padding: "10px 12px", maxHeight: 160, overflow: "auto",
          }}>
            <window.Markdown text={info.notes}/>
          </div>
        )}
        {info.manual ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 13, color: "var(--text-2)" }}>{T.upd_linux}</div>
            <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
              <code style={{
                flex: 1, fontFamily: "var(--font-mono)", fontSize: 12, background: "var(--bg)",
                border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px",
                color: "var(--text)", wordBreak: "break-all",
              }}>{info.command}</code>
              <window.Btn kind="ghost" size="sm" onClick={() => copyCmd(info.command)}>{copied ? T.upd_copied : T.upd_copy}</window.Btn>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 8 }}>
            <window.Btn kind="primary" size="md" onClick={doApply}>{T.upd_now}</window.Btn>
            <window.Btn kind="ghost" size="md" onClick={() => api?.open_url(info.html_url)}>{T.upd_seeReleases}</window.Btn>
          </div>
        )}
      </div>
    );

  return <div style={wrap}><window.Btn kind="ghost" size="sm" onClick={doCheck}>{T.upd_check}</window.Btn></div>;
};

// ── Health checks (lives inside About) ─────────────────────────────
// The checks behind `outwarp doctor`. Read-only: a failing check shows its
// remediation and the command to copy, never runs it.
const DiagnosticsPanel = ({ T, api }) => {
  const [state, setState] = useState("idle"); // idle|running|done|error
  const [results, setResults] = useState([]);
  const [copied, setCopied] = useState("");

  const run = useCallback(async () => {
    if (!api) return;
    setState("running");
    try {
      const r = await api.run_diagnostics();
      if (r && r.ok) { setResults(r.results || []); setState("done"); }
      else setState("error");
    } catch (_) { setState("error"); }
  }, [api]);

  const copy = async (cmd) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(cmd);
      setTimeout(() => setCopied(""), 2000);
    } catch (_) {}
  };

  const tone = { pass: "good", warn: "warn", fail: "bad", skip: "neutral" };
  const label = { pass: T.diag_pass, warn: T.diag_warn, fail: T.diag_fail, skip: T.diag_skip };
  // The command gets its own copyable line. Drop it from the remediation only
  // when it closes the sentence ("…: cmd"); cutting it from the middle leaves
  // broken prose ("Run `` (writes …)").
  const hint = (r) => {
    if (r.status !== "fail" && r.status !== "warn") return "";
    const t = (r.remediation || "").trim();
    if (!r.command || !t.endsWith(r.command)) return t;
    return t.slice(0, -r.command.length).replace(/[\s:：`]+$/, "");
  };
  const problems = results.filter((r) => r.status === "fail" || r.status === "warn").length;

  return (
    <div>
      <div style={{
        fontSize: 11, fontWeight: 600, color: "var(--text-3)",
        letterSpacing: ".06em", textTransform: "uppercase", margin: "0 4px 8px",
      }}>{T.diag_title}</div>
      <div className="ow-card ow-card--md" style={{ overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 200, fontSize: 13, color: "var(--text-2)" }}>
            {state === "done" ? (problems ? T.diag_issues : T.diag_allOk)
              : state === "error" ? T.diag_error : T.diag_sub}
          </div>
          <window.Btn kind="ghost" size="md" onClick={run} disabled={state === "running"}>
            {state === "running" ? T.diag_running : state === "done" ? T.diag_rerun : T.diag_run}
          </window.Btn>
        </div>
        {state === "done" && results.map((r, i) => (
          <div key={`${r.name}-${i}`} style={{
            padding: "12px 18px", borderTop: "1px solid var(--line)",
            display: "grid", gridTemplateColumns: "96px 1fr", gap: 14, alignItems: "start",
          }}>
            <window.Pill tone={tone[r.status] || "neutral"}>{label[r.status] || r.status}</window.Pill>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{r.name}</div>
              {r.detail && <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2, wordBreak: "break-word" }}>{r.detail}</div>}
              {hint(r) && (
                <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{hint(r)}</div>
              )}
              {r.command && (r.status === "fail" || r.status === "warn") && (
                <button type="button" onClick={() => copy(r.command)} className="ow-link" style={{
                  marginTop: 6, fontFamily: "var(--font-mono)", fontSize: 11.5, textAlign: "left", wordBreak: "break-all",
                }}>
                  {copied === r.command ? `${T.upd_copied} ✓` : `$ ${r.command}`}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// ── About ──────────────────────────────────────────────────────────
const About = ({ T, api, settings }) => {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.get_app_info().then((data) => { if (alive) setInfo(data); });
    return () => { alive = false; };
  }, [api]);

  // Best-effort: any failure to open the URL is logged server-side and the
  // bridge returns {ok:false}. We don't surface it inline because the only
  // realistic failure is a Linux box without a default browser, which we
  // can't fix from here anyway.
  const openUrl = (url) => api?.open_url(url);
  // For a bug report: version, system and Python in one line.
  const [copied, setCopied] = useState(false);
  const copyInfo = async () => {
    try {
      await navigator.clipboard.writeText(`OutWarp ${info.version} · ${info.platform} · Python ${info.python}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (_) {}
  };

  if (!info) {
    return (
      <section style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 720 }}>
        <Header title={T.nav_about} sub={T.about_sub}/>
      </section>
    );
  }

  return (
    <section className="ow-screen" style={{ display: "flex", flexDirection: "column", gap: 22, maxWidth: 720 }}>
      <Header title={T.nav_about} sub={T.about_sub}/>

      <div className="ow-card ow-card--md" style={{ padding: 24 }}>
        <window.WSWordmark size={22} color="var(--text)" accent="var(--brand)"/>
        <div style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <window.Pill tone="brand">{T.about_version} {info.version}</window.Pill>
          {settings?.advanced && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--text-3)" }}>
              {info.platform} · Python {info.python}
            </span>
          )}
        </div>
        <div style={{
          marginTop: 14, fontSize: 13, color: "var(--text-2)", lineHeight: 1.6,
        }}>
          {T.about_blurb}
        </div>
        <div style={{ marginTop: 18, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <window.Btn kind="primary" size="md" onClick={() => openUrl(info.repo_url)}>
            {T.about_openRepo}
          </window.Btn>
          <window.Btn kind="ghost" size="md" onClick={() => openUrl(`${info.repo_url}/releases`)}>
            {T.about_releases}
          </window.Btn>
          <window.Btn kind="ghost" size="md" onClick={copyInfo}>
            {copied ? `${T.upd_copied} ✓` : T.about_copy}
          </window.Btn>
        </div>
      </div>

      <DiagnosticsPanel T={T} api={api}/>

      <div>
        <div style={{
          fontSize: 11, fontWeight: 600, color: "var(--text-3)",
          letterSpacing: ".06em", textTransform: "uppercase",
          margin: "0 4px 8px",
        }}>{T.about_thirdParty}</div>
        <div className="ow-card ow-card--md" style={{ overflow: "hidden" }}>
          {info.third_party.map((p, i) => (
            <div key={p.name} style={{
              display: "grid", gridTemplateColumns: "1fr auto auto",
              gap: 16, alignItems: "center", padding: "14px 18px",
              borderTop: i === 0 ? "none" : "1px solid var(--line)",
            }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{p.name}</div>
              <window.Pill tone="neutral">{p.license}</window.Pill>
              <button onClick={() => openUrl(p.url)} className="ow-link" type="button">
                {T.about_openUrl}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div style={{
        fontSize: 11, color: "var(--text-3)", lineHeight: 1.6, padding: "0 4px",
      }}>
        {T.about_disclaimer}
      </div>
    </section>
  );
};

// Catch errors that escape React's render cycle (event handlers, async
// callbacks, bridge promises) and forward them to the Python log so a field
// crash leaves a trace instead of a silent renderer. The boundary below handles
// render-time errors and the user-facing recovery screen.
window.addEventListener("error", (e) => {
  try { window.pywebview?.api?.report_ui_error?.(`window.error: ${e.message} @ ${e.filename || "?"}:${e.lineno || 0}`); } catch (_) {}
});
window.addEventListener("unhandledrejection", (e) => {
  try {
    const r = e.reason;
    window.pywebview?.api?.report_ui_error?.(`unhandledrejection: ${(r && (r.stack || r.message)) || r}`);
  } catch (_) {}
});

ReactDOM.createRoot(document.getElementById("root")).render(
  <window.ErrorBoundary><App/></window.ErrorBoundary>
);
