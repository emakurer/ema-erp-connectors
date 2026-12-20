import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ErpPlatformId } from "./payload.js";

export interface TenantConfig {
  id: string;
  name: string;
  platform: ErpPlatformId;
  emaApiKey: string;
  emaBaseUrl?: string;
  shippingMethodId?: string;
  shippingMethodName?: string;
  cutoff?: string;
  goodsBlockKeywords?: string[];
  /** ERP-specific credentials (appSecretToken, agreementGrantToken, username, password, accessToken, companyId, baseUrl, source, etc.) */
  credentials: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface StoredOrder {
  key: string;
  tenantId: string;
  platform: ErpPlatformId;
  orderId: string;
  orderReference: string;
  parcelId: string;
  trackingNumber: string;
  trackingUrl: string | null;
  status: string;
  writtenBack: boolean;
  createdAt: string;
}

export interface TenantStore {
  get(tenantId: string): TenantConfig | undefined;
  list(): TenantConfig[];
  upsert(tenant: Omit<TenantConfig, "createdAt" | "updatedAt">): TenantConfig;
  delete(tenantId: string): boolean;
}

export interface OrderStore {
  get(key: string): StoredOrder | undefined;
  listByTenant(tenantId: string): StoredOrder[];
  put(order: StoredOrder): void;
}

interface EncryptedEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  data: string;
}

function parseKey(hexKey?: string): Buffer | null {
  if (!hexKey || !hexKey.trim()) return null;
  const buf = Buffer.from(hexKey.trim(), "hex");
  if (buf.length !== 32) {
    throw new Error("TENANT_ENCRYPTION_KEY must be a 64-char hex string (32 bytes)");
  }
  return buf;
}

function encryptText(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const env: EncryptedEnvelope = {
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: encrypted.toString("base64"),
  };
  return JSON.stringify(env);
}

function decryptText(raw: string, key: Buffer): string {
  const env = JSON.parse(raw) as EncryptedEnvelope;
  if (env.v !== 1 || env.alg !== "aes-256-gcm") {
    throw new Error("Unsupported encrypted store envelope");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
  decipher.setAuthTag(Buffer.from(env.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(env.data, "base64")), decipher.final()]).toString("utf8");
}

function loadJsonFile<T>(filePath: string | null, encKey: Buffer | null, fallback: T): T {
  if (!filePath || !existsSync(filePath)) return fallback;
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return fallback;
  const text = encKey ? decryptText(raw, encKey) : raw;
  return JSON.parse(text) as T;
}

function saveJsonFile(filePath: string | null, encKey: Buffer | null, data: unknown): void {
  if (!filePath) return;
  mkdirSync(dirname(filePath), { recursive: true });
  const json = JSON.stringify(data, null, 2);
  writeFileSync(filePath, encKey ? encryptText(json, encKey) : json, "utf8");
}

export function createJsonTenantStore(filePath: string | null, encryptionKeyHex?: string): TenantStore {
  const encKey = parseKey(encryptionKeyHex);
  const map = new Map<string, TenantConfig>(
    Object.entries(loadJsonFile<Record<string, TenantConfig>>(filePath, encKey, {})),
  );

  function persist() {
    saveJsonFile(filePath, encKey, Object.fromEntries(map.entries()));
  }

  return {
    get(id) {
      return map.get(id);
    },
    list() {
      return [...map.values()];
    },
    upsert(input) {
      const now = new Date().toISOString();
      const existing = map.get(input.id);
      const record: TenantConfig = {
        ...input,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      map.set(input.id, record);
      persist();
      return record;
    },
    delete(id) {
      const deleted = map.delete(id);
      if (deleted) persist();
      return deleted;
    },
  };
}

export function createJsonOrderStore(filePath: string | null): OrderStore {
  const map = new Map<string, StoredOrder>(
    Object.entries(loadJsonFile<Record<string, StoredOrder>>(filePath, null, {})),
  );

  function persist() {
    saveJsonFile(filePath, null, Object.fromEntries(map.entries()));
  }

  return {
    get(key) {
      return map.get(key);
    },
    listByTenant(tenantId) {
      return [...map.values()].filter((o) => o.tenantId === tenantId);
    },
    put(order) {
      map.set(order.key, order);
      persist();
    },
  };
}
