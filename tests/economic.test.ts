import { describe, expect, it } from "vitest";
import { economicAdapter } from "../src/adapters/economic.js";
import { createJsonOrderStore, ingestOrder, type TenantConfig } from "../src/core/index.js";

const baseTenant: TenantConfig = {
  id: "eco-1",
  name: "Nordic Home ApS",
  platform: "economic",
  emaApiKey: "ema_test_key",
  emaBaseUrl: "https://api.emakurer.dk",
  shippingMethodName: "EMA Kurer",
  credentials: {
    appSecretToken: "eco_app_secret",
    agreementGrantToken: "eco_grant_token",
    source: "orders-sent,invoices-drafts",
  },
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
};

describe("Visma e-conomic adapter", () => {
  it("fetches orders/sent and invoices/drafts with official headers, filters Zealand/dry/weight, creates EMA parcel, and writes back tracking", async () => {
    const putCalls: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
    const seenHeaders: Array<Record<string, string>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const hdrs = new Headers(init?.headers);

      if (url.startsWith("https://restapi.e-conomic.com/orders/sent") && method === "GET") {
        seenHeaders.push({
          app: hdrs.get("X-AppSecretToken") ?? "",
          grant: hdrs.get("X-AgreementGrantToken") ?? "",
        });
        return new Response(
          JSON.stringify({
            collection: [
              {
                orderNumber: 1001,
                delivery: {
                  address: "Bredgade 45",
                  zip: "1260",
                  city: "København K",
                  country: "Danmark",
                  deliveryTerms: "EMA Kurer Aftenlevering",
                },
                recipient: {
                  name: "Design Studio ApS",
                  attention: { name: "Maja Lind" },
                  telephone: "+4522334455",
                  email: "maja@designstudio.dk",
                },
                notes: { heading: "Ordre 1001", textLine1: "Ring på dørtelefon" },
                references: { other: "PO-88" },
                lines: [
                  { lineNumber: 1, description: "Bordlampe i messing", quantity: 2, weight: 1.5 },
                ],
              },
              {
                orderNumber: 1002,
                delivery: {
                  address: "Søndergade 12",
                  zip: "8000",
                  city: "Aarhus C",
                  country: "DK",
                  deliveryTerms: "EMA Kurer",
                },
                recipient: { name: "Jysk Kunde" },
                lines: [{ lineNumber: 1, description: "Pude", quantity: 1, weight: 0.5 }],
              },
              {
                orderNumber: 1003,
                delivery: {
                  address: "Strandvejen 10",
                  zip: "2900",
                  city: "Hellerup",
                  country: "DK",
                  deliveryTerms: "EMA Kurer",
                },
                recipient: { name: "Køl Kunde" },
                lines: [{ lineNumber: 1, description: "Frossen gourmet is", quantity: 1, weight: 2 }],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.startsWith("https://restapi.e-conomic.com/invoices/drafts") && method === "GET") {
        return new Response(
          JSON.stringify({
            collection: [
              {
                draftInvoiceNumber: 55,
                recipient: {
                  name: "Kasper Holm",
                  address: "Algade 14",
                  zip: "4000",
                  city: "Roskilde",
                  country: "DK",
                },
                notes: { textLine1: "Levering med EMA Kurer" },
                lines: [{ lineNumber: 1, description: "Tungt spisebord", quantity: 1, weight: 15 }],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === "https://api.emakurer.dk/api/v1/parcels" && method === "POST") {
        const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(sent.orderReference).toBe("ECO-1001");
        expect(sent.recipientName).toBe("Maja Lind");
        expect(sent.recipientCompany).toBe("Design Studio ApS");
        expect(sent.deliveryPostal).toBe("1260");
        expect(sent.weightKg).toBe(3);
        return new Response(
          JSON.stringify({
            parcel: {
              id: "pcl_eco_1",
              trackingNumber: "EMA-ECO-1001",
              status: "CREATED",
              trackingUrl: "https://emakurer.dk/track?tn=EMA-ECO-1001",
            },
          }),
          { status: 201 },
        );
      }

      if (url === "https://restapi.e-conomic.com/orders/sent/1001" && method === "PUT") {
        putCalls.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          headers: hdrs,
        });
        return new Response(JSON.stringify({ orderNumber: 1001 }), { status: 200 });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const orders = await economicAdapter.fetchPendingOrders(baseTenant, mockFetch);
    expect(orders).toHaveLength(4);
    expect(seenHeaders[0]).toEqual({ app: "eco_app_secret", grant: "eco_grant_token" });

    const orderStore = createJsonOrderStore(null);
    const outcomes = [];
    for (const o of orders) {
      outcomes.push(
        await ingestOrder(baseTenant, o, {
          orderStore,
          fetchImpl: mockFetch,
          writeBackTracking: (ord, stored) => economicAdapter.writeBackTracking(baseTenant, ord, stored, mockFetch),
        }),
      );
    }

    expect(outcomes[0].status).toBe("created");
    if (outcomes[0].status === "created") {
      expect(outcomes[0].order.trackingNumber).toBe("EMA-ECO-1001");
      expect(outcomes[0].order.writtenBack).toBe(true);
    }
    expect(outcomes[1]).toEqual({ status: "skipped", reason: "OUTSIDE_ZEALAND_COVERAGE" });
    expect(outcomes[2]).toEqual({ status: "skipped", reason: "TEMPERATURE_CONTROLLED_GOODS_BLOCKED" });
    expect(outcomes[3]).toEqual({ status: "skipped", reason: "EXCEEDS_MAX_WEIGHT_11KG" });

    // Verify write-back preserved existing otherReference and appended tracking info
    expect(putCalls).toHaveLength(1);
    const wbRefs = putCalls[0].body.references as { other?: string };
    const wbNotes = putCalls[0].body.notes as { textLine2?: string };
    expect(wbRefs.other).toBe("PO-88 | EMA: EMA-ECO-1001");
    expect(wbNotes.textLine2).toContain("EMA Tracking: EMA-ECO-1001");
    expect(wbNotes.textLine2).toContain("https://emakurer.dk/track?tn=EMA-ECO-1001");

    // Re-ingesting order 1001 is idempotent
    const dup = await ingestOrder(baseTenant, orders[0], { orderStore, fetchImpl: mockFetch });
    expect(dup.status).toBe("duplicate");
  });
});
