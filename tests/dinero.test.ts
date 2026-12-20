import { beforeEach, describe, expect, it } from "vitest";
import { buildDineroHeaders, clearDineroTokenCache, dineroAdapter, getDineroAccessToken, normalizeDineroInvoice, parseDineroAddress } from "../src/adapters/dinero.js";
import { createJsonOrderStore, ingestOrder, type TenantConfig } from "../src/core/index.js";

const tenant: TenantConfig = {
  id: "din-1",
  name: "Roskilde Te ApS",
  platform: "dinero",
  emaApiKey: "ema_din_key",
  emaBaseUrl: "https://api.emakurer.dk",
  shippingMethodName: "EMA Kurer",
  credentials: { organizationId: "12345", accessToken: "din_tok" },
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
};

beforeEach(() => clearDineroTokenCache());

describe("Dinero auth", () => {
  it("uses direct Bearer token", async () => {
    const h = await buildDineroHeaders(tenant, (async () => { throw new Error("no fetch"); }) as typeof fetch);
    expect(h.Authorization).toBe("Bearer din_tok");
  });

  it("exchanges clientId/secret + apiKey at authz.dinero.dk and caches the token", async () => {
    let calls = 0;
    const t: TenantConfig = { ...tenant, credentials: { organizationId: "12345", clientId: "cid", clientSecret: "csec", apiKey: "orgkey123456" } };
    const f: typeof fetch = async (input, init) => {
      calls++;
      expect(String(input)).toBe("https://authz.dinero.dk/dineroapi/oauth/token");
      expect(init?.method).toBe("POST");
      const h = new Headers(init?.headers);
      expect(h.get("Authorization")).toBe("Basic " + Buffer.from("cid:csec").toString("base64"));
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("password");
      expect(body.get("scope")).toBe("read write");
      expect(body.get("username")).toBe("orgkey123456");
      expect(body.get("password")).toBe("orgkey123456");
      return new Response(JSON.stringify({ access_token: "exch_tok", expires_in: 3600 }), { status: 200 });
    };
    expect(await getDineroAccessToken(t, f)).toBe("exch_tok");
    expect(await getDineroAccessToken(t, f)).toBe("exch_tok");
    expect(calls).toBe(1);
  });

  it("fails clearly on missing credentials and failed exchange", async () => {
    const f = (async () => new Response("no", { status: 401 })) as typeof fetch;
    await expect(getDineroAccessToken({ ...tenant, credentials: { organizationId: "1" } }, f)).rejects.toThrow(/accessToken/);
    await expect(getDineroAccessToken({ ...tenant, credentials: { organizationId: "1", clientId: "a", clientSecret: "b", apiKey: "c" } }, f)).rejects.toThrow(/HTTP 401/);
    await expect(dineroAdapter.fetchPendingOrders({ ...tenant, credentials: { accessToken: "x" } }, f)).rejects.toThrow(/organizationId/);
  });
});

describe("Dinero mapping", () => {
  it("parses multi-line invoice address", () => {
    expect(parseDineroAddress("Roskilde Te ApS\nAlgade 12\n1. sal\n4000 Roskilde\nDanmark")).toEqual({ street: "Algade 12", street2: "1. sal", zip: "4000", city: "Roskilde" });
  });

  it("prefers contact address, flags cancelled and already tracked", () => {
    const o = normalizeDineroInvoice(
      { Guid: "g-1", Number: 7, Status: "Deleted", Comment: "EMA Tracking: EMA-1", Address: "X\nY 1\n4000 Roskilde" },
      tenant,
      { Name: "Firma A/S", AttPerson: "Lene Berg", Street: "Havnevej 2", ZipCode: "4000", City: "Roskilde", Email: "l@a.dk", Phone: "+4512345678" },
    );
    expect(o.orderReference).toBe("DIN-7");
    expect(o.recipientName).toBe("Lene Berg");
    expect(o.recipientCompany).toBe("Firma A/S");
    expect(o.deliveryAddress).toBe("Havnevej 2");
    expect(o.cancelled).toBe(true);
    expect(o.alreadyTracked).toBe(true);
  });
});

describe("Dinero adapter end-to-end (mocked HTTP)", () => {
  it("lists invoices, reads details + contact, creates EMA parcel and writes tracking back with Timestamp", async () => {
    const puts: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const base = "https://api.dinero.dk/v1/12345";
    const f: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const h = new Headers(init?.headers);
      if (url.startsWith(base) ) expect(h.get("Authorization")).toBe("Bearer din_tok");
      if (url.startsWith(base + "/invoices?") && method === "GET") {
        const qs = new URL(url).searchParams;
        expect(qs.get("statusFilter")).toBe("Draft");
        return Response.json({ Collection: [{ Guid: "g-100", Number: null }, { Guid: "g-200" }, { Guid: "g-300" }], Pagination: { Result: 3 } });
      }
      if (url === base + "/invoices/g-100" && method === "GET") {
        return Response.json({ Guid: "g-100", ContactGuid: "c-1", Description: "Levering EMA Kurer", Comment: "Ring på", Timestamp: "TS100", ProductLines: [{ Description: "Grøn te 500g", Quantity: 2 }] });
      }
      if (url === base + "/invoices/g-200" && method === "GET") {
        return Response.json({ Guid: "g-200", ContactGuid: "c-2", Description: "EMA Kurer", Timestamp: "TS200" });
      }
      if (url === base + "/invoices/g-300" && method === "GET") {
        return Response.json({ Guid: "g-300", ContactGuid: "c-1", Description: "EMA Kurer", Comment: "EMA Tracking: EMA-OLD-9", Timestamp: "TS300" });
      }
      if (url === base + "/contacts/c-1") return Response.json({ Name: "Café Algade", AttPerson: "Mads Kure", Street: "Algade 12", ZipCode: "4000", City: "Roskilde", CountryKey: "DK", Phone: "+4522334455", Email: "mads@cafe.dk" });
      if (url === base + "/contacts/c-2") return Response.json({ Name: "Rønne Is", Street: "Store Torv 1", ZipCode: "3700", City: "Rønne", CountryKey: "DK" });
      if (url === "https://api.emakurer.dk/api/v1/parcels" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.orderReference).toBe("DIN-g-100");
        expect(body.recipientName).toBe("Mads Kure");
        expect(body.recipientCompany).toBe("Café Algade");
        expect(body.deliveryPostal).toBe("4000");
        return Response.json({ parcel: { id: "pcl_din", trackingNumber: "EMA-DIN-100", status: "CREATED", trackingUrl: "https://emakurer.dk/track?tn=EMA-DIN-100" } }, { status: 201 });
      }
      if (url === base + "/invoices/g-100" && method === "PUT") {
        puts.push({ url, body: JSON.parse(String(init?.body)), auth: h.get("Authorization") });
        return new Response(null, { status: 200 });
      }
      throw new Error("Unexpected fetch: " + method + " " + url);
    };

    const orders = await dineroAdapter.fetchPendingOrders(tenant, f);
    expect(orders).toHaveLength(3);
    expect(orders[0].titles).toEqual(["Grøn te 500g"]);
    const orderStore = createJsonOrderStore(null);
    const out = [];
    for (const o of orders) out.push(await ingestOrder(tenant, o, { orderStore, fetchImpl: f, writeBackTracking: (ord, st) => dineroAdapter.writeBackTracking(tenant, ord, st, f) }));
    expect(out[0].status).toBe("created");
    if (out[0].status === "created") {
      expect(out[0].order.trackingNumber).toBe("EMA-DIN-100");
      expect(out[0].order.writtenBack).toBe(true);
    }
    expect(out[1]).toEqual({ status: "skipped", reason: "OUTSIDE_ZEALAND_COVERAGE" });
    expect(out[2]).toEqual({ status: "skipped", reason: "ALREADY_TRACKED_IN_ERP" });
    expect(puts).toHaveLength(1);
    expect(puts[0].body.Timestamp).toBe("TS100");
    expect(puts[0].body.Comment).toBe("Ring på\nEMA Tracking: EMA-DIN-100 (https://emakurer.dk/track?tn=EMA-DIN-100)");
    expect(puts[0].body.ProductLines).toEqual([{ Description: "Grøn te 500g", Quantity: 2 }]);
  });

  it("throws on Dinero list error", async () => {
    const f = (async () => new Response("err", { status: 500 })) as typeof fetch;
    await expect(dineroAdapter.fetchPendingOrders(tenant, f)).rejects.toThrow(/HTTP 500/);
  });
});
