import { describe, expect, it } from "vitest";
import { buildUnicontaAuthHeaders, unicontaAdapter } from "../src/adapters/uniconta.js";
import { createJsonOrderStore, ingestOrder, type TenantConfig } from "../src/core/index.js";

const unicontaTenant: TenantConfig = {
  id: "uni-1",
  name: "København Engros A/S",
  platform: "uniconta",
  emaApiKey: "ema_uni_key",
  emaBaseUrl: "https://api.emakurer.dk",
  shippingMethodName: "EMA Kurer",
  credentials: {
    baseUrl: "https://odata.uniconta.com/odata",
    companyId: "99001",
    username: "apiuser",
    password: "secret",
    fetchOrderLines: "true",
    trackingField: "CustomTrackingNo",
  },
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
};

describe("Uniconta adapter", () => {
  it("builds Basic/Bearer auth headers with CompanyId", () => {
    const basic = buildUnicontaAuthHeaders(unicontaTenant);
    expect(basic.CompanyId).toBe("99001");
    expect(basic.Authorization).toBe(`Basic ${Buffer.from("apiuser:secret").toString("base64")}`);

    const bearer = buildUnicontaAuthHeaders({
      ...unicontaTenant,
      credentials: { companyId: "99001", accessToken: "tok_abc" },
    });
    expect(bearer.Authorization).toBe("Bearer tok_abc");
    expect(bearer.CompanyId).toBe("99001");
  });

  it("reads DebtorOrderClient + lines, filters invalid orders, creates EMA parcel, and patches YourRef/Remark/custom field", async () => {
    const patchCalls: Array<{ url: string; body: Record<string, unknown>; companyId: string | null }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const hdrs = new Headers(init?.headers);

      if (url === "https://odata.uniconta.com/odata/DebtorOrderClient" && method === "GET") {
        expect(hdrs.get("CompanyId")).toBe("99001");
        return new Response(
          JSON.stringify({
            value: [
              {
                RowId: 7701,
                OrderNumber: 501,
                AccountName: "Vesterbro Kaffe ApS",
                DeliveryName: "Vesterbro Kaffe ApS",
                DeliveryContactPerson: "Sofie Møller",
                DeliveryAddress1: "Istedgade 80",
                DeliveryAddress2: "st. tv.",
                DeliveryZipCode: "1650",
                DeliveryCity: "København V",
                DeliveryCountry: "DK",
                DeliveryPhone: "+4533445566",
                DeliveryContactEmail: "sofie@kaffe.dk",
                Shipment: "EMA Kurer",
                Remark: "Leveres bagdør",
                Weight: 4.2,
                Blocked: false,
              },
              {
                RowId: 7702,
                OrderNumber: 502,
                AccountName: "Bornholm Butik",
                Address1: "Store Torv 3",
                ZipCode: "3700",
                City: "Rønne",
                Country: "DK",
                Shipment: "EMA Kurer",
                Weight: 2,
              },
              {
                RowId: 7703,
                OrderNumber: 503,
                AccountName: "Allerede Sendt ApS",
                Address1: "Nørrebrogade 20",
                ZipCode: "2200",
                City: "København N",
                Country: "DK",
                Shipment: "EMA Kurer",
                YourRef: "EMA: EMA-OLD-1",
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.startsWith("https://odata.uniconta.com/odata/DebtorOrderLineClient") && method === "GET") {
        return new Response(
          JSON.stringify({
            value: [{ Text: "Hele kaffebønner 1kg", Qty: 4, Weight: 1.05 }],
          }),
          { status: 200 },
        );
      }

      if (url === "https://api.emakurer.dk/api/v1/parcels" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.orderReference).toBe("UNI-501");
        expect(body.recipientName).toBe("Sofie Møller");
        expect(body.recipientCompany).toBe("Vesterbro Kaffe ApS");
        expect(body.deliveryPostal).toBe("1650");
        expect(body.weightKg).toBe(4.2);
        return new Response(
          JSON.stringify({
            parcel: {
              id: "pcl_uni_501",
              trackingNumber: "EMA-UNI-501",
              status: "CREATED",
              trackingUrl: "https://emakurer.dk/track?tn=EMA-UNI-501",
            },
          }),
          { status: 201 },
        );
      }

      if (url === "https://odata.uniconta.com/odata/DebtorOrderClient(7701)" && method === "PATCH") {
        patchCalls.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          companyId: hdrs.get("CompanyId"),
        });
        return new Response(null, { status: 204 });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    const orders = await unicontaAdapter.fetchPendingOrders(unicontaTenant, mockFetch);
    expect(orders).toHaveLength(3);

    const orderStore = createJsonOrderStore(null);
    const outcomes = [];
    for (const o of orders) {
      outcomes.push(
        await ingestOrder(unicontaTenant, o, {
          orderStore,
          fetchImpl: mockFetch,
          writeBackTracking: (ord, stored) => unicontaAdapter.writeBackTracking(unicontaTenant, ord, stored, mockFetch),
        }),
      );
    }

    expect(outcomes[0].status).toBe("created");
    if (outcomes[0].status === "created") {
      expect(outcomes[0].order.trackingNumber).toBe("EMA-UNI-501");
      expect(outcomes[0].order.writtenBack).toBe(true);
    }
    expect(outcomes[1]).toEqual({ status: "skipped", reason: "OUTSIDE_ZEALAND_COVERAGE" });
    expect(outcomes[2]).toEqual({ status: "skipped", reason: "ALREADY_TRACKED_IN_ERP" });

    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].companyId).toBe("99001");
    expect(patchCalls[0].body.YourRef).toBe("EMA: EMA-UNI-501");
    expect(patchCalls[0].body.CustomTrackingNo).toBe("EMA-UNI-501");
    expect(patchCalls[0].body.Remark).toContain("Leveres bagdør");
    expect(patchCalls[0].body.Remark).toContain("EMA Tracking: EMA-UNI-501");
  });
});
