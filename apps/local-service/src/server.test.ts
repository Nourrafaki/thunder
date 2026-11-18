import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { Engine } from "@thunder/engine";
import { buildServer } from "./server.js";
import { parseAroniumProductsXml } from "./aronium-import.js";

let app: FastifyInstance;
let engine: Engine;
let token = "";

beforeAll(async () => {
  engine = new Engine({ databasePath: ":memory:" });
  ({ app } = buildServer({ engine, config: { host: "127.0.0.1", port: 0, dataDir: ".", databasePath: ":memory:", backupDir: ".", sessionTtlMinutes: 60 } }));
  await app.ready();
});
afterAll(async () => {
  await app.close();
  engine.close();
});

describe("service local", () => {
  it("expose la santé sans authentification et refuse le reste", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    const r = await app.inject({ method: "GET", url: "/catalog/favorites" });
    expect(r.statusCode).toBe(401);
    expect(r.json().code).toBe("UNAUTHENTICATED");
  });

  it("configure l'installation puis connecte par PIN", async () => {
    expect((await app.inject({ method: "GET", url: "/setup/status" })).json().initialized).toBe(false);
    const setup = await app.inject({
      method: "POST",
      url: "/setup",
      payload: { tenantName: "Test", branchName: "B", owner: { displayName: "Amine", username: "amine", pin: "1234" } }
    });
    expect(setup.statusCode).toBe(200);
    const bad = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "0000" } });
    expect(bad.statusCode).toBe(401);
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "1234" } });
    expect(login.statusCode).toBe(200);
    token = login.json().token;
    expect(login.json().actor.permissions).toContain("sale.create");
  });

  it("vend un article de bout en bout et renvoie le ticket", async () => {
    const auth = { authorization: `Bearer ${token}` };
    const product = await app.inject({ method: "POST", url: "/catalog/products", headers: auth, payload: { name: "Pain", priceMinor: 120, barcodes: ["2000000000017"] } });
    expect(product.statusCode).toBe(200);
    const noSession = await app.inject({ method: "POST", url: "/sales", headers: auth, payload: { idempotencyKey: "http-sale-0001", lines: [{ productId: product.json().id, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 200 }] } });
    expect(noSession.statusCode).toBe(409);
    expect(noSession.json().code).toBe("NO_OPEN_CASH_SESSION");
    expect((await app.inject({ method: "POST", url: "/cash/open", headers: auth, payload: { openingMinor: 10000 } })).statusCode).toBe(200);
    const sale = await app.inject({ method: "POST", url: "/sales", headers: auth, payload: { idempotencyKey: "http-sale-0001", lines: [{ productId: product.json().id, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 200 }] } });
    expect(sale.statusCode).toBe(201);
    expect(sale.json().sale.changeMinor).toBe(80);
    const replay = await app.inject({ method: "POST", url: "/sales", headers: auth, payload: { idempotencyKey: "http-sale-0001", lines: [{ productId: product.json().id, qtyMilli: 1000 }], payments: [{ method: "cash", amountMinor: 200 }] } });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);
    const receipt = await app.inject({ method: "GET", url: `/sales/${sale.json().sale.id}/receipt`, headers: auth });
    expect(receipt.headers["content-type"]).toContain("text/plain");
    expect(receipt.body).toContain("S1-C1-000001");
    const invalid = await app.inject({ method: "POST", url: "/sales", headers: auth, payload: { lines: [] } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().code).toBe("VALIDATION");
    const unknown = await app.inject({ method: "GET", url: "/catalog/scan/0000000000000", headers: auth });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe("UNKNOWN_BARCODE");
  });

  it("déconnexion révoque la session", async () => {
    const auth = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: "POST", url: "/auth/logout", headers: auth })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: auth })).statusCode).toBe(401);
  });
});

describe("import Aronium", () => {
  it("lit les produits et leur groupe depuis l'export XML", () => {
    const xml = `<?xml version="1.0"?><ProductGroup><Items>
      <PosItem xsi:type="ProductGroup"><Id>4</Id><Name>GROUP 1</Name><Items>
        <PosItem xsi:type="Product"><Id>5</Id><Name>sunsilk 180 ml</Name><Code>6221155025302</Code><Price>14.0</Price><IsEnabled>true</IsEnabled><Cost>11</Cost>
          <Barcodes><Barcode><Id>19</Id><Value>6221155025302</Value></Barcode></Barcodes></PosItem>
        <PosItem xsi:type="Product"><Id>8</Id><Name>tiger &amp; co</Name><Code>6111251841251</Code><Price>20.0</Price><IsEnabled>false</IsEnabled><Barcodes /></PosItem>
      </Items></PosItem>
      <PosItem xsi:type="Product"><Id>9</Id><Name>sans groupe</Name><Code>123</Code><Price>5</Price><IsEnabled>true</IsEnabled><Cost>0</Cost><Barcodes /></PosItem>
    </Items></ProductGroup>`;
    const rows = parseAroniumProductsXml(xml);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "sunsilk 180 ml", barcode: "6221155025302", price: "14.0", cost: "11", category: "GROUP 1" });
    expect(rows[1]).toMatchObject({ name: "sans groupe", barcode: "123", price: "5" });
    expect(rows[1]?.category).toBeUndefined();
  });
});

describe("apparence via le service", () => {
  it("thème actif public, édition protégée, préférences personnelles", async () => {
    const pub = await app.inject({ method: "GET", url: "/theme/active" });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().body.colors.primary).toMatch(/^#/);
    expect(JSON.stringify(pub.json())).not.toMatch(/pin|token|price/i);
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "1234" } });
    const auth = { authorization: `Bearer ${login.json().token}` };
    const body = { ...pub.json().body, colors: { primary: "#7e22ce", accent: "#be185d", neutral: "neutral" } };
    const ev = await app.inject({ method: "POST", url: "/themes/evaluate", headers: auth, payload: body });
    expect(ev.json().errors).toEqual([]);
    const draft = await app.inject({ method: "POST", url: "/themes", headers: auth, payload: body });
    expect(draft.statusCode).toBe(200);
    await app.inject({ method: "POST", url: `/themes/${draft.json().id}/activate`, headers: auth });
    expect((await app.inject({ method: "GET", url: "/theme/active" })).json().body.colors.primary).toBe("#7e22ce");
    const bad = await app.inject({ method: "POST", url: "/themes", headers: auth, payload: { ...body, colors: { ...body.colors, primary: "#f5f5f6" } } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/me/preferences", headers: auth, payload: { mode: "dark", lang: "ar" } })).json()).toMatchObject({ mode: "dark", lang: "ar" });
    expect((await app.inject({ method: "GET", url: "/me/preferences", headers: auth })).json().lang).toBe("ar");
  });
});

describe("utilisateurs via le service", () => {
  it("désactiver un compte coupe ses sessions ouvertes", async () => {
    const owner = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "1234" } })).json().token}` };
    const created = await app.inject({ method: "POST", url: "/users", headers: owner, payload: { displayName: "Karim", username: "karim", pin: "5555", roleCodes: ["cashier"] } });
    expect(created.statusCode).toBe(200);
    const karimLogin = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "karim", pin: "5555" } });
    const karim = { authorization: `Bearer ${karimLogin.json().token}` };
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: karim })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/users", headers: karim })).statusCode).toBe(403);
    const id = created.json().userId;
    const off = await app.inject({ method: "POST", url: `/users/${id}`, headers: owner, payload: { isActive: false } });
    expect(off.json().isActive).toBe(false);
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: karim })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { username: "karim", pin: "5555" } })).statusCode).toBe(401);
    const roles = await app.inject({ method: "GET", url: "/roles", headers: owner });
    expect(roles.json().map((r: { code: string }) => r.code)).toContain("cashier");
  });

  it("changer son propre PIN exige l'ancien", async () => {
    const owner = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "1234" } })).json().token}` };
    const wrong = await app.inject({ method: "POST", url: "/me/pin", headers: owner, payload: { currentPin: "0000", newPin: "4321" } });
    // pas 401 : l'interface ne doit pas croire la session expirée et déconnecter l'utilisateur
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().code).toBe("INVALID_PIN");
    expect((await app.inject({ method: "GET", url: "/auth/me", headers: owner })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/me/pin", headers: owner, payload: { currentPin: "1234", newPin: "4321" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { username: "amine", pin: "4321" } })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/me/pin", headers: owner, payload: { currentPin: "4321", newPin: "1234" } });
  });
});
