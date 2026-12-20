import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createJsonOrderStore, createJsonTenantStore } from "../src/core/index.js";
import { createErpApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let parcelCounter = 0;

beforeAll(async () => {
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.startsWith("https://restapi.e-conomic.com/orders/sent") && method === "GET") {
      return new Response(
        JSON.stringify({
          collection: [
            {
              orderNumber: 2001,
              delivery: {
                address: "Østerbrogade 50",
                zip: "2100",
                city: "København Ø",
                country: "DK",
                deliveryTerms: "EMA Kurer",
              },
              recipient: { name: "Ida Holm" },
              lines: [{ description: "Stentøjskop", quantity: 1, weight: 0.8 }],
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (url.startsWith("https://restapi.e-conomic.com/orders/sent/2001") && method === "PUT") {
      return new Response(JSON.stringify({ orderNumber: 2001 }), { status: 200 });
    }

    if (url.startsWith("https://odata.uniconta.com/odata/DebtorOrderClient") && method === "GET") {
      return new Response(
        JSON.stringify({
          value: [
            {
              RowId: 901,
              OrderNumber: 3001,
              DeliveryName: "Mikkel Dal",
              DeliveryAddress1: "Hovedgaden 12",
              DeliveryZipCode: "4780",
              DeliveryCity: "Stege",
              DeliveryCountry: "DK",
              Shipment: "EMA Kurer",
              Weight: 2.5,
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (url.startsWith("https://odata.uniconta.com/odata/DebtorOrderClient(901)") && method === "PATCH") {
      return new Response(null, { status: 204 });
    }

    if (url === "https://api.emakurer.dk/api/v1/parcels" && method === "POST") {
      parcelCounter += 1;
      const tn = `EMA-ERP-${parcelCounter}`;
      return new Response(
        JSON.stringify({
          parcel: {
            id: `pcl_${parcelCounter}`,
            trackingNumber: tn,
            status: "CREATED",
            trackingUrl: `https://emakurer.dk/track?tn=${tn}`,
          },
        }),
        { status: 201 },
      );
    }

    if (url.endsWith("/label.pdf")) {
      return new Response("%PDF-1.4 erp-label", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }

    if (url.endsWith("/label.zpl")) {
      return new Response("^XA^FO50,50^FDEMA-ERP-1^FS^XZ", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }

    return new Response("{}", { status: 404 });
  };

  const app = createErpApp({
    tenantStore: createJsonTenantStore(null),
    orderStore: createJsonOrderStore(null),
    adminToken: "erp_admin_tok",
    emaBaseUrl: "https://api.emakurer.dk",
    fetchImpl: mockFetch,
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("EMA ERP Connectors HTTP Server", () => {
  it("exposes /health with economic, uniconta, dinero and billy platforms", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; service: string; platforms: Array<{ id: string }> };
    expect(json.ok).toBe(true);
    expect(json.service).toBe("ema-erp-connectors");
    expect(json.platforms.map((p) => p.id)).toEqual(["economic", "uniconta", "dinero", "billy"]);
  });

  it("enforces admin auth, manages tenants, syncs e-conomic & Uniconta idempotently, and proxies PDF/ZPL labels", async () => {
    // Reject unauthorized
    const unauth = await fetch(`${baseUrl}/tenants`, { method: "GET" });
    expect(unauth.status).toBe(401);

    // Register economic and uniconta tenants
    for (const tenant of [
      {
        id: "t-eco",
        name: "Eco Shop ApS",
        platform: "economic",
        emaApiKey: "ema_k_eco",
        shippingMethodName: "EMA Kurer",
        credentials: { appSecretToken: "a", agreementGrantToken: "g" },
      },
      {
        id: "t-uni",
        name: "Uni Engros A/S",
        platform: "uniconta",
        emaApiKey: "ema_k_uni",
        shippingMethodName: "EMA Kurer",
        credentials: { companyId: "123", accessToken: "u_tok" },
      },
    ]) {
      const r = await fetch(`${baseUrl}/tenants`, {
        method: "POST",
        headers: { Authorization: "Bearer erp_admin_tok", "Content-Type": "application/json" },
        body: JSON.stringify(tenant),
      });
      expect(r.status).toBe(201);
    }

    // Platform mismatch returns 400
    const mismatch = await fetch(`${baseUrl}/sync/uniconta/t-eco`, {
      method: "POST",
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    expect(mismatch.status).toBe(400);

    // Sync Visma e-conomic
    const ecoSync1 = await fetch(`${baseUrl}/sync/economic/t-eco`, {
      method: "POST",
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    expect(ecoSync1.status).toBe(200);
    const ecoJson1 = (await ecoSync1.json()) as {
      ok: boolean;
      fetched: number;
      results: Array<{ status: string; order?: { trackingNumber: string; writtenBack: boolean } }>;
    };
    expect(ecoJson1.ok).toBe(true);
    expect(ecoJson1.fetched).toBe(1);
    expect(ecoJson1.results[0].status).toBe("created");
    expect(ecoJson1.results[0].order?.writtenBack).toBe(true);

    // Second e-conomic sync is idempotent
    const ecoSync2 = await fetch(`${baseUrl}/sync/economic/t-eco`, {
      method: "POST",
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    const ecoJson2 = (await ecoSync2.json()) as { results: Array<{ status: string }> };
    expect(ecoJson2.results[0].status).toBe("duplicate");

    // Sync Uniconta
    const uniSync = await fetch(`${baseUrl}/sync/uniconta/t-uni`, {
      method: "POST",
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    expect(uniSync.status).toBe(200);
    const uniJson = (await uniSync.json()) as {
      ok: boolean;
      fetched: number;
      results: Array<{ status: string; order?: { trackingNumber: string; writtenBack: boolean } }>;
    };
    expect(uniJson.ok).toBe(true);
    expect(uniJson.fetched).toBe(1);
    expect(uniJson.results[0].status).toBe("created");
    expect(uniJson.results[0].order?.writtenBack).toBe(true);

    // PDF & ZPL label proxy
    const pdfRes = await fetch(`${baseUrl}/labels/t-eco/EMA-ERP-1.pdf`, {
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    expect(pdfRes.status).toBe(200);
    expect(await pdfRes.text()).toContain("%PDF-1.4");

    const zplRes = await fetch(`${baseUrl}/labels/t-eco/EMA-ERP-1.zpl`, {
      headers: { Authorization: "Bearer erp_admin_tok" },
    });
    expect(zplRes.status).toBe(200);
    expect(await zplRes.text()).toContain("^XA");
  });
});
