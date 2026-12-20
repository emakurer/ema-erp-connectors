import { isEveningPostcode } from "./coverage.js";
import { createEmaClient, type EmaClient } from "./ema-client.js";
import { blockedGoodsKeywords, orderHasBlockedGoods, weightIsAllowed } from "./goods.js";
import { matchesShippingMethod, orderKey, shipmentPayload, type NormalizedOrder } from "./payload.js";
import type { OrderStore, StoredOrder, TenantConfig } from "./store.js";

export type IngestOutcome =
  | { status: "created" | "duplicate"; order: StoredOrder }
  | { status: "skipped"; reason: string }
  | { status: "error"; reason: string; httpStatus?: number };

export interface IngestDeps {
  orderStore: OrderStore;
  emaClient?: EmaClient;
  fetchImpl?: typeof fetch;
  writeBackTracking?: (order: NormalizedOrder, stored: StoredOrder) => Promise<boolean>;
}

export async function ingestOrder(
  tenant: TenantConfig,
  order: NormalizedOrder,
  deps: IngestDeps,
): Promise<IngestOutcome> {
  if (order.cancelled) return { status: "skipped", reason: "ORDER_CANCELLED" };
  if (order.incomplete) return { status: "skipped", reason: "ORDER_INCOMPLETE" };
  if (order.alreadyTracked) return { status: "skipped", reason: "ALREADY_TRACKED_IN_ERP" };

  if (!matchesShippingMethod(order, tenant.shippingMethodId, tenant.shippingMethodName)) {
    return { status: "skipped", reason: "SHIPPING_METHOD_MISMATCH" };
  }

  if (!isEveningPostcode(order.country, order.deliveryPostal)) {
    return { status: "skipped", reason: "OUTSIDE_ZEALAND_COVERAGE" };
  }

  const keywords = blockedGoodsKeywords(tenant.goodsBlockKeywords);
  if (
    orderHasBlockedGoods(
      {
        titles: order.titles,
        tags: order.tags,
        comments: order.comments,
        shippingTitle: order.shippingMethodName,
      },
      keywords,
    )
  ) {
    return { status: "skipped", reason: "TEMPERATURE_CONTROLLED_GOODS_BLOCKED" };
  }

  if (!weightIsAllowed(order.weightKg)) {
    return { status: "skipped", reason: "EXCEEDS_MAX_WEIGHT_11KG" };
  }

  const key = orderKey(tenant.id, order.platform, order.orderId);
  const existing = deps.orderStore.get(key);
  if (existing) {
    return { status: "duplicate", order: existing };
  }

  const payload = shipmentPayload(order);
  if (!payload) {
    return { status: "skipped", reason: "INCOMPLETE_ADDRESS_OR_RECIPIENT" };
  }

  const client =
    deps.emaClient ??
    createEmaClient({
      baseUrl: tenant.emaBaseUrl,
      apiKey: tenant.emaApiKey,
      fetchImpl: deps.fetchImpl,
    });

  const created = await client.createShipment(payload);
  if (!created.ok || !created.parcel) {
    return {
      status: "error",
      reason: created.error || "EMA_CREATE_SHIPMENT_FAILED",
      httpStatus: created.status,
    };
  }

  const stored: StoredOrder = {
    key,
    tenantId: tenant.id,
    platform: order.platform,
    orderId: order.orderId,
    orderReference: order.orderReference,
    parcelId: created.parcel.id,
    trackingNumber: created.parcel.trackingNumber,
    trackingUrl:
      created.parcel.trackingUrl ??
      `https://emakurer.dk/track?tn=${encodeURIComponent(created.parcel.trackingNumber)}`,
    status: created.parcel.status,
    writtenBack: false,
    createdAt: new Date().toISOString(),
  };

  if (deps.writeBackTracking) {
    try {
      stored.writtenBack = await deps.writeBackTracking(order, stored);
    } catch {
      stored.writtenBack = false;
    }
  }

  deps.orderStore.put(stored);
  return { status: created.duplicate ? "duplicate" : "created", order: stored };
}
