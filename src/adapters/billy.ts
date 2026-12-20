import { matchesShippingMethod, trim, type NormalizedOrder, type StoredOrder, type TenantConfig } from "../core/index.js";
import type { ErpAdapter } from "./types.js";

export const DEFAULT_BILLY_BASE_URL = "https://api.billysbilling.com/v2";
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export interface BillyInvoiceLine {
  id?: string;
  invoiceId?: string;
  description?: string;
  quantity?: number;
  productId?: string;
  [key: string]: unknown;
}

export interface BillyInvoice {
  id?: string;
  organizationId?: string;
  invoiceNo?: string | null;
  contactId?: string;
  attContactPersonId?: string | null;
  state?: string;
  entryDate?: string;
  contactMessage?: string | null;
  lineDescription?: string | null;
  lines?: BillyInvoiceLine[];
  [key: string]: unknown;
}

export interface BillyContactPerson {
  id?: string;
  name?: string;
  email?: string;
  isPrimary?: boolean;
}

export interface BillyContact {
  id?: string;
  name?: string;
  street?: string;
  zipcodeText?: string;
  cityText?: string;
  countryId?: string;
  phone?: string;
  contactPersons?: BillyContactPerson[];
  [key: string]: unknown;
}

export function billyBaseUrl(raw?: string): string {
  const cleaned = trim(raw).replace(/\/$/, "");
  return cleaned || DEFAULT_BILLY_BASE_URL;
}

export function buildBillyHeaders(tenant: TenantConfig): Record<string, string> {
  const token = trim(tenant.credentials.accessToken);
  if (!token) throw new Error("Billy tenant is missing credentials.accessToken");
  return {
    "X-Access-Token": token,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

function requireOrganizationId(tenant: TenantConfig): string {
  const orgId = trim(tenant.credentials.organizationId);
  if (!orgId) throw new Error("Billy tenant is missing credentials.organizationId");
  return orgId;
}

function hasExistingTrackingMarker(inv: BillyInvoice): boolean {
  return /\bEMA(?:\s+Tracking)?:\s*[A-Z0-9-]+/i.test(trim(inv.contactMessage));
}

function detectShipping(inv: BillyInvoice, tenant: TenantConfig): { id: string; name: string } {
  const candidates = [trim(inv.lineDescription), trim(inv.contactMessage)].filter(Boolean);
  for (const name of candidates) {
    if (matchesShippingMethod({ shippingMethodId: name, shippingMethodName: name }, tenant.shippingMethodId, tenant.shippingMethodName)) {
      return { id: name, name };
    }
  }
  return { id: "", name: "" };
}

export function normalizeBillyInvoice(inv: BillyInvoice, tenant: TenantConfig, contact?: BillyContact, lines?: BillyInvoiceLine[]): NormalizedOrder {
  const idStr = trim(inv.id);
  const refPrefix = trim(tenant.credentials.referencePrefix) || "BIL";
  const persons = contact?.contactPersons ?? [];
  const person = persons.find((p) => p.id && p.id === inv.attContactPersonId) ?? persons.find((p) => p.isPrimary) ?? persons[0];
  const company = trim(contact?.name);
  const personName = trim(person?.name);
  const allLines = lines ?? inv.lines ?? [];
  const streetLines = trim(contact?.street).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const shipping = detectShipping(inv, tenant);
  const state = trim(inv.state).toLowerCase();

  return {
    platform: "billy",
    orderId: idStr,
    orderReference: idStr ? refPrefix + "-" + (trim(inv.invoiceNo) || idStr) : "",
    shippingMethodId: shipping.id,
    shippingMethodName: shipping.name,
    recipientName: personName || company,
    recipientPhone: trim(contact?.phone),
    recipientEmail: trim(person?.email),
    recipientCompany: personName && company && personName !== company ? company : "",
    deliveryAddress: streetLines[0] ?? "",
    deliveryAddress2: streetLines.slice(1).join(", "),
    deliveryCity: trim(contact?.cityText),
    deliveryPostal: trim(contact?.zipcodeText),
    country: trim(contact?.countryId) || "DK",
    weightKg: null,
    titles: allLines.map((l) => trim(l.description)).filter(Boolean),
    tags: [],
    comments: [trim(inv.contactMessage), trim(inv.lineDescription)].filter(Boolean),
    cancelled: state === "voided",
    incomplete: !idStr,
    alreadyTracked: hasExistingTrackingMarker(inv),
    metadata: {
      invoiceId: idStr,
      invoiceNo: inv.invoiceNo ?? null,
      state,
      existingContactMessage: trim(inv.contactMessage),
    },
  };
}

export const billyAdapter: ErpAdapter = {
  id: "billy",
  displayName: "Billy",

  async fetchPendingOrders(tenant, fetchImpl) {
    const orgId = requireOrganizationId(tenant);
    const base = billyBaseUrl(tenant.credentials.baseUrl);
    const headers = buildBillyHeaders(tenant);
    const state = trim(tenant.credentials.state) || "approved";
    const fetchLines = tenant.credentials.fetchInvoiceLines !== "false";

    const invoices: BillyInvoice[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const qs = new URLSearchParams({ organizationId: orgId, state, page: String(page), pageSize: String(PAGE_SIZE) });
      const res = await fetchImpl(base + "/invoices?" + qs.toString(), { method: "GET", headers });
      if (!res.ok) throw new Error("Billy GET invoices failed with HTTP " + res.status);
      const json = (await res.json()) as { invoices?: BillyInvoice[]; meta?: { paging?: { pageCount?: number } } };
      const items = Array.isArray(json.invoices) ? json.invoices : [];
      invoices.push(...items);
      const pageCount = json.meta?.paging?.pageCount;
      if (items.length < PAGE_SIZE || (typeof pageCount === "number" && page >= pageCount)) break;
    }

    const contactCache = new Map<string, BillyContact | undefined>();
    const results: NormalizedOrder[] = [];
    for (const inv of invoices) {
      let contact: BillyContact | undefined;
      const cid = trim(inv.contactId);
      if (cid) {
        if (!contactCache.has(cid)) {
          const res = await fetchImpl(base + "/contacts/" + encodeURIComponent(cid) + "?include=contact.contactPersons:embed", { method: "GET", headers });
          contactCache.set(cid, res.ok ? ((await res.json()) as { contact?: BillyContact }).contact : undefined);
        }
        contact = contactCache.get(cid);
      }
      let lines: BillyInvoiceLine[] | undefined;
      if (fetchLines && !inv.lines && trim(inv.id)) {
        const res = await fetchImpl(base + "/invoiceLines?invoiceId=" + encodeURIComponent(trim(inv.id)), { method: "GET", headers });
        if (res.ok) lines = ((await res.json()) as { invoiceLines?: BillyInvoiceLine[] }).invoiceLines ?? [];
      }
      results.push(normalizeBillyInvoice(inv, tenant, contact, lines));
    }
    return results;
  },

  async writeBackTracking(tenant, order, stored, fetchImpl) {
    const meta = order.metadata ?? {};
    const id = trim(meta.invoiceId) || order.orderId;
    if (!id) return false;
    const base = billyBaseUrl(tenant.credentials.baseUrl);
    const headers = buildBillyHeaders(tenant);
    const existing = typeof meta.existingContactMessage === "string" ? meta.existingContactMessage : "";
    const stamp = "EMA Tracking: " + stored.trackingNumber + (stored.trackingUrl ? " (" + stored.trackingUrl + ")" : "");
    const res = await fetchImpl(base + "/invoices/" + encodeURIComponent(id), {
      method: "PUT",
      headers,
      body: JSON.stringify({ invoice: { contactMessage: existing ? existing + "\n" + stamp : stamp } }),
    });
    return res.ok;
  },
};
