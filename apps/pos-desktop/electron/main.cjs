// Coquille Electron de la caisse Thunder.
//
// Production (application installée) :
//  - l'interface est servie par le protocole interne app://thunder (aucun serveur web, aucun contenu distant) ;
//  - le service métier local tourne dans un processus séparé (utilityProcess) avec la base SQLite ;
//  - une seule instance, port local libre choisi au démarrage, relance automatique du service,
//    journaux dans %LOCALAPPDATA%\Thunder\logs.
// Développement : THUNDER_DEV_URL (Vite) et service lancé via tsx depuis le dépôt.
//
// Sécurité (cahier des charges §7) : isolation du contexte, sandbox, Node désactivé dans l'interface,
// pont IPC minimal, navigation et ouverture de fenêtres bloquées.
const { app, BrowserWindow, ipcMain, net, protocol, utilityProcess, dialog, screen } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const netNode = require("node:net");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const DEV_URL = process.env.THUNDER_DEV_URL; // ex. http://localhost:5173
const LOCAL = process.env.LOCALAPPDATA || app.getPath("userData");
const DATA_DIR = process.env.THUNDER_DATA_DIR || path.join(LOCAL, "Thunder", "data");
const LOG_DIR = path.join(LOCAL, "Thunder", "logs");
const RENDERER_DIR = path.join(__dirname, "..", "dist");

let mainWindow = null;
let service = null;
let servicePort = Number(process.env.THUNDER_PORT || 0);
let serviceRestarts = 0;
let quitting = false;
let logStream = null;

// --- Une seule instance -----------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

function log(line) {
  try {
    if (!logStream) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      const file = path.join(LOG_DIR, "thunder.log");
      // rotation simple : au-delà de 5 Mo, l'ancien journal est renommé
      if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, path.join(LOG_DIR, "thunder.old.log"));
      logStream = fs.createWriteStream(file, { flags: "a" });
    }
    logStream.write(`${new Date().toISOString()} ${String(line).trimEnd()}\n`);
  } catch {
    /* journal indisponible : sans effet sur la caisse */
  }
}

function freePort(start) {
  return new Promise((resolve) => {
    const tryPort = (p) => {
      const srv = netNode.createServer();
      srv.once("error", () => (p < start + 20 ? tryPort(p + 1) : resolve(0)));
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p, "127.0.0.1");
    };
    tryPort(start);
  });
}

async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await net.fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) {
        const body = await r.json();
        if (body.service === "thunder-local-service") return true;
      }
    } catch {
      /* pas encore prêt */
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  return false;
}

function startService() {
  const env = { ...process.env, THUNDER_DATA_DIR: DATA_DIR, THUNDER_PORT: String(servicePort), THUNDER_HOST: "127.0.0.1" };
  if (!app.isPackaged) {
    if (process.env.THUNDER_NO_SPAWN_SERVICE) return;
    const root = path.resolve(__dirname, "..", "..", "..");
    const tsx = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
    service = spawn(tsx, [path.join(root, "apps", "local-service", "src", "main.ts")], { cwd: root, stdio: "pipe", shell: process.platform === "win32", env });
    service.stdout?.on("data", (d) => log(d));
    service.stderr?.on("data", (d) => log(d));
    service.on("exit", onServiceExit);
    return;
  }
  // Service empaqueté (hors archive asar) exécuté par le Node intégré d'Electron.
  const entry = path.join(process.resourcesPath, "app.asar.unpacked", "service", "main.cjs");
  service = utilityProcess.fork(entry, [], { env, stdio: "pipe", serviceName: "Thunder service local" });
  service.stdout?.on("data", (d) => log(d));
  service.stderr?.on("data", (d) => log(d));
  service.on("exit", onServiceExit);
}

function onServiceExit(code) {
  log(`[thunder] service local arrêté (code ${code})`);
  service = null;
  if (quitting) return;
  serviceRestarts += 1;
  if (serviceRestarts > 3) {
    showFatal("Le service local de Thunder s'est arrêté plusieurs fois.", `Consultez le journal : ${path.join(LOG_DIR, "thunder.log")}`);
    return;
  }
  // Relance automatique : les ventes déjà validées sont sur disque ; l'interface se reconnecte.
  setTimeout(startService, 1000 * serviceRestarts);
}

function stopService() {
  if (!service) return;
  try {
    service.kill();
  } catch {
    /* déjà arrêté */
  }
  service = null;
}

function splashHtml(title, detail) {
  // Même fond et même symbole que l'animation d'ouverture de l'interface : le passage de l'un à l'autre est invisible.
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  return (
    "data:text/html;charset=utf-8," +
    encodeURIComponent(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Thunder</title></head>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0B0E12;font-family:Segoe UI,sans-serif;color:#fff">
<div style="text-align:center;max-width:520px;padding:24px">
<svg width="120" height="120" viewBox="0 0 64 64" aria-hidden="true"><path d="M14 4 H50 A6 6 0 0 1 56 10 V60 L50 56 L44 60 L38 56 L32 60 L26 56 L20 60 L14 56 L8 60 V10 A6 6 0 0 1 14 4 Z" fill="#FFC400"/><path d="M35 11 L19 34 H30 L27 51 L44 27 H33 Z" fill="#0E1116"/></svg>
<h1 style="font-size:20px;font-weight:600;margin:28px 0 8px">${esc(title)}</h1><p style="color:#A9AEB6;margin:0">${esc(detail)}</p></div></body></html>`)
  );
}

function showFatal(title, detail) {
  if (mainWindow) mainWindow.loadURL(splashHtml(title, detail));
  else dialog.showErrorBox(title, detail);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: "Thunder — Caisse",
    icon: path.join(__dirname, "..", "build-resources", "icon.png"),
    autoHideMenuBar: true,
    show: false,
    backgroundColor: "#0B0E12",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--thunder-service-url=http://127.0.0.1:${servicePort}`]
    }
  });
  mainWindow.setMenu(null);
  // Balance série (Web Serial) : seule la permission « serial » est accordée, et seulement pour un port série ;
  // on prend le premier port proposé (une caisse n'a en général qu'un adaptateur série).
  const ses = mainWindow.webContents.session;
  ses.on("select-serial-port", (event, portList, _wc, callback) => {
    event.preventDefault();
    callback(portList[0] ? portList[0].portId : "");
  });
  ses.setPermissionCheckHandler((_wc, permission) => permission === "serial");
  ses.setDevicePermissionHandler((details) => details.deviceType === "serial");
  // Écran tactile : pas de zoom par pincement ni par double toucher.
  mainWindow.webContents.on("did-finish-load", () => void mainWindow?.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined));
  mainWindow.once("ready-to-show", () => {
    mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => (url === "about:blank" ? { action: "allow" } : { action: "deny" }));
  mainWindow.webContents.on("will-navigate", (e, url) => {
    const ok = url.startsWith("app://thunder/") || (DEV_URL && url.startsWith(DEV_URL)) || url.startsWith("data:");
    if (!ok) e.preventDefault();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    if (customerWindow && !customerWindow.isDestroyed()) customerWindow.close();
  });
  mainWindow.loadURL(splashHtml("Démarrage de Thunder…", "Ouverture de la base locale et du service de caisse."));
}

ipcMain.handle("thunder:print-text", async (_event, text) => {
  // Impression via la boîte de dialogue système (sans imprimante ESC/POS configurée).
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const html = `<pre style="font:13px/1.3 Consolas,monospace;margin:0">${String(text).replace(/</g, "&lt;")}</pre>`;
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  return new Promise((resolve) => {
    win.webContents.print({ silent: false, printBackground: false }, (ok, reason) => {
      win.close();
      resolve(ok ? { ok: true } : { ok: false, error: reason || "impression annulée" });
    });
  });
});

// Écran client : fenêtre plein écran sans cadre sur un second moniteur, même interface (#customer), lecture seule.
let customerWindow = null;
ipcMain.handle("thunder:customer-display", async (_event, req) => {
  const action = req && req.action;
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  if (action === "list") {
    return displays.map((d, i) => ({ id: d.id, label: `Écran ${i + 1}${d.id === primaryId ? " (principal)" : ""}`, primary: d.id === primaryId, width: d.size.width, height: d.size.height }));
  }
  if (action === "close") {
    if (customerWindow && !customerWindow.isDestroyed()) customerWindow.close();
    customerWindow = null;
    return;
  }
  if (action !== "open") return { ok: false, error: "action inconnue" };
  const wanted = displays.find((d) => d.id === req.displayId) || displays.find((d) => d.id !== primaryId);
  if (!wanted) return { ok: false, error: "Aucun second écran branché." };
  if (customerWindow && !customerWindow.isDestroyed()) customerWindow.close();
  const b = wanted.bounds;
  customerWindow = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    frame: false, fullscreen: true, focusable: false, skipTaskbar: true, show: false,
    backgroundColor: "#0B0E12", title: "Écran client",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false, additionalArguments: [`--thunder-service-url=http://127.0.0.1:${servicePort}`]
    }
  });
  customerWindow.setMenu(null);
  customerWindow.webContents.on("will-navigate", (e) => e.preventDefault());
  customerWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  customerWindow.once("ready-to-show", () => customerWindow && customerWindow.showInactive());
  customerWindow.on("closed", () => (customerWindow = null));
  await customerWindow.loadURL(`${DEV_URL || "app://thunder/index.html"}#customer`);
  return { ok: true };
});

// Redémarrage complet (après restauration d'une sauvegarde) : arrêt propre du service puis relance.
ipcMain.handle("thunder:restart", async () => {
  quitting = true;
  stopService();
  app.relaunch();
  app.exit(0);
});

app.whenReady().then(async () => {
  // Fichiers de l'interface servis depuis le dossier de l'application uniquement (pas de remontée de chemin).
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR)) return new Response("interdit", { status: 403 });
    return net.fetch(pathToFileURL(fs.existsSync(file) ? file : path.join(RENDERER_DIR, "index.html")).toString());
  });

  if (!servicePort) servicePort = (await freePort(7474)) || 7474;
  log(`[thunder] démarrage ${app.getVersion()} — données : ${DATA_DIR} — port ${servicePort}`);
  createWindow();
  startService();
  const ready = await waitForHealth(servicePort, 30_000);
  if (!mainWindow) return;
  if (!ready) {
    showFatal("Le service local ne répond pas.", `Consultez le journal : ${path.join(LOG_DIR, "thunder.log")}`);
    return;
  }
  serviceRestarts = 0;
  mainWindow.loadURL(DEV_URL || "app://thunder/index.html");
});

app.on("window-all-closed", () => {
  quitting = true;
  stopService();
  app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  stopService();
});
