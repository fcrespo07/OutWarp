# Bugs conocidos — OutWarp

Catálogo vivo de bugs detectados durante el desarrollo, con su estado, causa raíz, fix aplicado y notas para no repetirlos.

Leyenda de estado:

- ✅ Resuelto
- 🟡 Resuelto parcialmente / pendiente verificar
- 🔴 Abierto, bloquea 1.0 (crítico o alto)
- 🟢 Abierto, menor: no bloquea, planificado

---

## Resueltos

### ✅ B-055 — Windows: el menú de la bandeja queda tapado por la barra de tareas
**Síntomas:** Reportado por el autor (2026-12-15). A veces, al hacer clic derecho en el icono de la bandeja, la última opción del menú queda debajo de la barra de tareas y no se puede pulsar.
**Causa raíz:** pystray ancla el menú (`TPM_BOTTOMALIGN`) a la posición exacta del cursor, que está sobre la barra de tareas, fuera del área de trabajo.
**Fix:** `tray_win.install_menu_fix` sustituye el manejador de clic derecho y limita el ancla al área de trabajo del monitor (`clamp_to_work_area`). Si los internos de pystray no son los esperados, se queda el comportamiento original. Pendiente 👤: probarlo en Windows real (barra abajo, arriba, a un lado, varios monitores).

### ✅ B-054 — Windows: el icono de la notificación «sigue en segundo plano» no refleja el estado
**Síntomas:** Reportado por el autor (2026-12-15). El icono de la notificación es el del ejecutable, sin el punto de estado que sí lleva el de la bandeja.
**Causa raíz:** `Icon.notify` de pystray no pasa `hBalloonIcon`, así que Windows usa el icono estático de la aplicación.
**Fix:** `tray_win.notify_with_state_icon` envía la notificación con `NIIF_USER` y el icono actual de la bandeja. Si falla, cae a `Icon.notify`. Pendiente 👤: verlo en Windows real.

### ✅ B-053 — Windows: la ventana sale en blanco al arrancar con el sistema
**Síntomas:** Reportado por el autor (2026-12-15): las dos últimas veces que inició Windows, la ventana se veía toda en blanco.
**Causa raíz (hipótesis, sin reproducir en Windows):** con el arranque oculto en el inicio de sesión, WebView2 puede quedarse con una página sin cargar o sin pintar, y nada lo detectaba.
**Fix:** la página avisa a Python (`Api.ui_ready`) cuando monta; `UiWatchdog` recarga la página (hasta 3 veces, cada 12 s) si no avisa, y al abrir la ventana desde la bandeja la recarga si el DOM está vacío. El log dice `UI looks blank (...)` cuando actúa. Pendiente 👤: si vuelve a pasar, mirar `outwarp.log` por esa línea.

### ✅ B-052 — Windows: «Iniciar al arrancar Windows» no arrancaba nada (cliente y servidor)
**Síntomas:** Hallazgo de la revisión de UX en Windows (2026-11-27), por lectura del código; sin reporte del autor. Ni las casillas «Iniciar OutWarp Client/Server al arrancar Windows» del instalador ni el ajuste «Iniciar al iniciar sesión» del cliente hacían que OutWarp arrancase al entrar en Windows.
**Causa raíz:** `outwarp-gui.exe` y `outwarp-server-gui.exe` piden elevación en su manifiesto (`uac_admin=True`, B-027). Windows no lanza programas que requieren elevación desde la carpeta Inicio ni desde `HKCU\…\Run` al iniciar sesión: los salta sin aviso. El instalador ponía un acceso directo en la carpeta Inicio y el cliente escribía el valor `Run`. Además, las tareas `schtasks` de B-034 heredaban los valores por defecto del Programador de tareas: no arrancan con batería y se cortan a las 72 h.
**Fix (2026-11-27):** una tarea programada por usuario `\OutWarp\StartClient-<usuario>` (y `StartServer-<usuario>` desde el instalador) al iniciar sesión, «con los privilegios más altos», con batería, sin límite de tiempo y prioridad normal (`platforms/windows.py`, `outwarp.iss`). El cliente pasa a la tarea una entrada vieja al arrancar y, si la tarea la creó el instalador, activa su ajuste. Una actualización silenciosa no la vuelve a crear (respeta que el usuario la quitara). El desinstalador borra las tareas y el valor `Run`; las de B-034 pasan a arrancar con batería.
**Prevención:** un ejecutable con `uac_admin` solo arranca al iniciar sesión con una tarea programada. Tests en `client/tests/test_platforms.py` y `test_installer_iss.py`. Pendiente 👤: probarlo en Windows real (instalador y ajuste).

### ✅ B-051 — GUI del cliente: "No se pudo iniciar la interfaz — d.get_status is not a function"
**Síntomas:** Reportado por el autor (2026-11-27, Windows, 0.20.2). Al abrir la ventana sale la pantalla "No se pudo iniciar la interfaz" con `d.get_status is not a function`. Es intermitente: depende de lo rápido que arranque el WebView.
**Causa raíz:** `waitForBridge()` daba el puente por listo en cuanto existía `window.pywebview.api`, pero pywebview crea ese objeto antes de colgarle los métodos de Python (llegan justo antes de `pywebviewready`). La primera llamada, `get_status()`, caía en esa ventana.
**Fix (2026-11-27):** `waitForBridge()` espera a que `api.get_status` sea una función (`client/outwarp/ui/app.jsx`, bundle regenerado). La GUI de escritorio del servidor tenía el mismo patrón en `waitForPywebview()` (`server/outwarp_server/ui/transport.js`) y se corrigió igual.
**Prevención:** no usar la existencia de `window.pywebview.api` como señal de "listo"; comprobar un método concreto o esperar `pywebviewready`.

### ✅ B-001 — `uninstall` no existía y faltaban métodos en la ABC de plataforma
**Síntomas:** No había forma limpia de revertir `setup`. La interfaz `ServerPlatform` tampoco exponía la operación.
**Causa raíz:** Comando y métodos no implementados.
**Fix:** Añadido `_cmd_uninstall` con confirmación + `uninstall_wg_config()` y `uninstall_wstunnel_service()` en la ABC y en `LinuxServerPlatform`. (commit `5376bed`)
**Prevención:** Cuando se añade un `setup`/`install`, planificar el inverso desde el principio y cubrirlo con tests.

### ✅ B-002 — Wizard del servidor moría con `EOFError` al lanzarse vía `curl | bash`
**Síntomas:** Al usar el one-liner, el primer `input()` del wizard recibía EOF y abortaba.
**Causa raíz:** `stdin` del proceso era el contenido del pipe, no el TTY del usuario.
**Fix:** El instalador lanza el wizard con `</dev/tty` para reabrir entrada interactiva. (commit `802e80e`)
**Prevención:** Cualquier wizard interactivo invocado desde un instalador `curl|bash` debe redirigir explícitamente a `/dev/tty`.

### ✅ B-003 — `ModuleNotFoundError` ejecutando `warpsocket-server` como usuario no-root
**Síntomas:** Tras `sudo install.sh`, el binario fallaba al importarse para usuarios distintos de root.
**Causa raíz:** Instalación editable (`pip install -e`) dejaba el código en `/root/WarpSocket` (perms 700), inaccesible para otros usuarios. El symlink en `/usr/local/bin` apuntaba a un venv que cargaba `sys.path` desde esa ruta.
**Fix:** El instalador usa `pip install` sin `-e` (copia los paquetes al venv). (commit `3977d75`)
**Prevención:** Nunca usar instalación editable para deploys de producción cuando el repo de origen vive en un home con permisos restrictivos.

### ✅ B-004 — Cliente Windows: `route add` requería elevación, fallaba silencioso
**Síntomas:** El cliente arrancaba sin admin, no podía añadir la ruta de bypass al endpoint y la conexión moría.
**Causa raíz:** `route add` en Windows necesita admin. La app no se auto-elevaba.
**Fix:** `_ensure_elevated()` en `app.py` que detecta falta de admin y relanza vía `ShellExecuteW("runas", ...)`. (commit `2364894`)
**Prevención:** Toda operación que toque la tabla de rutas o servicios del SO debe verificarse al arranque de la app y forzar elevación si falta.

### ✅ B-005 — Servidor: clientes WG conectados pero sin internet
**Síntomas:** El handshake WireGuard funcionaba, los pings al servidor también, pero el cliente no salía a internet.
**Causa raíz:** Faltaba `net.ipv4.ip_forward=1` persistente y reglas iptables NAT MASQUERADE / FORWARD.
**Fix:** `build_server_wg_conf` añade `PostUp`/`PostDown` con sysctl + iptables, y el wizard escribe `/etc/sysctl.d/99-warpsocket.conf` para persistencia. (commit `8285ec7`)
**Prevención:** Para cualquier servidor WireGuard que actúe de gateway, verificar siempre los tres ingredientes: ip_forward, FORWARD ACCEPT y NAT POSTROUTING.

### ✅ B-006 — Visor de logs roto en el cliente (thread-safety tkinter/pystray)
**Síntomas:** Click en "Ver logs" desde el menú del tray congelaba la app o no abría nada.
**Causa raíz:** pystray ejecuta callbacks en su propio thread; tkinter sólo admite operaciones desde el thread principal.
**Fix:** Patrón cola + polling — los callbacks del tray hacen `ui_queue.put(...)` y un `root.after(50, _pump_ui_queue)` consume desde el main thread. Tray usa `run_detached()` para no bloquear el loop principal. (commits `e664a8f`, `f016b71`)
**Prevención:** Cualquier integración tray ↔ tkinter debe pasar por una cola; nunca llamar widgets directamente desde callbacks de pystray.

### ✅ B-007 — `add-client` escribía `wg0.conf` en el path equivocado
**Síntomas:** Tras `add-client`, el peer no aparecía en WireGuard hasta editar a mano.
**Causa raíz:** El comando escribía la conf en `/etc/warpsocket/` en vez de delegar en `platform.install_wg_config()`, que sabe que la ruta correcta es `/etc/wireguard/wg0.conf`.
**Fix:** `add-client` y `revoke-client` ahora llaman a `platform.install_wg_config()`. (commit `f016b71`)
**Prevención:** Nunca duplicar paths del SO en `cli.py`; toda escritura de configuración del sistema pasa por el módulo `platforms/`.

### ✅ B-008 — `list-clients` no mostraba estado en vivo
**Síntomas:** Sólo listaba nombre/IP del fichero de config, sin saber quién está realmente conectado.
**Causa raíz:** Faltaba parsear `wg show wg0 dump`.
**Fix:** Añadido `LivePeer` + `get_live_peers()` y nuevas columnas (online/offline/idle, último handshake, RX/TX). (commit `8da9432`)
**Prevención:** Para cualquier comando "list" sobre un servicio runtime, separar siempre estado declarado (config) de estado real (runtime).

### ✅ B-009 — Instalador Linux fallaba con `ensurepip is not available`
**Síntomas:** En sistemas con Python pero sin el paquete `pythonX.Y-venv`, `python -m venv` rompía.
**Causa raíz:** Las distros Debian/Ubuntu separan `venv` en su propio paquete y no lo incluyen con la build mínima de Python.
**Fix:** `ensure_python_venv()` valida `python -m venv --help` y, si falla, instala `pythonX.Y-venv` vía apt. (commit `4369aa0`)
**Prevención:** Detectar capacidades reales (probar el comando) en vez de asumir que `python` instalado implica venv funcional.

### ✅ B-010 — Comandos privilegiados crasheaban sin `sudo`
**Síntomas:** `add-client`/`revoke-client`/etc. lanzaban tracebacks crípticos al intentar escribir en `/etc/`.
**Causa raíz:** No se validaba EUID antes de ejecutar comandos que requieren root.
**Fix:** `_require_root()` + `_PRIVILEGED_COMMANDS` frozenset. Mensaje claro pidiendo `sudo`. (commit `658c623`)
**Prevención:** Cada comando que toca `/etc/` o servicios del SO debe declarar explícitamente que necesita root.

### ✅ B-011 — `uninstall` dejaba huérfanos (venv, symlink, sysctl drop-in)
**Síntomas:** Tras `uninstall`, `/opt/warpsocket-server`, `/usr/local/bin/warpsocket-server` y `/etc/sysctl.d/99-warpsocket.conf` seguían en disco.
**Causa raíz:** El comando sólo limpiaba la conf de WG y el unit de systemd.
**Fix:** `uninstall_wg_config()` borra el sysctl drop-in y reaplica `sysctl --system`; `_spawn_deferred_cleanup()` lanza un script bash separado que borra el venv y el symlink tras salir el proceso (no se puede borrar el venv que estás ejecutando). (commit `3516456`)
**Prevención:** Cuando un proceso se desinstala a sí mismo, la limpieza del propio binario tiene que diferirse a otro proceso.

### ✅ B-012 — Servidor Linux Mint pierde su propia conexión a internet tras `setup`
**Síntomas:** Al instalar WarpSocket en Mint (VirtualBox, Red NAT), la VM servidor pierde acceso a internet (no sólo el cliente: el propio servidor).
**Causa raíz confirmada:** Dos problemas combinados:
1. `wg-quick` con `Table = auto` (por defecto) modifica la tabla de rutas del kernel al levantar `wg0`, pudiendo dejar la ruta default inaccesible en setups con NetworkManager o VirtualBox NAT.
2. Las reglas `iptables -A FORWARD` se añadían al final de la cadena; si `ufw` tiene política DROP por defecto, su regla DROP precede a nuestro ACCEPT y bloquea el tráfico de forwarding del cliente (y en algunos setups también afecta al servidor).
**Fix:**
- Añadido `Table = off` en la sección `[Interface]` del servidor: wg-quick ya no toca la tabla de rutas; el routing lo gestiona iptables vía MASQUERADE. La ruta directa `10.0.0.0/24 dev wg0` la crea el kernel al asignar la IP a la interfaz.
- Cambiado `-A FORWARD` por `-I FORWARD 1` y `-I FORWARD 2` en PostUp: las reglas ACCEPT se insertan al principio de la cadena, antes de cualquier DROP de ufw u otras políticas.
- Añadida función `_configure_ufw_if_active()` en el wizard: si ufw está activo, abre el puerto wstunnel y pone `DEFAULT_FORWARD_POLICY="ACCEPT"` en `/etc/default/ufw`.
**Prevención:** Para cualquier servidor WG gateway: siempre `Table = off` + `-I` en lugar de `-A` para reglas FORWARD. El wizard debe detectar ufw automáticamente.

### ✅ B-013 — `list-clients` no refleja cambios entre ejecuciones rápidas
**Síntomas:** Tras conectar/desconectar un cliente, varias ejecuciones consecutivas devuelven el mismo estado.
**Causa raíz:** Comportamiento esperado de WireGuard. `wg show dump` devuelve el último handshake conocido. WireGuard renegocia sesiones cada ~2 minutos cuando hay tráfico, o cuando una sesión lleva ~3 minutos sin actividad. El threshold `_ONLINE_WINDOW_SECONDS = 180` refleja este TTL: un peer no puede marcarse como "offline" en menos de 3 minutos desde el último handshake porque WireGuard mantiene la sesión abierta ese tiempo.
**No hay fix de código**: es una limitación de la API de WireGuard. El estado se actualiza dentro de la ventana de 3 minutos para peers con tráfico activo.
**Prevención:** Documentar en `--help` de `list-clients` que el estado offline puede tardar hasta 3 minutos en reflejarse.

### ✅ B-014 — Cliente Windows: la auto-elevación no dispara UAC
**Síntomas:** Pese a `_ensure_elevated()`, ejecutando como usuario no-admin la app arranca sin pedir UAC y luego falla en `route add`.
**Causa raíz:** Cuando pip instala el entry point en Windows, crea `warpsocket.exe` en `Scripts/`. Al ejecutarlo, `sys.argv[0]` apuntaba a ese `.exe`, pero el código usaba siempre `sys.executable` (python.exe) + script path. Llamar a `ShellExecuteW("runas", "python.exe", "warpsocket.exe")` relanzaba Python sin los argumentos correctos para activar la app.
**Fix:** Añadida detección del caso pip entry point: si `sys.argv[0].endswith(".exe")`, se relanza ese `.exe` directamente elevado con `params=None`. Tres ramas: PyInstaller (frozen), pip .exe, y python directo.
**Prevención:** Cualquier app con auto-elevación en Windows debe distinguir los tres casos de arranque (frozen / pip exe / python script) explícitamente.

### ✅ B-015 — Botón "Ver logs" sigue sin abrir nada en Windows
**Síntomas:** Tras el fix de thread-safety (B-006), el botón sigue sin responder en algunos casos.
**Causa raíz:** Dos problemas:
1. Múltiples clicks abrían ventanas huérfanas sin enfocar porque la ventana previa podía seguir abierta pero no visible (detrás de otras).
2. `CTkToplevel` en algunas versiones de customtkinter/Windows no se renderiza correctamente si el root no ha procesado sus primeras tareas de idle (`update_idletasks` no llamado antes de crear la ventana hija).
**Fix:**
- Singleton: `_log_window` dict en módulo guarda referencia a la ventana activa; si ya existe y `winfo_exists()` devuelve True, se hace `deiconify()` + `lift()` + `focus_force()` en vez de abrir otra.
- Llamada a `root.update_idletasks()` antes de crear `CTkToplevel`.
- `win.deiconify()` explícito tras crear la ventana para garantizar que no arranque minimizada.
**Prevención:** Toda ventana secundaria en una app de bandeja debe ser singleton con mecanismo de re-raise.

### ✅ B-016 — Cliente Windows: WireGuard no se cierra del todo al desconectar
**Síntomas:** Tras pulsar "Salir" (o reconectar), el túnel WireGuard queda visible en WireGuard for Windows o el servicio sigue apareciendo activo en `sc query`. Los reintentos de conexión fallaban en `tcp_probe` porque el adaptador WG (con `AllowedIPs=0.0.0.0/0`) seguía activo cuando ya se había borrado la ruta de bypass.
**Causa raíz:** Tres problemas combinados en `platforms/windows.py`:
1. `wireguard.exe /uninstalltunnelservice <name>` es **asíncrono**: el proceso retorna inmediatamente pero el SCM sigue parando el servicio en background. `disconnect()` no esperaba a que desapareciera.
2. El fichero `.conf` en `%LOCALAPPDATA%\WarpSocket\wireguard\<name>.conf` **no se borraba** tras el uninstall. WireGuard for Windows lo detecta y lo lista como "tunnel disponible" aunque el servicio esté parado.
3. Sin polling posterior, la ruta de bypass se borraba mientras el adaptador WG aún enrutaba tráfico → `tcp_probe` fallaba en el siguiente intento.
**Fix:** `uninstall_wg_tunnel` ahora hace polling de `sc query WireGuardTunnel$<name>` tras el uninstall (timeout 8 s, polling 250 ms) y borra el `.conf` una vez confirmado que el servicio ha desaparecido. Warning en log si se agota el timeout.
**Prevención:** Cualquier operación con SCM de Windows debe asumir asincronía y esperar confirmación explícita antes de modificar rutas o ficheros dependientes.

### ✅ B-017 — wstunnel muere <1 segundo: no verifica cert auto-firmado correctamente
**Síntomas:** El log del cliente muestra "Starting wstunnel" seguido de "Tunnel died unexpectedly" ~700 ms después. El servidor no registra ninguna conexión WebSocket tras el fingerprint check. Los reintentos fallan en `tcp_probe` (B-016 cascada).
**Causa raíz:** wstunnel valida el certificado TLS del servidor contra el CA store del sistema operativo. El certificado auto-firmado generado por el wizard no está en ningún CA store → wstunnel sale inmediatamente con error de verificación TLS.
**Fix:** Añadido `--dangerous-disable-certificate-verification` al comando de wstunnel en `build_wstunnel_command`. La seguridad de identidad del servidor la proporciona el pinning SHA-256 (`verify_tls_fingerprint`) que se ejecuta antes de arrancar wstunnel, por lo que omitir la validación CA de wstunnel no introduce vulnerabilidades adicionales.
**Prevención:** Al integrar cualquier binario externo que haga TLS, verificar siempre cómo gestiona certs auto-firmados. No asumir que el flujo Python y el binario heredan la misma configuración de confianza TLS.

### ✅ B-018 — Enrolamiento imposible: el listener estaba en un segundo puerto público, y en Linux/systemd nadie lo arrancaba
**Síntomas:** Todo perfil de enrolamiento (el formato por defecto desde 0.11.0) fallaba al importar con "Could not reach the enrolment endpoint"; `list-clients` mostraba clientes en "enrolment expired". En el despliegue k3s real: 443 reenviado, ningún peer con handshake en 17 h. `doctor` en verde.
**Causa raíz:** Dos problemas: (1) en la rama autofirmada el listener (`enroll_server.py`) escuchaba en `0.0.0.0:8444` con su propio TLS: un segundo puerto que ni `deploy/README.md`, ni el configmap, ni el panel, ni `doctor` mencionaban, y que ningún router doméstico tenía abierto; (2) en la instalación Linux con systemd el listener solo existía dentro de `ServerManager._do_start()`, que solo `serve`/GUI/Windows mantienen vivo — el wizard escribe las units de wstunnel y wg-quick y sale, así que nada lo ejecutaba jamás.
**Fix:** El listener solo escucha en loopback (HTTP plano) y el cliente lo alcanza como forward TCP de wstunnel por el propio puerto del túnel (`--restrict-to 127.0.0.1:<enroll_port>` además del de WireGuard; `.owcfg` v4 con `enrollment.remote_port`). En Linux, nueva `outwarp-enroll.service` (setup/restart/uninstall/status/doctor). Verificado e2e con el wstunnel 10.5.2 real (`server/tests/test_enroll_transport_e2e.py`).
**Prevención:** Cualquier superficie que un cliente deba alcanzar "antes del túnel" tiene que (a) ir por el puerto que ya está abierto y (b) tener un supervisor en **cada** plataforma (`ServerPlatform.manages_enroll_service`). `doctor` debe cubrirla: un check verde con enrolamiento imposible es lo que ocultó esto.

### ✅ B-019 — DNS del túnel y ping de verificación fuera del túnel
**Síntomas:** Con el túnel "conectado", los nombres no resolvían en redes hostiles (o resolvían por fuera, a la vista de la red); un servidor sin NAT (B-005) aparecía como conectado con tráfico.
**Causa raíz:** Desde 0.12.1 `escape_set()` excluía `1.1.1.1` de `AllowedIPs` para que el rung `direct-hostile` pudiera resolver el endpoint con WG ya instalado. Pero `1.1.1.1` es también el DNS por defecto de todo perfil (`owcfg.py`) y el destino del ping "handshake pero sin tráfico por el túnel" (`Tunnel._await_ping`). Fuga de DNS + verificación que nunca podía fallar.
**Fix:** `tunnel._with_addresses()` resuelve cada rung (resolver del sistema; `1.1.1.1` en crudo para los rungs hostiles; también el host del proxy) **antes** de levantar WG y le pasa a wstunnel la IP con `--tls-sni-override`/`Host:` = hostname (comprobado en el fuente de wstunnel 10.5.2: el SNI override es el `ServerName` contra el que rustls verifica). `escape_set()` excluye las IPs resueltas, no el resolver.
**Prevención:** Nada que vaya en `AllowedIPs`/allowlist del kill switch puede coincidir con un destino que **debe** ir por el túnel. Un test lo fija (`test_the_tunnel_dns_and_the_verification_ping_stay_inside_the_tunnel`).

### ✅ B-020 — `outwarp-cli daemon` y `outwarp-server serve` se rendían sin salir
**Síntomas:** Portátil arrancado antes de tener Wi-Fi: sin túnel hasta reiniciar la unit a mano. Pod/contenedor con wstunnel muerto: proceso vivo, nada escuchando, solo el liveness probe (si coincidía el puerto) lo reiniciaba.
**Causa raíz:** Ambos esperaban en un `Event` que solo una señal ponía; `FAILED`/`ERROR` no lo tocaban → `Restart=on-failure` y la restart policy nunca actuaban.
**Fix:** Salida con código 3 en `FAILED`/`ERROR`. El daemon solo notifica una conexión **perdida** (no un fallo de arranque) y, con kill switch activado, no libera al arrancar la regla que dejó la ejecución anterior.
**Prevención:** Un proceso supervisado que ha llegado a un estado terminal debe **salir**: idle ≠ vivo.

### ✅ B-021 — Panel web con estado congelado y botones que peleaban con el transporte
**Síntomas:** Clientes enrolados por el contenedor `serve` (o añadidos por `kubectl exec`) no aparecían, o seguían como "offline", hasta reiniciar el panel. "Parar" desde el panel tumbaba la VPN del contenedor `serve` (`wg-quick down`) sin que este se enterase; "Iniciar" después lanzaba un segundo wstunnel que moría por puerto ocupado.
**Causa raíz:** `Api` leía la config cargada al arrancar y nunca la recargaba; `ServerManager.stop()/start()` actuaban sobre un transporte que no era suyo.
**Fix:** `ServerManager.refresh_config()` (mtime de `server_config.json` y `clients.sqlite`); estado `pending` para slots sin clave; `get_status().service_control` (`full`/`restart`/`none`) y la API rechaza lo que no aplica.
**Prevención:** Cualquier surface "companion" (panel, GUI junto a systemd) debe asumir que el estado lo escriben otros procesos y que el transporte puede no ser suyo.

### ✅ B-022 — La gráfica de tráfico podía dejar de reflejar tráfico real tras un pico
**Síntomas:** Reproducido en vivo: un speed test genera un pico de tráfico y, minutos después, ver un vídeo (tráfico real, confirmado con `wg show wg0 transfer` subiendo) se dibujaba como una línea plana en el sparkline del cliente y en la gráfica de Home.
**Causa raíz:** El sparkline por cliente (`app.jsx`) y la gráfica de tráfico del Home (`AreaChart`, `dash-atoms.jsx`) escalaban su eje con un pico que decaía un 5% por muestra (2 s) sin límite ligado a la ventana visible. Cuanto mayor el pico, más tarda el decaimiento en caer por debajo del valor real actual — con un speed test contra un cliente normal, minutos. Mientras tanto, tráfico real pero menor se dibuja plano contra esa escala vieja.
**Fix:** `window.DSfmt.makeBoundedPeak` (`dash-data.jsx`): en vez de decaer sin límite, recuerda el máximo de las últimas N muestras del máximo de la ventana. El tiempo de recuperación queda acotado (ventana + memoria, ~66 s con los valores por defecto) **independientemente de lo grande que fuera el pico**, y sigue suavizando tráfico realista con ráfagas (vídeo/descargas) sin "respirar" — verificado con simulación numérica de ambos escenarios antes de aplicar el cambio.
**Prevención:** Cualquier "peak-hold" para escalar un eje debe tener una cota de memoria ligada al tamaño de la ventana que se muestra, nunca un decaimiento puramente exponencial sin límite — si no, el tiempo de recuperación crece con la magnitud del pico, que es exactamente el caso que un pico grande (una prueba de velocidad) hace peor.


### ✅ B-023 — Windows: el servicio del túnel queda en `Automatic` y WireGuard se levanta solo en el siguiente arranque
**Síntomas:** Tras apagar, suspender o reiniciar Windows con OutWarp conectado, en el arranque siguiente WireGuard aparece activo sin haber abierto OutWarp — incluso con "Iniciar al iniciar sesión" desactivado, y antes de iniciar sesión. `Get-Service *ireguard*` muestra:


**Causa raíz:** `wireguard.exe /installtunnelservice` registra el servicio del túnel con `StartType = Automatic` — es el comportamiento de wireguard-windows (`manager.InstallTunnel`), no un parámetro que OutWarp pase. `WindowsPlatform.install_wg_tunnel` lo invoca tal cual y nunca reajusta el tipo de arranque; el servicio sólo desaparece en `uninstall_wg_tunnel`, es decir, en un `disconnect()` limpio. Si el equipo se apaga con el túnel levantado, el servicio sobrevive registrado y el SCM lo arranca en el siguiente boot. Es un mecanismo **distinto** del autostart de la app (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, ajuste `start_at_boot`): desactivar ese toggle no impide nada de esto, que es lo que hace el diagnóstico confuso.

**Impacto:** El adaptador WG queda activo con `AllowedIPs` ≈ `0.0.0.0/0` y `Endpoint = 127.0.0.1:<local_port>`, pero sin wstunnel escuchando en ese puerto: no hay handshake y, como el driver WireGuard-NT captura el tráfico antes de consultar la tabla de rutas (ver comentario en `_allowed_ips_excluding`), el equipo se queda efectivamente sin salida a internet hasta abrir OutWarp — que detecta el servicio stale, lo desinstala y lo reinstala — o parar el servicio a mano. Para el usuario esto se ve como "WireGuard se enciende solo y no tengo red".

**Mitigación (usuario):**

```powershell
# quitar el arranque automático sin cortar la conexión actual
Set-Service -Name 'WireGuardTunnel$OutWarp' -StartupType Manual

# o eliminar el servicio residual por completo
& "C:\Program Files\WireGuard\wireguard.exe" /uninstalltunnelservice OutWarp
```

Ambas son temporales: la siguiente conexión recrea el servicio y vuelve a dejarlo en `Automatic`.

**Fix propuesto:** en `client/outwarp/platforms/windows.py`, tras el `/installtunnelservice` correcto, forzar arranque bajo demanda. El servicio lo arranca siempre el propio `install_wg_tunnel` (que además ya limpia cualquier servicio stale antes de reinstalar), así que no se depende en ningún momento del autoarranque del SCM:

```python
# /installtunnelservice lo registra como Automatic: un túnel que quede
# instalado tras un apagado sucio vuelve solo en el siguiente boot, sin
# OutWarp y sin wstunnel debajo. Lo (re)instalamos y arrancamos nosotros en
# cada connect, así que demand start es suficiente.
_run(["sc.exe", "config", f"WireGuardTunnel${name}", "start=", "demand"])
```

Cubrirlo con un test en `client/tests/test_platforms.py`, con la misma estructura que los `test_windows_install_autostart_*`: verificar que la secuencia de llamadas incluye el `sc.exe config ... start= demand` después del install.

**Fix (2026-09-26):** `WindowsPlatform.install_wg_tunnel` ejecuta `sc config WireGuardTunnel$<name> start= demand` justo después de `/installtunnelservice` (un fallo solo se registra en el log, no aborta la conexión). Tests: `test_install_wg_tunnel_sets_demand_start_after_install` y `..._survives_demand_start_failure` en `client/tests/test_platforms.py`. Un servicio que ya esté en `Automatic` por una versión anterior se corrige en la siguiente conexión, porque se reinstala.
**Nota:** el servidor Windows (`server/outwarp_server/platforms/windows.py`) usa la misma llamada, pero allí el arranque automático **sí** es el comportamiento deseado — el fix es sólo para el cliente.

**Prevención:** Al delegar la creación de un servicio en un binario de terceros, no asumir su tipo de arranque por defecto. Si el ciclo de vida lo gestiona la app (instalar al conectar / desinstalar al desconectar), el servicio debe quedar en `demand`, para que un apagado sucio no lo convierta de facto en un servicio de arranque del sistema. Mismo razonamiento que B-016: el estado que deja el SCM sobrevive al proceso que lo creó.

### ✅ B-025 — Windows: cualquier usuario local podía leer la clave privada WireGuard del cliente
**Síntomas:** Hallazgo de la auditoría parcial de 0.14.0. Mientras el túnel está activo (y tras un cierre sucio, hasta la siguiente conexión) `C:\ProgramData\WireGuard\<túnel>.conf` contiene `PrivateKey` en claro, y la carpeta hereda de `C:\ProgramData` lectura para `Users`: cualquier cuenta del equipo, sin ser administradora, podía copiar la clave y suplantar al cliente. La documentación interna decía además que el `.conf` iba cifrado con DPAPI, y no era así.
**Causa raíz:** `install_wg_tunnel` creaba la carpeta y el fichero sin tocar su ACL.
**Fix (2026-09-26):** `WindowsPlatform._restrict_conf_dir()` (`client/outwarp/platforms/windows.py`) aplica a la carpeta, antes de escribir la clave, un DACL sin herencia con solo SYSTEM (el servicio del túnel) y Administradores (el cliente elevado), heredable por los ficheros (`icacls /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F`, por SID porque los nombres se traducen). El `.conf` se borra y se vuelve a crear para que tome ese ACL aunque viniera de una versión anterior. Si `icacls` falla, no se escribe la clave y la conexión falla con `PlatformError`. DPAPI se descartó (decisión del autor): el servicio corre como SYSTEM, así que un blob cifrado por el usuario no le serviría, y uno con alcance de máquina lo puede descifrar cualquier proceso del equipo.
**Prevención:** `test_install_wg_tunnel_locks_conf_dir_before_writing_key` y `test_install_wg_tunnel_refuses_to_write_key_when_acl_fails` en `client/tests/test_platforms.py`.

### ✅ B-026 — Windows: desinstalar con el kill switch enganchado dejaba el equipo sin red
**Síntomas:** Hallazgo de la auditoría de 0.14.0. Si el cliente moría (crash, taskkill, apagón) con el kill switch activo y luego se desinstalaba OutWarp, la política de salida del firewall de Windows seguía en `Block`: el equipo se quedaba sin red y sin ningún OutWarp que lo deshiciera.
**Causa raíz:** `[UninstallRun]` de `installer/windows/outwarp.iss` solo paraba el servicio WireGuard del servidor. Nada restauraba el firewall ni quitaba las reglas `OutWarp-KillSwitch-*`, y el cliente, a propósito, no suelta un switch al arrancar si el ajuste está activo.
**Fix (2026-09-26):** el desinstalador ejecuta `Set-NetFirewallProfile -All -DefaultOutboundAction Allow` **solo si** queda alguna regla `OutWarp-KillSwitch-*` (una política puesta por el usuario no se toca), borra las tres reglas, quita el servicio `WireGuardTunnel$OutWarp` del cliente y borra `{commonappdata}\WireGuard\*.conf` (la clave, B-025).
**Prevención:** `client/tests/test_installer_iss.py` comprueba esas órdenes en el `.iss` y que los nombres de las reglas coinciden con `platforms/windows.py`. Pendiente: probarlo con el instalador real de 0.15.0.

### ✅ B-027 — Windows: `outwarp.exe` ignoraba sus argumentos, no había CLI
**Síntomas:** Hallazgo de la auditoría de 0.14.0. `outwarp.exe status`, `connect`, etc. abrían la GUI y no imprimían nada: en Windows no existía la CLI que documentan README y `--help`.
**Causa raíz:** `outwarp-client.spec` construía un único exe de subsistema GUI (`console=False`) cuyo punto de entrada (`__main__.py` → `app.main`) nunca leía `sys.argv`.
**Fix (2026-09-26):** el mismo esquema que el servidor: `outwarp-gui.exe` (GUI, `uac_admin`, `outwarp/gui_main.py`) y `outwarp.exe` de consola (`asInvoker`, `outwarp.cli:main`) compartiendo `_internal`. Compatibilidad: `outwarp.exe` sin argumentos lanza `outwarp-gui.exe` (accesos directos viejos); la GUI reescribe al arrancar una entrada de autoarranque que aún apunte a `outwarp.exe`; los accesos directos del instalador apuntan a la GUI; `outwarp uninstall` ya no mata con `taskkill` el proceso que lo ejecuta. `python -m outwarp` pasa a ser la CLI. Sin PATH por defecto (como el servidor); la opción de añadirlo desde Ajustes queda para el pulido de UI.
**Prevención:** tests de dispatch en `client/tests/test_cli.py` y de la migración del autoarranque en `test_app.py`. Pendiente: probarlo con el instalador real de 0.15.0.

### ✅ B-028 — Servidor: cambiar `wg_listen_port` desde el panel cortaba a todos los clientes
**Síntomas:** Hallazgo de la auditoría de 0.14.0. Tras cambiar el puerto de WireGuard en el panel, ningún cliente volvía a conectar.
**Causa raíz:** dos fallos. (1) `api.update_server_config` solo reescribía la unit de wstunnel si cambiaba el puerto WSS; con un puerto WG nuevo, systemd reiniciaba wstunnel con el `--restrict-to` viejo. (2) `ServerPlatform.reconcile(force_restart=True)` reiniciaba WireGuard desde el fichero en disco **sin escribir antes el nuevo**, así que seguía con el `ListenPort` viejo (el re-run del wizard pasaba por el mismo sitio). Además, `_save_config_patch` guardaba en la ruta por defecto: un panel con `--config-dir` (el contenedor) perdía el cambio.
**Fix (2026-09-26):** `reconcile` escribe la conf (`ServerPlatform.write_wg_config`, que el contenedor sobrescribe para quitar el `sysctl`) antes del reinicio forzado; cualquier cambio de puerto reescribe la unit desde la config nueva; se refresca el sello de config del manager; el panel guarda en `manager._config_path`.
**Prevención:** `test_wg_port_change_rewrites_the_wstunnel_unit`, `test_update_server_config_saves_to_the_managers_config_path` y los tests de `reconcile` en `server/tests/test_platforms.py`.

### ✅ B-029 — Servidor Windows: `add-client`, `revoke-client`, `rotate-client` y `restart` escribían un `wg0.conf` de Linux
**Síntomas:** Hallazgo de la auditoría de 0.14.0. En un servidor Windows, `restart` fallaba siempre, y las operaciones de clientes (también desde la GUI, que delega en `operations.py`) instalaban una conf que WireGuard for Windows rechaza.
**Causa raíz:** `operations.py` usaba `build_server_wg_conf` (con `PostUp`/`PostDown` de iptables) en vez del builder de Windows. `restart` además desmontaba el túnel dos veces y el paso de wstunnel lanzaba siempre `PlatformError`, porque en Windows wstunnel vive dentro de la app del servidor.
**Fix (2026-09-26):** `wireguard.build_platform_wg_conf` es el único builder para la conf del SO y lo usan `operations.py` y `server_manager._get_wg_conf`. `restart_services` hace un solo `reconcile(force_restart=True)`, y cuando otro proceso es dueño del transporte (`ServerPlatform.transport_owner_note`, Windows) lo dice como aviso, no como error.
**Prevención:** `test_windows_writes_the_windows_wg_conf` y `test_restart_on_windows_points_at_the_app_instead_of_failing`.

### ✅ B-030 — Docker/Kubernetes: `outwarp-server restart` no reiniciaba nada y decía ✓
**Síntomas:** Hallazgo de la auditoría de 0.14.0. `docker exec … outwarp-server restart` reiniciaba WireGuard pero informaba de wstunnel y del listener de enrolamiento como reiniciados sin tocarlos; un cambio de puerto o de argv nunca llegaba al proceso `serve`.
**Causa raíz:** `KubernetesServerPlatform.restart_wstunnel_service` y `restart_enroll_service` eran `pass`; `serve` solo atendía `SIGTERM`/`SIGINT`.
**Fix (2026-09-26):** `serve` atiende `SIGHUP` (bandera; el hilo principal recarga la config y llama a `manager.restart()`); la plataforma del contenedor busca `outwarp-server … serve` con `pgrep` y le manda `SIGHUP`, o falla con un error claro si no hay; el `CMD` del `Dockerfile` hace `exec` para que `serve` sea PID 1.
**Prevención:** `TestServeReload` y `TestContainerRestart` en `server/tests/test_cli.py`.

### ✅ B-031 — Servidor Linux: el setup desde la GUI no instalaba los servicios
**Síntomas:** Hallazgo de la auditoría de 0.14.0. Tras configurar el servidor desde `outwarp-server gui` en Linux, el túnel se paraba al cerrar la ventana, no arrancaba con el sistema y el enrolamiento no tenía listener.
**Causa raíz:** `api.run_setup` solo guardaba la config y dejaba que la GUI ejecutara wstunnel como subproceso; se saltaba todo lo que hace el wizard CLI (forwarding persistente, ufw, units de wstunnel y de enrolamiento).
**Fix (2026-09-26):** esos pasos pasan a `outwarp_server/service_install.install_services()`, sin `rich`, y los usan el wizard CLI y la GUI (cuando `platform.os_managed_transport`). La GUI exige root en Linux y sigue ofreciendo solo la rama autofirmada; dominio + Caddy es del wizard CLI.
**Prevención:** `server/tests/test_service_install.py` y `test_run_setup_installs_the_services_on_linux`.

### ✅ B-032 — TUI: `k` salía de la TUI en vez de desconectar
**Síntomas:** Hallazgo de la auditoría de 0.14.0. En el dashboard, `k` (Disconnect según la ayuda) paraba el túnel y cerraba la TUI; en la pantalla de conexión, `k` (Cancel) también salía, y además bloqueaba el bucle de eventos durante el `stop()`.
**Causa raíz:** `app.exit(0)` tras `mgr.stop()` en `tui/screens/dashboard.py` y `tui/screens/connecting.py`.
**Fix (2026-09-26):** ambos se quedan en la TUI, en el dashboard desconectado; el cancel ejecuta `stop()` fuera del bucle; una transición a `DISCONNECTED` lleva al dashboard.
**Prevención:** tres tests en `client/tests/test_tui_client.py`.

---

### ✅ B-041 — Panel en contenedor: la pantalla «Tráfico» sale toda a 0
**Síntomas:** Reportado por el autor (2026-09-29, 0.16.4 en el pod): «Historial de tráfico» muestra RX/TX total 0 B, pico y media 0 B/s, gráficas vacías y «Por cliente» sin filas, con clientes conectados y moviendo datos.
**Causa raíz:** `traffic_history.DEFAULT_DB_PATH = /var/lib/outwarp/traffic.sqlite`. El `serve` guardaba las muestras en esa ruta, que en el pod está dentro de su propio contenedor y no en el volumen `/data`; el panel es otro contenedor y leía su propia base, vacía. Además la del `serve` se perdía en cada reinicio del pod, y en Windows la ruta no tenía sentido. Otros defectos de la pantalla: con datos, 1 h y 24 h daban una o dos barras de una hora (cubos horarios, sin huecos), el «pico» era la media de la hora más cargada y la media dividía por toda la ventana aunque hubiera 10 minutos de datos; sin datos enseñaba «0 B».
**Fix (2026-09-29, 0.17.0):** la base vive en el directorio de config (`traffic_history.traffic_db_path`, `/data/traffic.sqlite` en la imagen) y la usan `serve`, el panel y la TUI; si existe la vieja se copia una vez (copia, no mueve: otro proceso puede tenerla abierta). `TrafficHistory.series()` da cubos densos por ventana (1 h: 60 de 1 min; 24 h: 96 de 15 min; 7 d: 168 de 1 h), el pico real entre dos muestras y el tiempo cubierto; la API devuelve `has_data`. La pantalla dibuja una gráfica por tiempo con eje y tooltip, sombrea el tramo anterior a la primera muestra, dice «Aún no hay datos» y se refresca cada minuto. El programador toma la primera muestra al arrancar. Tests en `test_traffic_history.py` y `test_api.py` (uno escribe como `serve` y lee como el panel).
**Verificación:** réplica del pod (serve y panel en contenedores separados con `/data` compartido, Caddy delante, cliente real moviendo tráfico): `traffic.sqlite` aparece en `/data`, `serve` escribe una muestra por minuto y el panel las muestra (totales, pico, media y la fila del cliente); reiniciar el contenedor del `serve` conserva el historial y toma una muestra nueva al arrancar. También con `deploy/docker/compose.yml`.
**Prevención:** todo lo que un proceso del servidor escribe para que otro lo lea va al directorio de config, nunca a una ruta fija del sistema.

### ✅ B-050 — Windows: la actualización cerraba la app y no instalaba ni reabría nada (0.19.0 → 0.20.0)
**Síntomas:** Reportado por el autor (2026-10-05): al pulsar «Actualizar» desde 0.19.0 el cliente se cierra bien, no vuelve a abrirse y sigue en 0.19.0. Dos intentos seguidos. No existe `%TEMP%\outwarp-update.log` ni `Setup Log` de OutWarp, y no queda ningún `powershell.exe` ni `outwarp-gui.exe`. `outwarp.log` solo muestra «update integrity: sha256 verified» y el cierre limpio.
**Causa raíz (probable, no reproducida en Windows real):** el ayudante de PowerShell de B-045 (`-Command` con un guion largo) no llegó a ejecutar ni su primera línea, y el cliente se cerraba sin comprobarlo. Las actualizaciones hasta 0.18→0.19 usaban el ayudante anterior y funcionaban; no se ha podido ver por qué el nuevo muere sin rastro (antivirus, política de PowerShell o un fallo del guion). El fallo de fondo, comprobable en el log, es que la app se cerraba sin saber si el ayudante vivía.
**Fix (0.20.1):** el ayudante pasa a ser un `.cmd` en `%TEMP%` (sin PowerShell por medio) que lo primero que hace es crear `outwarp-update.ready`; el cliente espera hasta 6 s esa señal. Si no llega, prueba el ayudante de PowerShell con la misma señal, y si tampoco, **no se cierra** y muestra el error de siempre («could not launch the installer»). El resultado de cada intento queda en `outwarp.log`. El `.cmd` se escribe en la página de códigos OEM (la que lee `cmd.exe`) y, si el cliente no está elevado o la ruta no cabe en esa página, se usa directamente PowerShell, que sí puede pedir UAC. Tests en `test_api.py`.
**Pendiente:** confirmarlo en Windows real; si vuelve a fallar, `outwarp.log` dice qué ayudante no confirmó y con qué código salió.
**Prevención:** una app que se cierra para ceder el paso a otro proceso no se cierra hasta que ese proceso confirma que está vivo.

### ✅ B-045 — Windows: tras «Actualizar» la app se cerraba y no volvía a abrirse
**Síntomas:** Reportado por el autor (2026-09-30): la actualización desde el botón se descarga bien, pero al aplicarla la app se cierra y no se reabre.
**Causa raíz (probable, no reproducida en Windows real):** el instalador silencioso relanza el cliente (`[Run]`, `IsAutoUpdate`), pero el cliente arranca oculto en la bandeja cuando «minimizar a la bandeja» está activo (por defecto): la ventana no reaparecía, y en Windows 11 el icono nuevo queda en la flecha de iconos ocultos. Sin registro del ayudante, un fallo de Setup tampoco se podía diagnosticar.
**Fix (2026-09-30, 0.19.0):** el relanzamiento (y el «Lanzar OutWarp Client» de una instalación normal) pasa `--show-window`, que fuerza la ventana visible. El ayudante que espera a que el cliente muera escribe `%TEMP%\outwarp-update.log`, pide a Setup su propio registro (`/LOG`, `Setup Log … .txt` en `%TEMP%`), espera a que termine y, si el cliente no está corriendo 5 s después, lo arranca él con `--show-window`. `_ensure_elevated` conserva los argumentos al relanzar con UAC. Tests en `test_api.py`, `test_app.py` y `test_installer_iss.py`.
**Pendiente:** confirmarlo en Windows real. Si vuelve a fallar, `outwarp-update.log` y el `Setup Log` dicen dónde se rompió.
**Prevención:** un arranque que espera el usuario (tras instalar o actualizar) nunca depende de la preferencia de arrancar oculto.

### ✅ B-049 — Enrolamiento: un 429 o un cuerpo demasiado grande llegaba como «conexión abortada» en Windows
**Síntomas:** en el CI de Windows, `test_enroll_server.py` fallaba de vez en cuando (`test_repeated_failures_are_rate_limited`, `test_oversized_body_is_rejected`) con `ConnectionAbortedError [WinError 10053]` en vez del 429 o el 400 esperados (visto dos veces el 2026-10-01).
**Causa raíz:** `do_POST` respondía antes de leer el cuerpo (rate limit, cuerpo fuera de rango, ruta desconocida) y cerraba la conexión con bytes sin leer; el sistema manda entonces un reset y el cliente pierde la respuesta. Es el mismo patrón que el `do_POST` del panel en B-039.
**Fix (2026-10-01):** el cuerpo se lee y se descarta antes de esas respuestas (hasta 64 KiB; por encima se cierra la conexión).
**Prevención:** un servidor HTTP propio lee siempre el cuerpo antes de responder, también en las respuestas de error.

### ✅ B-047 — Cliente: el «aura» del botón de conectar se cortaba en un cuadrado
**Síntomas:** Reportado por el autor (2026-09-30, captura de 0.18.0): el brillo alrededor del botón conectado termina en un borde recto, como si su caja fuese pequeña.
**Causa raíz:** el brillo que añadió B-043 (círculo de radio 92, trazo de 8 y desenfoque) sobrepasa la caja de 200 px del SVG del botón, y un SVG recorta lo que sale de ella.
**Fix (2026-09-30, 0.19.0):** `overflow: visible` en el SVG del botón. Además, `release.yml` mueve el commit objetivo de un borrador existente al volver a lanzarlo (antes conservaba el viejo y al publicar se etiquetaba ese commit).
**Prevención:** un efecto que se sale del dibujo (sombra, brillo) se comprueba a tamaño real, no solo el trazo.

### ✅ B-046 — Instalador de Windows: página «Seleccionar componentes» con un desplegable vacío
**Síntomas:** Reportado por el autor (2026-09-30), instalador solo cliente: una ventana con el desplegable «Instalación completa» que no despliega nada.
**Causa raíz:** las ediciones cliente y servidor definen un único tipo de instalación y componentes fijos; Inno Setup enseña igualmente la página de componentes.
**Fix (2026-09-30, 0.19.0):** `ShouldSkipPage` la salta en las ediciones que no son `full`; los componentes siguen seleccionados y `/COMPONENTS=` funciona. Test estático en `test_installer_iss.py`.
**Prevención:** una página del asistente sin nada que elegir no se muestra.

### ✅ B-044 — Cliente: las líneas del registro anteriores a abrir la ventana salían todas como INFO
**Síntomas:** Encontrado en la auditoría de la GUI (2026-09-30): un error registrado durante el arranque aparecía en la pantalla Registro como una línea informativa.
**Causa raíz:** `Api.bind_window` vuelca el buffer acumulado antes de abrir la ventana y etiquetaba cada línea `info`; solo el vigilante en vivo leía el nivel de `[ERROR]`/`[WARNING]`/`[DEBUG]`.
**Fix (2026-09-30):** `_log_level()` lo lee de la línea en los dos caminos. Test `test_lines_from_before_the_window_keep_their_level` (falla sin el fix).
**Prevención:** un mismo dato (el nivel de una línea) se deriva en un solo sitio.

### ✅ B-043 — GUI del cliente: el anillo del botón de conectar sale incompleto al conectar
**Síntomas:** Reportado por el autor (2026-09-29): conectado, el círculo alrededor del botón no se cierra.
**Causa raíz:** `Dial` (`client/outwarp/ui/app.jsx`) dibujaba en estado conectado un arco fijo del 78 % (`strokeDasharray` con `0.78`), herencia del mock de diseño. No medía nada: parecía progreso a medias o un fallo.
**Fix (2026-09-30, 0.18.0):** conectado dibuja un anillo cerrado con un brillo lento (`ow-dial-live`, sin animación con `prefers-reduced-motion`).
**Prevención:** un indicador gráfico representa algo real o está completo; nada de valores de relleno heredados de un mock.

### ✅ B-042 — Panel: datos que no eran verdad
**Síntomas:** Pasada de pulido de la fase 2 (2026-09-29).
**Hallazgos:** (1) «Ver QR» enseñaba un QR decorativo que no se podía escanear. (2) La sparkline de subida del detalle de cliente era la de bajada dibujada al revés. (3) «Top talkers · última hora» ordenaba por contadores acumulados desde que subió la interfaz. (4) «Todos los servicios sanos» salía siempre, también con el túnel parado; los dos «servicios» eran el mismo booleano. (5) Filas fijas: `TLS 1.3 · ws`, `NAT MASQUERADE`, `wstunnel + wg-quick@wg0`, `journalctl …` y «unidades systemd», también en contenedor y en Windows; la versión `v0.4.2` en una cadena. (6) «Añadir cliente» decía que el servidor genera las claves del cliente y que el `.owcfg` lleva su clave privada; desde 0.13 lleva un token de un solo uso. (7) «Regenerar .owcfg» y «Rotar claves» hacían lo mismo. (8) Los errores de las acciones de servicio y de «Aplicar cambios» no se enseñaban, y los botones desactivados no lo parecían. (9) En el cliente, «Buscar actualizaciones al iniciar» solo buscaba al abrir Ajustes.
**Fix (2026-09-29, 0.17.0):** QR y botón duplicado fuera; sparkline de subida con sus propias muestras; los clientes con más tráfico salen del historial de 24 h; estado del túnel real; `get_status()` lleva `host_kind` y `tls_mode` y las pantallas dicen dónde corre el túnel y qué se puede hacer desde ahí; textos de alta de cliente correctos; errores visibles; estados vacíos que explican; foco visible y ARIA. El cliente comprueba actualizaciones al arrancar y lo avisa en la barra lateral.
**Prevención:** un dato en pantalla sale de la API o no sale; nada decorativo que parezca funcional.

### ✅ B-040 — Panel: una versión nueva no llegaba al navegador; el secreto seguía en el log de wstunnel
**Síntomas:** Reportado por el autor (2026-09-29): con 0.16.3 en el pod, el panel seguía mostrando la cifra sin redondear que 0.16.3 corrige; es decir, el navegador ejecutaba el `bundle.js` viejo. En los logs que pegó, wstunnel escribía el secreto de la ruta de upgrade en cada túnel aceptado («… matched restriction: Allow path prefix <secreto>»).
**Causa raíz:** (1) el panel servía sus ficheros sin ninguna cabecera de caché; Cloudflare cachea los `.js` en su borde por defecto y el navegador puede reutilizarlos, así que tras actualizar seguía corriendo la interfaz antigua (probablemente también parte de lo que se vio "igual" con 0.16.1 y 0.16.2). (2) La redacción de 0.16.2 solo cubría el comando de arranque, no el mensaje del propio wstunnel.
**Fix (2026-09-29):** todo lo estático va con `Cache-Control: no-store` y `index.html` pide `bundle.js?v=<versión>` / `styles.css?v=<versión>`, así que una copia vieja en cualquier caché queda descartada al cambiar de versión. El secreto se oculta ya al escribir las líneas de wstunnel (`serve.log` y stdout del contenedor) y también en el panel. Las líneas rutinarias de wstunnel (conexiones de reserva del cliente que se reciclan cada minuto, sondas que cierran el TLS) pasan de ERROR a debug.
**Prevención:** todo lo que sirve el panel lleva la versión en la URL o `no-store`; un cambio de UI se verifica también en el despliegue real tras un proxy con caché.

### ✅ B-039 — Panel: "mantener la sesión" no mantenía nada, y login con 501 detrás de un proxy
**Síntomas:** Reportado por el autor (2026-09-29, 0.16.2, Brave): cada vez que abría el panel tenía que volver a meter el token.
**Causa raíz (dos):**
1. La página del panel **nunca comprobaba** si ya había sesión: en modo web arrancaba siempre con `authed = false` y enseñaba el login, aunque la cookie (30 días) y la sesión guardada en el servidor siguieran siendo válidas.
2. Al arreglarlo apareció otro fallo: una llamada rechazada con 401 se respondía **sin leer el cuerpo** de la petición. Detrás de un proxy que reutiliza la conexión (Caddy, Cloudflare), esos bytes quedaban delante de la siguiente petición, que llegaba como `[]POST /auth` y el panel contestaba 501: el login fallaba.
**Fix (2026-09-29):** la página empieza en "comprobando" y llama a `get_app_info`; si responde, entra directa y solo muestra el login ante un 401. `do_POST` lee siempre el cuerpo antes de responder (y cierra la conexión si no puede). Test de una conexión keep-alive con un 401 seguido del login (`test_web_server.py`). Verificado en la réplica del pod detrás de Caddy: recargar o abrir otra pestaña ya no pide el token.
**Prevención:** en HTTP/1.1 persistente, toda respuesta consume el cuerpo de su petición.

### ✅ B-037 — Panel del servidor en Docker/Kubernetes: parpadeo, registro vacío y gráfica a tirones (0.16.1 no lo arregló)
**Síntomas:** Reportado por el autor (2026-09-28) tras 0.16.1, en su pod: la información del dashboard parpadea cada poco, el Registro sale vacío y la gráfica va a tirones. B-036 se había verificado contra un panel de prueba local, que no reproduce el despliegue real.
**Reproducción:** réplica del pod con Docker: `serve` y `web` en contenedores separados que comparten `/data`, red y PID, Caddy delante como proxy y un cliente real moviendo tráfico, observada con Chromium durante minutos (campos del dashboard cada 100 ms, posición de la gráfica, líneas del registro).
**Causa raíz (cuatro):**
1. **Parpadeo:** cada 2 s el panel emitía `outwarp:status` con solo `status` y `config_present`, y la página *sustituía* con eso todo su estado: endpoint, subred, huella y días de TLS pasaban a "—" hasta que otra petición completa los devolvía.
2. **Registro vacío:** en el pod el panel es otro proceso; el `serve` solo escribía en su stdout, así que el panel no tenía ninguna línea suya que mostrar.
3. **Gráfica:** los puntos iban por índice y el trazo saltaba una posición por muestra; con el flujo de eventos atravesando proxies las muestras llegan a destiempo o agrupadas, y dos lecturas casi simultáneas de los contadores daban tasas de 0 o picos.
4. Al arreglar el registro apareció un problema de seguridad: la línea "Starting wstunnel" incluía el secreto de la ruta de upgrade (la credencial del túnel); se habría visto en el panel y en disco.
**Fix (2026-09-28):** los eventos de estado llevan el `get_status()` completo y la página fusiona en vez de sustituir; `serve` escribe también `<config>/logs/serve.log` y el panel lo sigue (`logs.FileTail`, con rotación), mostrando cada línea con su hora y su nivel (también los de wstunnel) y sin códigos de color; el secreto se oculta en el comando registrado y en cualquier línea que llegue al panel; la gráfica coloca cada punto por su `sampled_at` y se desplaza con el reloj (un `transform` por fotograma, el trazo solo se recalcula al llegar una muestra), va 4 s por detrás y descarta lecturas a menos de 1 s de la anterior; si no llegan eventos en 5 s la página consulta cada 2 s (un proxy que corta el flujo ya no congela nada). Verificado en la réplica: 0 parpadeos en 1400 capturas, desplazamiento constante sin saltos atrás, registro con las líneas del `serve`, también con un proxy que rompe `/events`.
**Nota (0.16.3):** la gráfica por tiempo con desplazamiento continuo de 0.16.2 se veía lenta (iba 4 s por detrás y cada muestra tardaba 2 s); se sustituyó por la de la GUI del cliente tal cual: una muestra por segundo, redibujada al llegar, escala mínima de 64 KB/s. Las tasas pequeñas salían sin redondear (`303.178… B/s`).
**Prevención:** un arreglo de UI del panel se verifica contra el despliegue real (dos procesos + proxy), no contra un panel local con datos simulados. Un evento parcial nunca reemplaza estado.

### ✅ B-038 — Cliente: cerrar la ventana seguía saliendo de OutWarp (0.16.1)
**Síntomas:** Reportado por el autor (2026-09-28): la opción "seguir en segundo plano al cerrar" de 0.16.1 no funcionaba.
**Causa raíz:** solo se trataba la X de nuestra barra de título; cerrar con Alt+F4 o "Cerrar ventana" en la barra de tareas seguía saliendo. Y cuando sí se ocultaba, en Windows 11 el icono nuevo queda escondido en la flecha de la bandeja: la ventana desaparecía sin rastro y parecía que la app se había cerrado.
**Fix (2026-09-28):** el evento `closing` de la ventana se cancela y la oculta en la bandeja para cualquier cierre cuando la opción está activa y hay icono; solo "Parar y salir" y las actualizaciones terminan el proceso, y un apagado o cierre de sesión de Windows nunca se bloquea (`SM_SHUTTINGDOWN`, que además deja a `_on_quit` bajar el túnel, B-034). La primera vez que se oculta, una notificación dice que OutWarp sigue en la bandeja. Tests en `test_app.py`. De paso, el visor de logs de la GUI del cliente tenía el mismo fallo de B-036 (se paraba al llenarse el buffer) y se corrige igual.
**Prevención:** un comportamiento de ventana se engancha al evento de la ventana, no a un botón concreto.

### ✅ B-036 — Panel del servidor: parpadeo, logs que no aparecen y gráfica a tirones
**Síntomas:** Reportado por el autor (2026-09-28, sobre 0.16.0): la gráfica ya no tiene picos pero va a tirones, el registro no se ve en el dashboard y a veces toda la información parpadea.
**Causa raíz (tres, medidas en un Chromium real contra el panel de verdad):**
1. **Bucle de peticiones.** `bootstrap()` dependía de `seedLogs`, una función nueva en cada render, así que cada render lo relanzaba y él volvía a renderizar: unas 17 rondas por segundo de cinco llamadas a la API (206 en 12 s), con todo el panel repintándose, la lista de logs reiniciada con la hora de "ahora" y muestras falsas en la gráfica.
2. **El flujo en directo (SSE) moría al iniciar sesión.** El panel abre `/events` al cargar, antes de autenticarse; el 401 hace que el navegador cierre el `EventSource` para siempre (`readyState 2`), y no se reabría tras el login. Sin eventos no llegaban estado, clientes ni logs hasta recargar la página; el bucle del punto 1 lo tapaba a base de consultar todo sin parar.
3. **El vigilante de logs se paraba a las 2000 líneas.** Comparaba `len(snapshot())`, que no crece cuando el buffer está lleno: un servidor con tiempo encendido dejaba de mostrar líneas nuevas.
**Fix (2026-09-28):** `seedLogs` estable; `transport.js` reabre el flujo tras el login y con retroceso exponencial cuando el navegador se rinde, y avisa (`outwarp:resync`) para que la página vuelva a pedir lo que se perdió; `MemoryLogHandler` cuenta las líneas emitidas (`total`/`since`) y el vigilante las usa. La gráfica se desplaza de forma continua (cada muestra entra por la derecha y todo el trazo se desliza con una transición CSS durante el intervalo de muestreo) en vez de saltar un paso cada 2 s; va un intervalo por detrás de los datos y respeta `prefers-reduced-motion`. Los logs llevan su hora real. Tests: `ui-tests/server-transport.test.js` y `test_logs.py`.
**Prevención:** un efecto que llama a algo con estado no puede depender de una función que cambia en cada render (`useCallback`); y una conexión que el navegador no reintenta (SSE con error HTTP) la reabre nuestro código.

### ✅ B-035 — El servidor no arranca si el secreto de la ruta de upgrade empieza por `-`
**Síntomas:** Visto en el e2e de CI (2026-09-28): el servidor sale en `ERROR` nada más arrancar con `[wstunnel] error: unexpected argument '-v' found`, y ningún cliente puede enrolarse ni conectar. Afecta a cualquier instalación (wizard, GUI, contenedor) cuyo secreto aleatorio salga empezando por `-`, alrededor de 1 de cada 64.
**Causa raíz:** `secrets.token_urlsafe` puede devolver un `-` al principio, y el secreto se pasaba a wstunnel como un argumento aparte (`--restrict-http-upgrade-path-prefix -vQf6…`). clap lo lee como una opción. En el cliente pasaba lo mismo con `--http-upgrade-path-prefix`.
**Fix (2026-09-28):** servidor y cliente pasan el secreto en un solo argumento con `=` (`--restrict-http-upgrade-path-prefix=<secreto>`, `--http-upgrade-path-prefix=<secreto>`), comprobado con wstunnel 10.5.2; así también arrancan las instalaciones que ya tienen un secreto así, sin regenerar ningún `.owcfg`. Además `crypto.generate_upgrade_path()` ya no genera secretos que empiecen por `-`. `redact_command` oculta también la forma con `=`. Tests en `test_server_manager.py`, `test_fallback.py` y `test_crypto.py`.
**Prevención:** un valor aleatorio o del usuario que va a un argv siempre como `--opción=valor`, nunca como argumento suelto.

### ✅ B-034 — Windows: tras apagar con OutWarp conectado, WireGuard vuelve al arrancar y el equipo se queda sin red
**Síntomas:** Reportado por el autor (2026-09-28). Si se apaga el equipo sin desconectar ni cerrar OutWarp, en el siguiente arranque el túnel de WireGuard está levantado, sin OutWarp y sin wstunnel debajo: no hay conexión hasta finalizar WireGuard en el Administrador de tareas. Pasa aunque OutWarp no arranque con Windows.
**Causa raíz:** B-023 dejó el servicio del túnel en arranque manual, pero eso no basta. (1) Con el **inicio rápido** de Windows, "Apagar" hiberna la sesión 0 y el servicio vuelve *corriendo*, sea cual sea su tipo de arranque. (2) Las instalaciones de 0.14 o anteriores tienen el servicio en `Automatic` hasta la siguiente conexión. (3) Nadie quitaba un servicio huérfano salvo `install_wg_tunnel`, es decir, al conectar: abrir OutWarp sin conectar, o no abrirlo, dejaba el túnel colgado.
**Fix (2026-09-28):** `WindowsPlatform.remove_stale_tunnels()` desinstala los túneles del cliente que siguen instalados (el `OutWarp` por defecto más los marcados con `<túnel>.outwarp-client`, que se escribe al instalar y se borra al desinstalar; el túnel del servidor y los del usuario no se tocan). Lo llaman: (a) la GUI al arrancar, justo tras quedarse el candado de dueño del túnel y antes de conectar; (b) el subcomando interno `outwarp recover-tunnel`, que el instalador registra como dos tareas programadas de SYSTEM (`OutWarp\RecoverTunnelBoot` al arrancar y `OutWarp\RecoverTunnelLogon` al iniciar sesión) y que no hace nada si corre `outwarp-gui.exe` o `wstunnel.exe`. El desinstalador borra las tareas y los marcadores. Tests: `client/tests/test_stale_tunnel.py` y `test_installer_iss.py`.
**Prevención:** Un estado que el SO conserva entre arranques (servicio, regla de firewall) necesita un limpiador que corra al arrancar sin depender de que el usuario abra la app, y no puede fiarse del tipo de arranque del servicio: el inicio rápido restaura lo que estaba corriendo.

### ✅ B-033 — GUI del cliente: textos fijos en español
**Síntomas:** Hallazgo de la auditoría de 0.14.0. Parte de la GUI del cliente muestra textos en español aunque el idioma sea inglés.
**Causa:** los mensajes que la API de Python manda a la ventana (perfil caducado, no se pudo guardar, verificación de la actualización) y el tooltip/menú de la bandeja estaban en español fijo; el selector de idioma solo cambiaba las tablas de la web UI.
**Fix (2026-09-28):** infraestructura de i18n (fase 1 del plan de 1.0): `outwarp/i18n.py` + `outwarp/locales/{en,es}.py` para bandeja, notificaciones, mensajes de la API y TUI; la ventana le dice a Python el idioma que resolvió (`Api.set_ui_language`). Tests de paridad de claves en `client/tests/test_i18n.py` y `ui-tests/i18n.test.js`.
**Prevención:** ningún texto visible fuera de una tabla de idioma; el test "every key the code uses exists" y la paridad de claves lo vigilan.

## Abiertos

### 🟡 B-048 — Windows: la X sigue cerrando el cliente en vez de dejarlo en la bandeja (pendiente de diagnóstico)
**Síntomas:** El autor dice (después de B-038, con 0.18.x) que cerrar la ventana con la X sigue saliendo de OutWarp en su Windows.
**Hipótesis:** `Api.hide_on_close()` solo oculta si se cumplen dos condiciones: el ajuste `close_to_tray` activo y un icono de bandeja vivo (`tray_available()`). Si falta el icono, cierra de verdad a propósito, para no esconder una app a la que no se puede volver. Lo probable es que en su máquina falle una de las dos (por ejemplo, que pystray no llegue a registrar el icono), no que se ignore el evento `closing`.
**Diagnóstico pendiente (👤):** cada cierre deja en `%LOCALAPPDATA%\OutWarp\OutWarp\Logs\outwarp.log` la línea `window close: close_to_tray=<bool> tray_icon=<bool> -> hide|quit`. Hay que pedirle al autor esas líneas antes de tocar código. Si no aparece ninguna, el evento `closing` no está llegando (pywebview/EdgeChromium), y eso es otra causa.

### 🟡 B-024 — Windows: dos iconos en la bandeja tras una cuarentena de `wstunnel.exe` (mitigado, sin reproducir)
**Síntomas:** Reportado por el autor (2026-09-26): Microsoft Defender / Smart App Control quitó `wstunnel.exe` de repente; al volver a abrir OutWarp aparecieron dos iconos de OutWarp en la bandeja.
**Hipótesis (sin reproducir, varias causas posibles):**
1. **Mutex de instancia única poco fiable.** `TunnelOwnerLock._acquire_windows` leía el error con `ctypes.windll.kernel32.GetLastError()` en una llamada aparte; el intérprete puede ejecutar llamadas Win32 propias entre medias y resetearlo, y entonces la segunda instancia cree que ha creado el mutex → dos GUIs, dos trays, dos `TunnelManager` sobre la misma interfaz.
2. **La segunda instancia salía en silencio.** Con la primera oculta en la bandeja, abrir el acceso directo no mostraba nada, invitando a abrirlo otra vez.
3. **Icono fantasma.** Si un proceso muere sin quitar su icono, Windows lo deja pintado hasta pasar el ratón por encima; no se puede limpiar desde otro proceso.
4. **Relacionado:** `TunnelManager(config)` resolvía `wstunnel.exe` al construirse, así que con el binario en cuarentena la GUI moría al arrancar ("Fatal error in client main()") en vez de enseñar el banner de integridad.
**Fix (2026-09-26):** (1) `ctypes.WinDLL("kernel32", use_last_error=True)` + `ctypes.get_last_error()` y firmas `argtypes`/`restype` (`client/outwarp/ownership.py`). (2) Evento con nombre `Global\OutWarpClientShow`: la segunda instancia lo señala y sale; la primera muestra su ventana (`request_show_existing` / `listen_for_show_requests`). (4) `Tunnel` resuelve `wstunnel` de forma perezosa y lo vuelve a comprobar en cada `connect()`, antes de subir WireGuard; si falta o Windows impide ejecutarlo (`winerror` 2/3/225/1260/4551), lanza `TransportUnavailableError` con un mensaje que apunta a Defender / Smart App Control, y `TunnelManager` pasa a `FAILED` sin recorrer el backoff. (3) no tiene arreglo desde la app.
**Pendiente:** confirmar en Windows real. Si vuelve a pasar, mirar en `%APPDATA%\OutWarp\outwarp.log` si hay dos líneas `starting` seguidas sin `shut down` entre ellas (dos instancias vivas → causa 1) o una sola (icono fantasma → causa 3). Defender en sí no se puede evitar sin firmar el binario (Authenticode, fuera del criterio de 1.0) — Smart App Control bloquea ejecutables sin firma ni reputación.

---

## Cómo añadir un bug nuevo

1. Asignar `B-XXX` consecutivo.
2. Rellenar: síntomas, causa raíz (o hipótesis si abierto), fix con commit, prevención.
3. Mover a la sección correcta cuando cambie de estado.
