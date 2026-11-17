import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PrinterSettings } from "@thunder/engine";

/**
 * Envoi des octets ESC/POS vers le matériel.
 *  - windows : file d'attente Windows en mode RAW (API winspool, sans module natif),
 *              fonctionne avec le pilote XPrinter/Generic installé sur un port USB ;
 *  - tcp     : imprimante réseau, port 9100 (JetDirect) ;
 *  - file    : écrit les octets dans un fichier (diagnostic, tests).
 * Les arguments sont passés sans shell : aucun nom d'imprimante ne peut injecter de commande.
 */

export class PrinterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrinterError";
  }
}

const RAW_PRINT_PS1 = String.raw`
param([Parameter(Mandatory=$true)][string]$PrinterName, [Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ThunderRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr h, byte[] buf, int count, out int written);
  public static string Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "OpenPrinter:" + Marshal.GetLastWin32Error();
    try {
      var di = new DOCINFO { pDocName = "Thunder ticket", pDataType = "RAW" };
      if (StartDocPrinter(h, 1, di) == 0) return "StartDocPrinter:" + Marshal.GetLastWin32Error();
      try {
        StartPagePrinter(h);
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        EndPagePrinter(h);
        if (!ok || written != data.Length) return "WritePrinter:" + Marshal.GetLastWin32Error();
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
    return "OK";
  }
}
"@
$bytes = [System.IO.File]::ReadAllBytes($Path)
$result = [ThunderRawPrinter]::Send($PrinterName, $bytes)
Write-Output $result
if ($result -ne 'OK') { exit 2 }
`;

let scriptPath: string | null = null;
function ensureScript(): string {
  if (scriptPath) return scriptPath;
  const dir = join(tmpdir(), "thunder-printing");
  mkdirSync(dir, { recursive: true });
  scriptPath = join(dir, "raw-print.ps1");
  writeFileSync(scriptPath, RAW_PRINT_PS1, "utf8");
  return scriptPath;
}

function runPowerShell(args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : err ? 1 : 0;
        resolve({ stdout: String(stdout), stderr: String(stderr), code });
      }
    );
  });
}

const WIN32_HINTS: Record<string, string> = {
  "1801": "imprimante introuvable (nom incorrect ou pilote désinstallé)",
  "5": "accès refusé à l'imprimante",
  "1722": "service d'impression Windows indisponible"
};

export async function sendToWindowsPrinter(printerName: string, bytes: Uint8Array, timeoutMs = 20_000): Promise<void> {
  if (process.platform !== "win32") throw new PrinterError("impression Windows disponible uniquement sous Windows");
  const file = join(tmpdir(), "thunder-printing", `job-${randomUUID()}.bin`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  try {
    const r = await runPowerShell(["-File", ensureScript(), "-PrinterName", printerName, "-Path", file], timeoutMs);
    const out = r.stdout.trim().split(/\r?\n/).pop() ?? "";
    if (r.code !== 0 || out !== "OK") {
      const code = /:(\d+)$/.exec(out)?.[1];
      const hint = code ? WIN32_HINTS[code] ?? `erreur Windows ${code}` : r.stderr.trim().split(/\r?\n/)[0] || "échec de l'envoi";
      throw new PrinterError(`Imprimante « ${printerName} » : ${hint}`);
    }
  } finally {
    try {
      unlinkSync(file);
    } catch {
      /* fichier temporaire déjà supprimé */
    }
  }
}

export function sendTcp(host: string, port: number, bytes: Uint8Array, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const fail = (msg: string) => {
      socket.destroy();
      reject(new PrinterError(msg));
    };
    socket.setTimeout(timeoutMs, () => fail(`imprimante réseau ${host}:${port} ne répond pas`));
    socket.once("error", (e: NodeJS.ErrnoException) => fail(`imprimante réseau ${host}:${port} injoignable (${e.code ?? e.message})`));
    socket.once("connect", () => {
      socket.end(Buffer.from(bytes), () => resolve());
    });
  });
}

export function sendFile(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

export async function sendBytes(settings: PrinterSettings, bytes: Uint8Array): Promise<void> {
  switch (settings.transport) {
    case "windows":
      return sendToWindowsPrinter(settings.printerName, bytes);
    case "tcp":
      return sendTcp(settings.host, settings.port, bytes);
    case "file":
      return sendFile(settings.filePath, bytes);
    case "none":
      throw new PrinterError("aucune imprimante configurée sur ce poste");
  }
}

export interface WindowsPrinter {
  name: string;
  driver: string;
  port: string;
  status: string;
  /** Imprimante virtuelle (PDF, XPS, OneNote, Fax) : à ne pas choisir pour un ticket. */
  virtual: boolean;
}

export async function listWindowsPrinters(): Promise<WindowsPrinter[]> {
  if (process.platform !== "win32") return [];
  const r = await runPowerShell(
    ["-Command", "Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus | ConvertTo-Json -Compress"],
    15_000
  );
  if (r.code !== 0 || !r.stdout.trim()) return [];
  const parsed = JSON.parse(r.stdout) as unknown;
  const rows = (Array.isArray(parsed) ? parsed : [parsed]) as { Name: string; DriverName: string; PortName: string; PrinterStatus: unknown }[];
  return rows.map((p) => ({
    name: p.Name,
    driver: p.DriverName,
    port: p.PortName,
    status: String(p.PrinterStatus),
    virtual: /PDF|XPS|OneNote|Fax/i.test(`${p.Name} ${p.DriverName}`) || /^(nul:|PORTPROMPT:|SHRFAX:)$/i.test(p.PortName)
  }));
}
