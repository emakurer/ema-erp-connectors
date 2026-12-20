import { MAX_WEIGHT_KG } from "./goods.js";

export const SERVICE_TYPE = "SAME_DAY_EVENING";
export const SOURCE = "api_v1";
export const SERVICE_NAME = "EMA Kurer – levering i aften";

export type ErpPlatformId = "economic" | "uniconta" | "dinero" | "billy";

export interface EmaShipmentInput {
  orderReference: string;
  recipientName: string;
  recipientPhone?: string;
  recipientEmail?: string;
  recipientCompany?: string;
  careOf?: string;
  deliveryAddress: string;
  deliveryAddress2?: string;
  deliveryCity: string;
  deliveryPostal: string;
  serviceType: typeof SERVICE_TYPE;
  source: typeof SOURCE;
  weightKg?: number;
}

export interface NormalizedOrder {
  platform: ErpPlatformId;
  orderId: string;
  orderReference: string;
  shippingMethodId: string;
  shippingMethodName: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  recipientCompany: string;
  careOf?: string;
  deliveryAddress: string;
  deliveryAddress2: string;
  deliveryCity: string;
  deliveryPostal: string;
  country: string;
  weightKg: number | null;
  titles: string[];
  tags: string[];
  comments: string[];
  cancelled: boolean;
  incomplete: boolean;
  alreadyTracked?: boolean;
  metadata?: Record<string, unknown>;
}

export function trim(value: unknown): string {
  return String(value ?? "").trim();
}

export function joinName(first: unknown, last: unknown, fallback = ""): string {
  const name = `${trim(first)} ${trim(last)}`.trim();
  return name || fallback;
}

export function matchesShippingMethod(
  order: Pick<NormalizedOrder, "shippingMethodId" | "shippingMethodName">,
  configuredId = "",
  configuredName = "",
): boolean {
  const id = trim(configuredId);
  const name = trim(configuredName).toLowerCase();
  const orderId = trim(order.shippingMethodId);
  const orderName = trim(order.shippingMethodName).toLowerCase();
  if (id && orderId && id === orderId) return true;
  if (name && orderName && (orderName === name || orderName.includes(name))) return true;
  if (!id && !name) {
    return orderName.includes("ema kurer") || orderName.includes("ema-kurer") || orderName === "ema";
  }
  return false;
}

export function shipmentPayload(order: NormalizedOrder): EmaShipmentInput | null {
  const name = trim(order.recipientName);
  const street = trim(order.deliveryAddress);
  const postal = trim(order.deliveryPostal);
  const reference = trim(order.orderReference);
  if (!name || !street || !postal || !reference) return null;

  const payload: EmaShipmentInput = {
    orderReference: reference,
    recipientName: name,
    deliveryAddress: street,
    deliveryCity: trim(order.deliveryCity),
    deliveryPostal: postal,
    serviceType: SERVICE_TYPE,
    source: SOURCE,
  };
  if (trim(order.deliveryAddress2)) payload.deliveryAddress2 = trim(order.deliveryAddress2);
  if (trim(order.careOf)) payload.careOf = trim(order.careOf);
  if (trim(order.recipientPhone)) payload.recipientPhone = trim(order.recipientPhone);
  if (trim(order.recipientEmail)) payload.recipientEmail = trim(order.recipientEmail);
  if (trim(order.recipientCompany)) payload.recipientCompany = trim(order.recipientCompany);
  if (typeof order.weightKg === "number" && order.weightKg > 0 && order.weightKg <= MAX_WEIGHT_KG) {
    payload.weightKg = Math.round(order.weightKg * 1000) / 1000;
  }
  return payload;
}

export function orderKey(tenantId: string, platform: ErpPlatformId, orderId: string): string {
  return `${trim(tenantId)}:${platform}:${trim(orderId)}`;
}
