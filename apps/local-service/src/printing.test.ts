import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Engine } from "@thunder/engine";
import { bitmapToBase64 } from "@thunder/printing";
import { buildServer } from "./server.js";
import { sendToWindowsPrinter, PrinterError } from "./printers.js";

let app: FastifyInstance;
let engine: Engine;
let auth: { authorization: string };
let cashierAuth: { authorization: string };
let dir: string;
let productId: string;
let tcp: Server;
let tcpPort = 0;
const received: Buffer[] = [];

const contains = (hay: Buffer, needle: number[]) => hay.indexOf(Buffer.from(needle)) >= 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "thunder-print-"));
  engine = new Engine({ databasePath: ":memory:" });
  ({ app } = buildServer({ engine, config: { host: "127.0.0.1", port: 0, dataDir: dir, databasePath: ":memory:", backupDir: dir, sessionTtlMinutes: 60 } }));
  await app.ready();
  await app.inject({ method: "POST", url: "/setup", payload: { tenantName: "Épicerie Test", branchName: "B", owner: { displayName: "Amine", username: "amine", pin: "1234" } } });
  auth = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "1234" } })).json().token}` };
  await app.inject({ method: "POST", url: "/users", headers: auth, payload: { displayName: "Sara", username: "sara", pin: "2222", roleCodes: ["cashier"] } });
  cashierAuth = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/auth/login", payload: { username: "sara", pin: "2222" } })).json().token}` };
  productId = (await app.inject({ method: "POST", url: "/catalog/products", headers: auth, payload: { name: "Café crème", priceMinor: 1500 } })).json().id;
  await app.inject({ method: "POST", url: "/cash/open", headers: auth, payload: { openingMinor: 0 } });

  tcp = createServer((sock) => {
    const chunks: Buffer[] = [];
    sock.on("data", (c) => chunks.push(c));
    sock.on("end", () => received.push(Buffer.concat(chunks)));
  });
  await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", () => r()));
  tcpPort = (tcp.address() as { port: number }).port;
});

afterAll(async () => {
  await app.close();
  engine.close();
  tcp.close();
  rmSync(dir, { recursive: true, force: true });
});

async function sell(key: string, method = "cash") {
  const r = await app.inject({ method: "POST", url: "/sales", headers: auth, payload: { idempotencyKey: key, lines: [{ productId, qtyMilli: 1000 }], payments: [{ method, amountMinor: 1500 }] } });
  const sale = r.json().sale;
  const job = (await app.inject({ method: "GET", url: `/sales/${sale.id}/print-job`, headers: auth })).json();
  return { sale, job };
}

describe("impression ESC/POS via le service local", () => {
  it("sans imprimante configurée : erreur explicite, vente intacte", async () => {
    const { sale, job } = await sell("print-none-0001");
    const r = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("PRINTER_NOT_CONFIGURED");
    expect((await app.inject({ method: "GET", url: `/sales/${sale.id}`, headers: auth })).json().status).toBe("completed");
  });

  it("réglages réservés au gérant", async () => {
    const r = await app.inject({ method: "POST", url: "/settings/printer", headers: cashierAuth, payload: { transport: "file", filePath: join(dir, "x.bin") } });
    expect(r.statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/printers", headers: cashierAuth })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/settings/printer", headers: cashierAuth })).json().transport).toBe("none");
  });

  it("fichier : ticket texte avec accents PC858, coupe et tiroir (vente espèces)", async () => {
    const out = join(dir, "ticket.bin");
    expect((await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "file", filePath: out } })).statusCode).toBe(200);
    const { sale, job } = await sell("print-file-0001");
    const r = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: cashierAuth, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json().drawerOpened).toBe(true);
    const bytes = readFileSync(out);
    expect(contains(bytes, [0x43, 0x61, 0x66, 0x82])).toBe(true); // « Caf » + é en PC858
    expect(contains(bytes, [0x1d, 0x56, 0x42])).toBe(true);
    expect(contains(bytes, [0x1b, 0x70, 0x00])).toBe(true);
    expect((await app.inject({ method: "GET", url: `/sales/${sale.id}`, headers: auth })).json().printStatus).toBe("printed");
  });

  it("duplicata : pas d'ouverture du tiroir", async () => {
    const { sale } = await sell("print-dup-0001");
    const { printJobId } = (await app.inject({ method: "POST", url: `/sales/${sale.id}/reprint`, headers: auth })).json();
    const r = await app.inject({ method: "POST", url: `/print/jobs/${printJobId}/send`, headers: auth, payload: {} });
    expect(r.json().drawerOpened).toBe(false);
    const layout = (await app.inject({ method: "GET", url: `/print/jobs/${printJobId}/layout`, headers: auth })).json();
    expect(layout.isDuplicate).toBe(true);
    expect(layout.lines.some((l: { text?: string }) => l.text?.includes("DUPLICATA"))).toBe(true);
  });

  it("réseau TCP 9100 : octets reçus par l'imprimante", async () => {
    await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "tcp", host: "127.0.0.1", port: tcpPort } });
    const { job } = await sell("print-tcp-0001", "card_terminal");
    const r = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json().drawerOpened).toBe(false); // paiement carte
    await new Promise((res) => setTimeout(res, 50));
    expect(received.at(-1)?.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));
  });

  it("imprimante réseau débranchée : échec visible, réessai possible, aucune nouvelle vente", async () => {
    await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "tcp", host: "127.0.0.1", port: 1 } });
    const before = (await app.inject({ method: "GET", url: "/sales", headers: auth })).json().length;
    const { sale, job } = await sell("print-down-0001");
    const r = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} });
    expect(r.statusCode).toBe(502);
    expect(r.json().message).toMatch(/La vente est enregistrée/);
    expect((await app.inject({ method: "GET", url: `/sales/${sale.id}`, headers: auth })).json().printStatus).toBe("failed");
    await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "tcp", host: "127.0.0.1", port: tcpPort } });
    const retry = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} });
    expect(retry.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/sales", headers: auth })).json().length).toBe(before + 1);
    expect((await app.inject({ method: "GET", url: `/sales/${sale.id}`, headers: auth })).json().printStatus).toBe("printed");
  });

  it("ticket arabe : mode image obligatoire, bitmap validé puis encodé en GS v 0", async () => {
    const out = join(dir, "arabe.bin");
    await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "file", filePath: out, mode: "raster", receiptLang: "ar", paperWidthMm: 58 } });
    const { job } = await sell("print-ar-0001");
    const layout = (await app.inject({ method: "GET", url: `/print/jobs/${job.id}/layout`, headers: auth })).json();
    expect(layout.rtl).toBe(true);
    expect(layout.dots).toBe(384);
    expect((await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} })).statusCode).toBe(400);
    const tooWide = { width: 576, height: 2, dataBase64: bitmapToBase64({ width: 576, height: 2, data: new Uint8Array(144) }) };
    expect((await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: { raster: tooWide } })).statusCode).toBe(400);
    const raster = { width: 384, height: 10, dataBase64: bitmapToBase64({ width: 384, height: 10, data: new Uint8Array(480).fill(0xaa) }) };
    const r = await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: { raster } });
    expect(r.statusCode).toBe(200);
    expect(contains(readFileSync(out), [0x1d, 0x76, 0x30, 0x00, 48, 0, 10, 0])).toBe(true);
  });

  it("ouverture manuelle du tiroir : motif obligatoire", async () => {
    expect((await app.inject({ method: "POST", url: "/cash/drawer/open", headers: cashierAuth, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/cash/drawer/open", headers: cashierAuth, payload: { reason: "faire la monnaie" } })).statusCode).toBe(200);
  });

  it.runIf(process.platform === "win32")(
    "Windows : une imprimante inexistante donne un message clair",
    async () => {
      await expect(sendToWindowsPrinter("Thunder-imprimante-inexistante", new Uint8Array([0x1b, 0x40]))).rejects.toThrow(PrinterError);
      await expect(sendToWindowsPrinter("Thunder-imprimante-inexistante", new Uint8Array([0x1b, 0x40]))).rejects.toThrow(/introuvable/);
    },
    60_000
  );
});

describe("modèles de ticket via le service", () => {
  const logo = { width: 16, height: 2, monoBase64: Buffer.from([0xff, 0x00, 0x0f, 0xf0]).toString("base64") };
  const template = { header: { businessName: "Épicerie Test", lines: ["Rue des Fleurs"] }, footer: { lines: ["Merci {{number}}"] }, logo };

  it("aperçu sur vente fictive, avec logo en tête, sans rien enregistrer", async () => {
    await app.inject({ method: "POST", url: "/settings/printer", headers: auth, payload: { transport: "file", filePath: join(dir, "tpl.bin"), receiptLang: "fr", mode: "text", paperWidthMm: 80 } });
    const r = await app.inject({ method: "POST", url: "/receipt-templates/preview", headers: auth, payload: { template } });
    expect(r.statusCode).toBe(200);
    const layout = r.json();
    expect(layout.lines[0]).toMatchObject({ kind: "image", width: 16, height: 2 });
    expect(layout.text).toContain("Merci S1-C1-000123");
    expect((await app.inject({ method: "GET", url: "/receipt-templates", headers: auth })).json()).toEqual([]);
    expect((await app.inject({ method: "POST", url: "/receipt-templates/preview", headers: cashierAuth, payload: { template } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/receipt-templates/preview", headers: auth, payload: { template: { ...template, footer: { lines: ["<b>"] } } } })).statusCode).toBe(400);
  });

  it("ticket de test d'un brouillon, puis activation : le logo part en GS v 0 avant le nom", async () => {
    const test = await app.inject({ method: "POST", url: "/print/test", headers: auth, payload: { template } });
    expect(test.statusCode).toBe(200);
    const draft = (await app.inject({ method: "POST", url: "/receipt-templates", headers: auth, payload: template })).json();
    expect(draft.isActive).toBe(false);
    expect((await app.inject({ method: "POST", url: `/receipt-templates/${draft.id}/activate`, headers: auth })).json().isActive).toBe(true);
    const { job } = await sell("print-logo-0001");
    await app.inject({ method: "POST", url: `/print/jobs/${job.id}/send`, headers: auth, payload: {} });
    const bytes = readFileSync(join(dir, "tpl.bin"));
    const logoAt = bytes.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0, 0xff, 0x00, 0x0f, 0xf0]));
    const nameAt = bytes.indexOf(Buffer.from("picerie Test"));
    expect(logoAt).toBeGreaterThan(0);
    expect(nameAt).toBeGreaterThan(logoAt);
    const text = (await app.inject({ method: "GET", url: `/sales/${job.saleId}/receipt`, headers: auth })).body;
    expect(text).toContain("[ LOGO ]");
    expect(text).toContain("Merci S1-C1-");
  });
});
