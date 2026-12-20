import type { ErpPlatformId } from "../core/index.js";
import { economicAdapter } from "./economic.js";
import { unicontaAdapter } from "./uniconta.js";
import { dineroAdapter } from "./dinero.js";
import { billyAdapter } from "./billy.js";
import type { ErpAdapter } from "./types.js";

export type { ErpAdapter } from "./types.js";
export * from "./economic.js";
export * from "./uniconta.js";
export * from "./dinero.js";
export * from "./billy.js";

const ADAPTERS: Record<ErpPlatformId, ErpAdapter> = {
  economic: economicAdapter,
  uniconta: unicontaAdapter,
  dinero: dineroAdapter,
  billy: billyAdapter,
};

export function getAdapter(platform: string): ErpAdapter | undefined {
  return ADAPTERS[platform as ErpPlatformId];
}

export function listAdapters(): Array<{ id: ErpPlatformId; displayName: string }> {
  return Object.values(ADAPTERS).map((a) => ({
    id: a.id,
    displayName: a.displayName,
  }));
}
