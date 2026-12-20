import { describe, expect, it } from "vitest";
import { billyAdapter, buildBillyHeaders, normalizeBillyInvoice } from "../src/adapters/billy.js";
import { createJsonOrderStore, ingestOrder, type TenantConfig } from "../src/core/index.js";

const tenant: TenantConfig = {
  id: "bil-1",
  name: "Køge Keramik ApS",
  platform: "billy",
  emaApiKey: "ema_bil_key",
  emaBaseUrl: "https://api.emakurer.dk",
  shippingMethodName: "EMA Kurer",
  credentials: { organizationId: "org_B1", accessToken: "bil_tok" },
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
};

describe("Billy auth + mapping", () => {
  it("sends X-Access-Token and requires credentials", async () => {
    expect(buildBillyHeaders(tenant)["X-Access-Token"]).toBe("bil_tok");
    expect(() => buildBillyHeaders({ ...tenant, credentials: { organizationId: "x" } })).toThrow(/accessToken/);
    await expect(billyAdapter.fetchPendingOrders({ ...tenant, credentials: { accessToken: "t" } }, fetch)).rejects.toThrow(/organizationId/);
  });

  it("maps contact person, multi-line street, voided and tracked state", () => {
    const o = normalizeBillyInvoice(
      { id: "i1", invoiceNo: "55", state: "voided", attContactPersonId: "p2", contactMessage: "EMA: EMA-1" },
      tenant,
      { name: "Firma", street: "Torvet 1\n2. th", zipcodeText: "4600", cityText: "Køge", contactPersons: [{ id: "p1", name: "A", isPrimary: true }, { id: "p2", name: "Bo Lund", email: "bo@f.dk" }] },
    );
    expect(o.orderReference).toBe("BIL-55");
    expect(o.recipientName).toBe("Bo Lund");
    expect(o.recipientEmail).toBe("bo@f.dk");
    expect(o.recipientCompany).toBe("Firma");
    expect(o.deliveryAddress2).toBe("2. th");
    expect(o.cancelled).toBe(true);
    expect(o.alreadyTracked).toBe(true);
  });
});

describe("Billy adapter end-to-end (mocked HTTP)", () => {
  it("lists invoices, looks up /v2/contacts/{id}, creates EMA parcel and writes tracking back", async () => {
    const puts: Array<{ body: { invoice: Record<string, unknown> }; token: string | null }> = [];
    let contactCalls = 0;
    const base = "https://api.billysbilling.com/v2";
    const f: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const h = new Headers(init?.headers);
      if (url.startsWith(base)) expect(h.get("X-Access-Token")).toBe("bil_tok");
      if (url.startsWith(base + "/invoices?") && method === "GET") {
        const qs = new URL(url).searchParams;
        expect(qs.get("organizationId")).toBe("org_B1");
        expect(qs.get("state")).toBe("approved");
        return Response.json({
          invoices: [
            { id: "inv1", invoiceNo: "1001", contactId: "c1", state: "approved", lineDescription: "Fragt: EMA Kurer", contactMessage: "Tak for ordren" },
            { id: "inv2", invoiceNo: "1002", contactId: "c2", state: "approved", lineDescription: "EMA Kurer" },
            { id: "inv3", invoiceNo: "1003", contactId: "c1", state: "approved", lineDescription: "EMA Kurer", contactMessage: "EMA Tracking: EMA-OLD" },
          ],
          meta: { paging: { page: 1, pageCount: 1 } },
        });
      }
      if (url.startsWith(base + "/contacts/c1")) { contactCalls++; return Response.json({ contact: { id: "c1", name: "Køge Keramik", street: "Brogade 4", zipcodeText: "4600", cityText: "Køge", countryId: "DK", phone: "+4540506070", contactPersons: [{ id: "p1", name: "Ane Holm", email: "ane@kk.dk", isPrimary: true }] } }); }
      if (url.startsWith(base + "/contacts/c2")) { contactCalls++; return Response.json({ contact: { id: "c2", name: "Odense Shop", street: "Vestergade 1", zipcodeText: "5000", cityText: "Odense C", countryId: "DK" } }); }
      if (url.startsWith(base + "/invoiceLines?invoiceId=")) return Response.json({ invoiceLines: [{ description: "Vase, stor", quantity: 1 }] });
      if (url === "https://api.emakurer.dk/api/v1/parcels" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.orderReference).toBe("BIL-1001");
        expect(body.recipientName).toBe("Ane Holm");
        expect(body.recipientCompany).toBe("Køge Keramik");
        expect(body.deliveryPostal).toBe("4600");
        return Response.json({ parcel: { id: "pcl_bil", trackingNumber: "EMA-BIL-1001", status: "CREATED", trackingUrl: "https://emakurer.dk/track?tn=EMA-BIL-1001" } }, { status: 201 });
      }
      if (url === base + "/invoices/inv1" && method === "PUT") {
        puts.push({ body: JSON.parse(String(init?.body)), token: h.get("X-Access-Token") });
        return Response.json({ invoices: [{ id: "inv1" }] });
      }
      throw new Error("Unexpected fetch: " + method + " " + url);
    };

    const orders = await billyAdapter.fetchPendingOrders(tenant, f);
    expect(orders).toHaveLength(3);
    expect(contactCalls).toBe(2);
    expect(orders[0].titles).toEqual(["Vase, stor"]);
    const orderStore = createJsonOrderStore(null);
    const out = [];
    for (const o of orders) out.push(await ingestOrder(tenant, o, { orderStore, fetchImpl: f, writeBackTracking: (ord, st) => billyAdapter.writeBackTracking(tenant, ord, st, f) }));
    expect(out[0].status).toBe("created");
    if (out[0].status === "created") expect(out[0].order.writtenBack).toBe(true);
    expect(out[1]).toEqual({ status: "skipped", reason: "OUTSIDE_ZEALAND_COVERAGE" });
    expect(out[2]).toEqual({ status: "skipped", reason: "ALREADY_TRACKED_IN_ERP" });
    expect(puts).toHaveLength(1);
    expect(puts[0].body.invoice.contactMessage).toBe("Tak for ordren\nEMA Tracking: EMA-BIL-1001 (https://emakurer.dk/track?tn=EMA-BIL-1001)");
  });

  it("throws on Billy list error", async () => {
    const f = (async () => new Response("err", { status: 401 })) as typeof fetch;
    await expect(billyAdapter.fetchPendingOrders(tenant, f)).rejects.toThrow(/HTTP 401/);
  });
});
