// Coquille Electron de la caisse Thunder.
// Sécurité (cahier des charges §7) : isolation du contexte, sandbox, Node désactivé dans le renderer,
// pont IPC minimal, aucune navigation vers un contenu distant.
const { app, BrowserWindow, ipcMain, session } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

const SERVICE_URL = process.env.THUNDER_SERVICE_URL || "http://127.0.0.1:7474";
const DEV_URL = process.env.THUNDER_DEV_URL; // ex. http://localhost:5173 (vite)
let serviceProcess = null;

function startLocalService() {
  if (process.env.THUNDER_NO_SPAWN_SERVICE) return;
  // Développement : le service tourne via tsx depuis le dépôt. Pour la distribution, le service est
  // empaqueté avec Node (lot « installation reproductible ») ; aucune base centrale requise.
  const root = path.resolve(__dirname, "..", "..", "..");
  const tsx = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
  const entry = path.join(root, "apps", "local-service", "src", "main.ts");
  try {
    serviceProcess = spawn(tsx, [entry], { cwd: root, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env } });
    serviceProcess.on("exit", (code) => {
      console.error(`[thunder] service local arrêté (code ${code})`);
      serviceProcess = null;
    });
  } catch (err) {
    console.error("[thunder] impossible de démarrer le service local :", err);
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1366,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: "Thunder — Caisse",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      additionalArguments: [`--thunder-service-url=${SERVICE_URL}`]
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => (url === "about:blank" ? { action: "allow" } : { action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("http://localhost") && !url.startsWith("http://127.0.0.1") && !url.startsWith("file://")) e.preventDefault();
  });
  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

ipcMain.handle("thunder:print-text", async (_event, text) => {
  // Impression via la boîte de dialogue système (adaptateur ESC/POS raster : lot suivant).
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

app.whenReady().then(() => {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders } });
  });
  startLocalService();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (serviceProcess) serviceProcess.kill();
  if (process.platform !== "darwin") app.quit();
});
