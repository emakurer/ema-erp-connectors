import { matchesShippingMethod, trim, type NormalizedOrder, type StoredOrder, type TenantConfig } from "../core/index.js";
import type { ErpAdapter } from "./types.js";

export const DEFAULT_DINERO_BASE_URL = "https://api.dinero.dk/v1";
export const DEFAULT_DINERO_TOKEN_URL = "https://authz.dinero.dk/dineroapi/oauth/token";
const MAX_PAGES = 10;
const PAGE_SIZE = 100;

export interface DineroProductLine {
  ProductGuid?: string | null;
  Description?: string;
  Comments?: string;
  Quantity?: number;
  Unit?: string;
  [key: string]: unknown;
}

export interface DineroInvoice {
  Guid?: string;
  Number?: number | null;
  ContactGuid?: string;
  ContactName?: string;
  Address?: string;
  Comment?: string;
  Description?: string;
  ExternalReference?: string;
  Status?: string;
  Date?: string;
  Timestamp?: string;
  ProductLines?: DineroProductLine[];
  [key: string]: unknown;
}

export interface DineroContact {
  ContactGuid?: string;
  Name?: string;
  Street?: string;
  ZipCode?: string;
  City?: string;
  CountryKey?: string;
  Phone?: string;
  Email?: string;
  AttPerson?: string;
  [key: string]: unknown;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

export function clearDineroTokenCache(): void {
  tokenCache.clear();
}

export function dineroBaseUrl(raw?: string): string {
  const cleaned = trim(raw).replace(/\/$/, "");
  return cleaned || DEFAULT_DINERO_BASE_URL;
}

function requireOrganizationId(tenant: TenantConfig): string {
  const orgId = trim(tenant.credentials.organizationId);
  if (!orgId) throw new Error("Dinero tenant is missing credentials.organizationId");
  return orgId;
}

/**
 * Resolves a Dinero Bearer token. Either a direct accessToken, or an OAuth2 token exchange
 * against authz.dinero.dk using clientId/clientSecret (Basic) and the organization API key
 * (sent as username and password, per the Dinero API documentation).
 */
export async function getDineroAccessToken(tenant: TenantConfig, fetchImpl: typeof fetch): Promise<string> {
  const direct = trim(tenant.credentials.accessToken);
  if (direct) return direct;

  const clientId = trim(tenant.credentials.clientId);
  const clientSecret = trim(tenant.credentials.clientSecret);
  const apiKey = trim(tenant.credentials.apiKey);
  if (!clientId || !clientSecret || !apiKey) {
    throw new Error("Dinero tenant needs accessToken, or clientId + clientSecret + apiKey");
  }

  const cacheKey = tenant.id + ":" + clientId + ":" + apiKey.slice(-6);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.token;

  const tokenUrl = trim(tenant.credentials.tokenUrl) || DEFAULT_DINERO_TOKEN_URL;
  const body = new URLSearchParams({
    grant_type: "password",
    scope: "read write",
    username: apiKey,
    password: apiKey,
  });
  const res = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(clientId + ":" + clientSecret, "utf8").toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });
  if (!res.ok) throw new Error("Dinero token exchange failed with HTTP " + res.status);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error("Dinero token exchange returned no access_token");
  const ttl = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 3600;
  tokenCache.set(cacheKey, { token: json.access_token, expiresAt: Date.now() + ttl * 1000 });
  return json.access_token;
}

export async function buildDineroHeaders(tenant: TenantConfig, fetchImpl: typeof fetch): Promise<Record<string, string>> {
  const token = await getDineroAccessToken(tenant, fetchImpl);
  return {
    Authorization: "Bearer " + token,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

function hasExistingTrackingMarker(inv: DineroInvoice): boolean {
  return [inv.Comment, inv.ExternalReference].some((f) => /\bEMA(?:\s+Tracking)?:\s*[A-Z0-9-]+/i.test(trim(f)));
}

/** Dinero stores the invoice address as a multi-line string: name / street / zip city / country. */
export function parseDineroAddress(raw?: string): { street: string; street2: string; zip: string; city: string } {
  const lines = trim(raw).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let zipIdx = lines.findIndex((l) => /^\d{4}\s+\S/.test(l));
  if (zipIdx < 0) return { street: lines[0] ?? "", street2: lines.slice(1).join(", "), zip: "", city: "" };
  const m = /^(\d{4})\s+(.+)$/.exec(lines[zipIdx])!;
  // Line before zip is the street; anything between first street and zip is street2.
  const before = lines.slice(0, zipIdx);
  const street = before.length >= 2 ? before[1] : before[0] ?? "";
  const street2 = before.length > 2 ? before.slice(2).join(", ") : "";
  return { street, street2, zip: m[1], city: m[2] };
}

function detectShipping(inv: DineroInvoice, tenant: TenantConfig): { id: string; name: string } {
  const candidates = [trim(inv.Description), trim(inv.ExternalReference), trim(inv.Comment)].filter(Boolean);
  for (const name of candidates) {
    if (matchesShippingMethod({ shippingMethodId: name, shippingMethodName: name }, tenant.shippingMethodId, tenant.shippingMethodName)) {
      return { id: name, name };
    }
  }
  return { id: "", name: "" };
}

export function normalizeDineroInvoice(inv: DineroInvoice, tenant: TenantConfig, contact?: DineroContact): NormalizedOrder {
  const idStr = trim(inv.Guid);
  const refPrefix = trim(tenant.credentials.referencePrefix) || "DIN";
  const numberStr = inv.Number !== undefined && inv.Number !== null ? String(inv.Number) : "";
  const parsed = parseDineroAddress(inv.Address);
  const contactName = trim(contact?.Name || inv.ContactName);
  const att = trim(contact?.AttPerson);
  const lines = inv.ProductLines ?? [];
  const shipping = detectShipping(inv, tenant);
  const status = trim(inv.Status).toLowerCase();

  return {
    platform: "dinero",
    orderId: idStr,
    orderReference: idStr ? refPrefix + "-" + (numberStr || idStr.slice(0, 8)) : "",
    shippingMethodId: shipping.id,
    shippingMethodName: shipping.name,
    recipientName: att || contactName,
    recipientPhone: trim(contact?.Phone),
    recipientEmail: trim(contact?.Email),
    recipientCompany: att ? contactName : "",
    deliveryAddress: trim(contact?.Street) || parsed.street,
    deliveryAddress2: contact?.Street ? "" : parsed.street2,
    deliveryCity: trim(contact?.City) || parsed.city,
    deliveryPostal: trim(contact?.ZipCode) || parsed.zip,
    country: trim(contact?.CountryKey) || "DK",
    weightKg: null,
    titles: lines.map((l) => trim(l.Description)).filter(Boolean),
    tags: [],
    comments: [trim(inv.Comment), trim(inv.Description)].filter(Boolean),
    cancelled: status === "deleted" || status === "credited",
    incomplete: !idStr,
    alreadyTracked: hasExistingTrackingMarker(inv),
    metadata: {
      guid: idStr,
      number: inv.Number ?? null,
      timestamp: trim(inv.Timestamp),
      status,
      existingComment: trim(inv.Comment),
    },
  };
}

async function getJson<T>(url: string, headers: Record<string, string>, fetchImpl: typeof fetch, label: string): Promise<T> {
  const res = await fetchImpl(url, { method: "GET", headers });
  if (!res.ok) throw new Error("Dinero " + label + " failed with HTTP " + res.status);
  return (await res.json()) as T;
}

export const dineroAdapter: ErpAdapter = {
  id: "dinero",
  displayName: "Dinero",

  async fetchPendingOrders(tenant, fetchImpl) {
    const orgId = requireOrganizationId(tenant);
    const base = dineroBaseUrl(tenant.credentials.baseUrl) + "/" + encodeURIComponent(orgId);
    const headers = await buildDineroHeaders(tenant, fetchImpl);
    const statusFilter = trim(tenant.credentials.statusFilter) || "Draft";
    const changesSince = trim(tenant.credentials.changesSince);

    const list: DineroInvoice[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({
        fields: "Guid,Number,ContactName,Status,Date,Description",
        statusFilter,
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (changesSince) qs.set("changesSince", changesSince);
      const json = await getJson<{ Collection?: DineroInvoice[]; Pagination?: { Result?: number; ResultWithoutFilter?: number } }>(
        base + "/invoices?" + qs.toString(), headers, fetchImpl, "GET invoices");
      const items = Array.isArray(json.Collection) ? json.Collection : [];
      list.push(...items);
      if (items.length < PAGE_SIZE) break;
    }

    const contactCache = new Map<string, DineroContact | undefined>();
    const results: NormalizedOrder[] = [];
    for (const summary of list) {
      const guid = trim(summary.Guid);
      if (!guid) {
        results.push(normalizeDineroInvoice(summary, tenant));
        continue;
      }
      const inv = { ...summary, ...(await getJson<DineroInvoice>(base + "/invoices/" + encodeURIComponent(guid), headers, fetchImpl, "GET invoice")) };
      let contact: DineroContact | undefined;
      const cg = trim(inv.ContactGuid);
      if (cg) {
        if (!contactCache.has(cg)) {
          const res = await fetchImpl(base + "/contacts/" + encodeURIComponent(cg), { method: "GET", headers });
          contactCache.set(cg, res.ok ? ((await res.json()) as DineroContact) : undefined);
        }
        contact = contactCache.get(cg);
      }
      results.push(normalizeDineroInvoice(inv, tenant, contact));
    }
    return results;
  },

  async writeBackTracking(tenant, order, stored, fetchImpl) {
    const meta = order.metadata ?? {};
    const guid = trim(meta.guid) || order.orderId;
    if (!guid) return false;
    const orgId = requireOrganizationId(tenant);
    const base = dineroBaseUrl(tenant.credentials.baseUrl) + "/" + encodeURIComponent(orgId);
    const headers = await buildDineroHeaders(tenant, fetchImpl);

    // Re-read the invoice so the PUT carries the full current body and latest Timestamp (optimistic concurrency).
    const current = await getJson<DineroInvoice>(base + "/invoices/" + encodeURIComponent(guid), headers, fetchImpl, "GET invoice");
    const stamp = "EMA Tracking: " + stored.trackingNumber + (stored.trackingUrl ? " (" + stored.trackingUrl + ")" : "");
    const existing = trim(current.Comment);
    const body: DineroInvoice = {
      ...current,
      Comment: existing ? existing + "\n" + stamp : stamp,
      Timestamp: trim(current.Timestamp) || trim(meta.timestamp),
    };
    const res = await fetchImpl(base + "/invoices/" + encodeURIComponent(guid), {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
    return res.ok;
  },
};
