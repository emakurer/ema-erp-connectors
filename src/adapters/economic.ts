import { matchesShippingMethod, trim, type NormalizedOrder, type StoredOrder, type TenantConfig } from "../core/index.js";
import type { ErpAdapter } from "./types.js";

export const DEFAULT_ECONOMIC_BASE_URL = "https://restapi.e-conomic.com";
const MAX_PAGES = 10;

interface EconomicSourceConfig {
  key: "orders-sent" | "orders-drafts" | "invoices-drafts";
  endpoint: string;
  prefix: string;
  numberField: "orderNumber" | "draftInvoiceNumber";
}

const SOURCES: Record<EconomicSourceConfig["key"], EconomicSourceConfig> = {
  "orders-sent": {
    key: "orders-sent",
    endpoint: "/orders/sent",
    prefix: "sent",
    numberField: "orderNumber",
  },
  "orders-drafts": {
    key: "orders-drafts",
    endpoint: "/orders/drafts",
    prefix: "draft",
    numberField: "orderNumber",
  },
  "invoices-drafts": {
    key: "invoices-drafts",
    endpoint: "/invoices/drafts",
    prefix: "invoice-draft",
    numberField: "draftInvoiceNumber",
  },
};

export interface EconomicDocument {
  orderNumber?: number;
  draftInvoiceNumber?: number;
  self?: string;
  grossWeight?: number;
  delivery?: {
    address?: string;
    address2?: string;
    zip?: string;
    city?: string;
    country?: string;
    deliveryTerms?: string;
    deliveryDate?: string;
    phone?: string;
    email?: string;
    weightKg?: number;
  };
  recipient?: {
    name?: string;
    address?: string;
    address2?: string;
    zip?: string;
    city?: string;
    country?: string;
    telephone?: string;
    phone?: string;
    email?: string;
    attention?: {
      name?: string;
    };
  };
  customer?: {
    customerNumber?: number;
    name?: string;
    telephoneAndFaxNumber?: string;
    email?: string;
  };
  references?: {
    other?: string;
    customerContact?: { name?: string };
  };
  notes?: {
    heading?: string;
    textLine1?: string;
    textLine2?: string;
  };
  lines?: Array<{
    lineNumber?: number;
    description?: string;
    quantity?: number;
    weight?: number;
    unitWeight?: number;
    product?: {
      productNumber?: string;
      name?: string;
      weight?: number;
    };
  }>;
  [key: string]: unknown;
}

export function economicBaseUrl(raw?: string): string {
  const cleaned = trim(raw).replace(/\/$/, "");
  return cleaned || DEFAULT_ECONOMIC_BASE_URL;
}

export function buildEconomicHeaders(tenant: TenantConfig): Record<string, string> {
  return {
    "X-AppSecretToken": trim(tenant.credentials.appSecretToken),
    "X-AgreementGrantToken": trim(tenant.credentials.agreementGrantToken),
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

export function resolveEconomicSources(rawSource?: string): EconomicSourceConfig[] {
  const value = trim(rawSource).toLowerCase();
  if (!value) return [SOURCES["orders-sent"]];
  if (value === "all") return [SOURCES["orders-sent"], SOURCES["orders-drafts"], SOURCES["invoices-drafts"]];
  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
  const resolved: EconomicSourceConfig[] = [];
  for (const part of parts) {
    if (part in SOURCES) {
      resolved.push(SOURCES[part as EconomicSourceConfig["key"]]);
    }
  }
  return resolved.length > 0 ? resolved : [SOURCES["orders-sent"]];
}

function hasExistingTrackingMarker(doc: EconomicDocument): boolean {
  const fields = [doc.references?.other, doc.notes?.textLine1, doc.notes?.textLine2];
  return fields.some((f) => /\bEMA(?:\s+Tracking)?:\s*[A-Z0-9-]+/i.test(trim(f)));
}

function detectShippingMethod(doc: EconomicDocument, tenant: TenantConfig): { id: string; name: string } {
  const candidates: Array<{ id: string; name: string }> = [
    { id: "", name: trim(doc.delivery?.deliveryTerms) },
    { id: "", name: trim(doc.references?.other) },
    { id: "", name: trim(doc.notes?.heading) },
    { id: "", name: trim(doc.notes?.textLine1) },
    { id: "", name: trim(doc.notes?.textLine2) },
  ];

  for (const line of doc.lines ?? []) {
    candidates.push({
      id: trim(line.product?.productNumber),
      name: trim(line.description || line.product?.name),
    });
  }

  for (const c of candidates) {
    if ((c.id || c.name) && matchesShippingMethod({ shippingMethodId: c.id, shippingMethodName: c.name }, tenant.shippingMethodId, tenant.shippingMethodName)) {
      return c;
    }
  }

  return { id: "", name: trim(doc.delivery?.deliveryTerms) };
}

function computeWeightKg(doc: EconomicDocument): number | null {
  if (typeof doc.delivery?.weightKg === "number" && doc.delivery.weightKg > 0) {
    return doc.delivery.weightKg;
  }
  if (typeof doc.grossWeight === "number" && doc.grossWeight > 0) {
    return doc.grossWeight;
  }
  let total = 0;
  let hasAny = false;
  for (const line of doc.lines ?? []) {
    const unitW = line.weight ?? line.unitWeight ?? line.product?.weight;
    if (typeof unitW === "number" && Number.isFinite(unitW) && unitW > 0) {
      const qty = typeof line.quantity === "number" && line.quantity > 0 ? line.quantity : 1;
      total += unitW * qty;
      hasAny = true;
    }
  }
  return hasAny ? Math.round(total * 1000) / 1000 : null;
}

export function normalizeEconomicDocument(
  doc: EconomicDocument,
  source: EconomicSourceConfig,
  tenant: TenantConfig,
): NormalizedOrder {
  const docNumber = doc[source.numberField] ?? doc.orderNumber ?? doc.draftInvoiceNumber;
  const numStr = docNumber !== undefined && docNumber !== null ? String(docNumber) : "";
  const refPrefix = trim(tenant.credentials.referencePrefix) || "ECO";

  const delivery = doc.delivery ?? {};
  const recipient = doc.recipient ?? {};
  const attentionName = trim(recipient.attention?.name);
  const recipientMainName = trim(recipient.name) || trim(doc.customer?.name);
  const recipientName = attentionName || recipientMainName;
  const recipientCompany = attentionName && recipientMainName ? recipientMainName : "";

  const shipping = detectShippingMethod(doc, tenant);
  const titles = (doc.lines ?? [])
    .map((l) => trim(l.description || l.product?.name))
    .filter(Boolean);
  const comments = [
    trim(doc.notes?.heading),
    trim(doc.notes?.textLine1),
    trim(doc.notes?.textLine2),
    trim(doc.references?.other),
  ].filter(Boolean);

  return {
    platform: "economic",
    orderId: numStr ? `${source.prefix}:${numStr}` : "",
    orderReference: numStr ? `${refPrefix}-${numStr}` : "",
    shippingMethodId: shipping.id,
    shippingMethodName: shipping.name,
    recipientName,
    recipientPhone: trim(delivery.phone || recipient.telephone || recipient.phone || doc.customer?.telephoneAndFaxNumber),
    recipientEmail: trim(delivery.email || recipient.email || doc.customer?.email),
    recipientCompany,
    deliveryAddress: trim(delivery.address || recipient.address),
    deliveryAddress2: trim(delivery.address2 || recipient.address2),
    deliveryCity: trim(delivery.city || recipient.city),
    deliveryPostal: trim(delivery.zip || recipient.zip),
    country: trim(delivery.country || recipient.country) || "DK",
    weightKg: computeWeightKg(doc),
    titles,
    tags: [],
    comments,
    cancelled: false,
    incomplete: !numStr,
    alreadyTracked: hasExistingTrackingMarker(doc),
    metadata: {
      sourceEndpoint: source.endpoint,
      docNumber: numStr,
      rawDocument: doc,
    },
  };
}

export const economicAdapter: ErpAdapter = {
  id: "economic",
  displayName: "Visma e-conomic",

  async fetchPendingOrders(tenant: TenantConfig, fetchImpl: typeof fetch): Promise<NormalizedOrder[]> {
    const baseUrl = economicBaseUrl(tenant.credentials.baseUrl);
    const headers = buildEconomicHeaders(tenant);
    const sources = resolveEconomicSources(tenant.credentials.source);
    const orders: NormalizedOrder[] = [];

    for (const source of sources) {
      let nextUrl: string | null = `${baseUrl}${source.endpoint}?pagesize=50`;
      let pages = 0;

      while (nextUrl && pages < MAX_PAGES) {
        pages += 1;
        const res = await fetchImpl(nextUrl, { method: "GET", headers });
        if (!res.ok) {
          throw new Error(`Visma e-conomic GET ${source.endpoint} failed with HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          collection?: EconomicDocument[];
          pagination?: { nextPage?: string };
        };
        const items = Array.isArray(data?.collection) ? data.collection : [];
        for (const doc of items) {
          orders.push(normalizeEconomicDocument(doc, source, tenant));
        }
        nextUrl = typeof data?.pagination?.nextPage === "string" && data.pagination.nextPage.trim()
          ? data.pagination.nextPage.trim()
          : null;
      }
    }

    return orders;
  },

  async writeBackTracking(
    tenant: TenantConfig,
    order: NormalizedOrder,
    stored: StoredOrder,
    fetchImpl: typeof fetch,
  ): Promise<boolean> {
    const meta = order.metadata ?? {};
    const sourceEndpoint = typeof meta.sourceEndpoint === "string" ? meta.sourceEndpoint : "/orders/sent";
    const docNumber = typeof meta.docNumber === "string" ? meta.docNumber : "";
    if (!docNumber) return false;

    const baseUrl = economicBaseUrl(tenant.credentials.baseUrl);
    const headers = buildEconomicHeaders(tenant);
    const rawDoc = (meta.rawDocument && typeof meta.rawDocument === "object"
      ? structuredClone(meta.rawDocument)
      : {}) as EconomicDocument;

    const trackingStamp = `EMA Tracking: ${stored.trackingNumber}${stored.trackingUrl ? ` (${stored.trackingUrl})` : ""}`;
    const existingOther = trim(rawDoc.references?.other);
    const nextOther = existingOther
      ? `${existingOther} | EMA: ${stored.trackingNumber}`
      : `EMA: ${stored.trackingNumber}`;

    const existingLine2 = trim(rawDoc.notes?.textLine2);
    const nextLine2 = existingLine2 ? `${existingLine2} | ${trackingStamp}` : trackingStamp;

    const updatedDoc: EconomicDocument = {
      ...rawDoc,
      references: {
        ...(rawDoc.references ?? {}),
        other: nextOther,
      },
      notes: {
        ...(rawDoc.notes ?? {}),
        textLine2: nextLine2,
      },
    };

    const res = await fetchImpl(`${baseUrl}${sourceEndpoint}/${encodeURIComponent(docNumber)}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(updatedDoc),
    });
    return res.ok;
  },
};
