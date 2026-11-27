// Pont IPC minimal et validé : l'interface reçoit l'URL du service local, une fonction d'impression
// et une fonction de redémarrage (après restauration). Aucun accès Node ni fichier.
const { contextBridge, ipcRenderer } = require("electron");

const arg = process.argv.find((a) => a.startsWith("--thunder-service-url="));
const serviceUrl = arg ? arg.slice("--thunder-service-url=".length) : "http://127.0.0.1:7474";

contextBridge.exposeInMainWorld("thunder", {
  serviceUrl,
  platform: process.platform,
  printText: (text) => ipcRenderer.invoke("thunder:print-text", String(text).slice(0, 20000)),
  restartApp: () => ipcRenderer.invoke("thunder:restart"),
  // Écran client sur un second moniteur : ouvrir, fermer, lister les moniteurs. Rien d'autre.
  customerDisplay: {
    open: (displayId) => ipcRenderer.invoke("thunder:customer-display", { action: "open", displayId: typeof displayId === "number" ? displayId : null }),
    close: () => ipcRenderer.invoke("thunder:customer-display", { action: "close" }),
    list: () => ipcRenderer.invoke("thunder:customer-display", { action: "list" })
  }
});
