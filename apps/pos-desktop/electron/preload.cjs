// Pont IPC minimal et validé : l'interface ne reçoit que l'URL du service local et une fonction d'impression.
const { contextBridge, ipcRenderer } = require("electron");

const arg = process.argv.find((a) => a.startsWith("--thunder-service-url="));
const serviceUrl = arg ? arg.split("=")[1] : "http://127.0.0.1:7474";

contextBridge.exposeInMainWorld("thunder", {
  serviceUrl,
  platform: process.platform,
  printText: (text) => ipcRenderer.invoke("thunder:print-text", String(text).slice(0, 20000))
});
