import { matchesShippingMethod, trim, type NormalizedOrder, type StoredOrder, type TenantConfig } from "../core/index.js";
import type { ErpAdapter } from "./types.js";

export const DEFAULT_UNICONTA_BASE_URL = "https://odata.uniconta.com/odata";

export interface UnicontaOrderLine {
  Text?: string;
  Item?: string;
  ItemName?: string;
  Qty?: number;
  Weight?: number;
}

export interface UnicontaDebtorOrder {
  RowId?: number;
  OrderNumber?: number;
  Account?: string;
  AccountName?: string;
  Name?: string;
  Address1?: string;
  Address2?: string;
  Address3?: string;
  ZipCode?: string;
  City?: string;
  Country?: string;
  Phone?: string;
  ContactEmail?: string;
  DeliveryName?: string;
  DeliveryAddress1?: string;
  DeliveryAddress2?: string;
  DeliveryAddress3?: string;
  DeliveryZipCode?: string;
  DeliveryCity?: string;
  DeliveryCountry?: string;
  DeliveryPhone?: string;
  DeliveryContactEmail?: string;
  DeliveryContactPerson?: string;
  Shipment?: string;
  DeliveryTerm?: string;
  YourRef?: string;
  Remark?: string;
  Weight?: number;
  Blocked?: boolean;
  Deleted?: boolean;
  Lines?: UnicontaOrderLine[];
  OrderLines?: UnicontaOrderLine[];
  [key: string]: unknown;
}

export function unicontaBaseUrl(raw?: string): string {
  const cleaned = trim(raw).replace(/\/$/, "");
  return cleaned || DEFAULT_UNICONTA_BASE_URL;
}

export function buildUnicontaAuthHeaders(tenant: TenantConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const companyId = trim(tenant.credentials.companyId);
  if (companyId) {
    headers.CompanyId = companyId;
  }

  const accessToken = trim(tenant.credentials.accessToken);
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
    return headers;
  }

  const username = trim(tenant.credentials.username);
  const password = trim(tenant.credentials.password);
  if (username || password) {
    const useCompanyPrefix = tenant.credentials.basicCompanyPrefix === "true" && companyId && !username.includes("/");
    const effectiveUser = useCompanyPrefix ? `${companyId}/${username}` : username;
    headers.Authorization = `Basic ${Buffer.from(`${effectiveUser}:${password}`, "utf8").toString("base64")}`;
  }

  return headers;
}

function hasExistingTrackingMarker(row: UnicontaDebtorOrder, trackingField?: string): boolean {
  const customVal = trackingField ? trim(row[trackingField]) : "";
  if (customVal && /EMA/i.test(customVal)) return true;
  const fields = [row.YourRef, row.Remark];
  return fields.some((f) => /\bEMA(?:\s+Tracking)?:\s*[A-Z0-9-]+/i.test(trim(f)));
}

function detectUnicontaShipping(row: UnicontaDebtorOrder, tenant: TenantConfig): { id: string; name: string } {
  const candidates = [
    trim(row.Shipment),
    trim(row.DeliveryTerm),
    trim(row.YourRef),
    trim(row.Remark),
  ].filter(Boolean);

  for (const name of candidates) {
    if (matchesShippingMethod({ shippingMethodId: name, shippingMethodName: name }, tenant.shippingMethodId, tenant.shippingMethodName)) {
      return { id: name, name };
    }
  }

  return { id: trim(row.Shipment), name: trim(row.Shipment || row.DeliveryTerm) };
}

function computeUnicontaWeight(row: UnicontaDebtorOrder, lines: UnicontaOrderLine[]): number | null {
  if (typeof row.Weight === "number" && Number.isFinite(row.Weight) && row.Weight > 0) {
    return row.Weight;
  }
  let total = 0;
  let hasAny = false;
  for (const line of lines) {
    if (typeof line.Weight === "number" && Number.isFinite(line.Weight) && line.Weight > 0) {
      const qty = typeof line.Qty === "number" && line.Qty > 0 ? line.Qty : 1;
      total += line.Weight * qty;
      hasAny = true;
    }
  }
  return hasAny ? Math.round(total * 1000) / 1000 : null;
}

export function normalizeUnicontaOrder(
  row: UnicontaDebtorOrder,
  tenant: TenantConfig,
  extraLines?: UnicontaOrderLine[],
): NormalizedOrder {
  const idNum = row.OrderNumber ?? row.RowId;
  const idStr = idNum !== undefined && idNum !== null ? String(idNum) : "";
  const refPrefix = trim(tenant.credentials.referencePrefix) || "UNI";
  const lines = extraLines ?? row.Lines ?? row.OrderLines ?? [];

  const deliveryContact = trim(row.DeliveryContactPerson);
  const deliveryName = trim(row.DeliveryName);
  const accountName = trim(row.AccountName || row.Name);

  const recipientName = deliveryContact || deliveryName || accountName;
  const recipientCompany =
    deliveryContact && (deliveryName || accountName)
      ? deliveryName || accountName
      : deliveryName && accountName && deliveryName !== accountName
        ? accountName
        : "";

  const address1 = trim(row.DeliveryAddress1 || row.Address1);
  const address2Parts = [
    trim(row.DeliveryAddress2 || row.Address2),
    trim(row.DeliveryAddress3 || row.Address3),
  ].filter(Boolean);

  const shipping = detectUnicontaShipping(row, tenant);
  const titles = lines.map((l) => trim(l.Text || l.ItemName || l.Item)).filter(Boolean);
  const comments = [trim(row.Remark), trim(row.YourRef), trim(row.DeliveryTerm)].filter(Boolean);
  const trackingField = trim(tenant.credentials.trackingField);

  return {
    platform: "uniconta",
    orderId: idStr,
    orderReference: idStr ? `${refPrefix}-${idStr}` : "",
    shippingMethodId: shipping.id,
    shippingMethodName: shipping.name,
    recipientName,
    recipientPhone: trim(row.DeliveryPhone || row.Phone),
    recipientEmail: trim(row.DeliveryContactEmail || row.ContactEmail),
    recipientCompany,
    deliveryAddress: address1,
    deliveryAddress2: address2Parts.join(", "),
    deliveryCity: trim(row.DeliveryCity || row.City),
    deliveryPostal: trim(row.DeliveryZipCode || row.ZipCode),
    country: trim(row.DeliveryCountry || row.Country) || "DK",
    weightKg: computeUnicontaWeight(row, lines),
    titles,
    tags: [],
    comments,
    cancelled: row.Blocked === true || row.Deleted === true,
    incomplete: !idStr,
    alreadyTracked: hasExistingTrackingMarker(row, trackingField || undefined),
    metadata: {
      rowId: row.RowId,
      orderNumber: row.OrderNumber,
      existingRemark: trim(row.Remark),
      existingYourRef: trim(row.YourRef),
      existingShipment: trim(row.Shipment),
    },
  };
}

export const unicontaAdapter: ErpAdapter = {
  id: "uniconta",
  displayName: "Uniconta",

  async fetchPendingOrders(tenant: TenantConfig, fetchImpl: typeof fetch): Promise<NormalizedOrder[]> {
    const baseUrl = unicontaBaseUrl(tenant.credentials.baseUrl);
    const headers = buildUnicontaAuthHeaders(tenant);
    const filter = trim(tenant.credentials.odataFilter);
    const qs = filter ? `?$filter=${encodeURIComponent(filter)}` : "";

    const res = await fetchImpl(`${baseUrl}/DebtorOrderClient${qs}`, { method: "GET", headers });
    if (!res.ok) {
      throw new Error(`Uniconta GET DebtorOrderClient failed with HTTP ${res.status}`);
    }

    const payload = (await res.json()) as { value?: UnicontaDebtorOrder[] } | UnicontaDebtorOrder[];
    const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.value) ? payload.value : [];

    const fetchLines = tenant.credentials.fetchOrderLines === "true";
    const results: NormalizedOrder[] = [];

    for (const row of rows) {
      let extraLines: UnicontaOrderLine[] | undefined;
      if (fetchLines && !row.Lines && !row.OrderLines && row.OrderNumber !== undefined) {
        const lineQs = encodeURIComponent(`OrderNumber eq ${row.OrderNumber}`);
        const lineRes = await fetchImpl(`${baseUrl}/DebtorOrderLineClient?$filter=${lineQs}`, {
          method: "GET",
          headers,
        });
        if (lineRes.ok) {
          const linePayload = (await lineRes.json()) as { value?: UnicontaOrderLine[] } | UnicontaOrderLine[];
          extraLines = Array.isArray(linePayload)
            ? linePayload
            : Array.isArray(linePayload?.value)
              ? linePayload.value
              : [];
        }
      }
      results.push(normalizeUnicontaOrder(row, tenant, extraLines));
    }

    return results;
  },

  async writeBackTracking(
    tenant: TenantConfig,
    order: NormalizedOrder,
    stored: StoredOrder,
    fetchImpl: typeof fetch,
  ): Promise<boolean> {
    const meta = order.metadata ?? {};
    const keyId = meta.rowId ?? meta.orderNumber ?? order.orderId;
    if (keyId === undefined || keyId === null || String(keyId).trim() === "") return false;

    const baseUrl = unicontaBaseUrl(tenant.credentials.baseUrl);
    const headers = buildUnicontaAuthHeaders(tenant);

    const existingRemark = typeof meta.existingRemark === "string" ? meta.existingRemark : "";
    const existingYourRef = typeof meta.existingYourRef === "string" ? meta.existingYourRef : "";
    const existingShipment = typeof meta.existingShipment === "string" ? meta.existingShipment : "";

    const trackingStamp = `EMA Tracking: ${stored.trackingNumber}${stored.trackingUrl ? ` (${stored.trackingUrl})` : ""}`;
    const nextRemark = existingRemark ? `${existingRemark} | ${trackingStamp}` : trackingStamp;
    const nextYourRef =
      tenant.credentials.preserveYourRef === "true" && existingYourRef
        ? `${existingYourRef} | EMA: ${stored.trackingNumber}`
        : `EMA: ${stored.trackingNumber}`;

    const patchBody: Record<string, unknown> = {
      YourRef: nextYourRef,
      Remark: nextRemark,
      Shipment: existingShipment || "EMA Kurer",
    };

    const customField = trim(tenant.credentials.trackingField);
    if (customField) {
      patchBody[customField] = stored.trackingNumber;
    }

    const res = await fetchImpl(`${baseUrl}/DebtorOrderClient(${encodeURIComponent(String(keyId))})`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(patchBody),
    });
    return res.ok;
  },
};
