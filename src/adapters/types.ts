import type { ErpPlatformId, NormalizedOrder, StoredOrder, TenantConfig } from "../core/index.js";

export interface ErpAdapter {
  readonly id: ErpPlatformId;
  readonly displayName: string;
  fetchPendingOrders(tenant: TenantConfig, fetchImpl: typeof fetch): Promise<NormalizedOrder[]>;
  writeBackTracking(
    tenant: TenantConfig,
    order: NormalizedOrder,
    stored: StoredOrder,
    fetchImpl: typeof fetch,
  ): Promise<boolean>;
}
