import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createJsonTenantStore,
  deliverySentence,
  isEveningPostcode,
  orderHasBlockedGoods,
  weightIsAllowed,
} from "../src/core/index.js";

describe("Core EMA rules", () => {
  it("validates Zealand road-connected postal codes including Møn/Bogø and rejects Bornholm/ferry islands/Jylland", () => {
    expect(isEveningPostcode("DK", "2100")).toBe(true); // København Ø
    expect(isEveningPostcode("Danmark", "4000")).toBe(true); // Roskilde
    expect(isEveningPostcode("DK", "4780")).toBe(true); // Stege (Møn)
    expect(isEveningPostcode("DK", "4793")).toBe(true); // Bogø By
    expect(isEveningPostcode("DK", "3700")).toBe(false); // Bornholm
    expect(isEveningPostcode("DK", "4244")).toBe(false); // Agersø (ferry)
    expect(isEveningPostcode("DK", "4305")).toBe(false); // Orø (ferry)
    expect(isEveningPostcode("DK", "4800")).toBe(false); // Nykøbing F (Falster)
    expect(isEveningPostcode("DK", "5000")).toBe(false); // Odense (Fyn)
    expect(isEveningPostcode("DK", "8000")).toBe(false); // Aarhus (Jylland)
    expect(isEveningPostcode("SE", "2100")).toBe(false);
  });

  it("computes Danish evening cut-off sentences in Europe/Copenhagen", () => {
    // Wednesday 2026-12-16 10:00 UTC = 11:00 CET (before 16:00)
    expect(deliverySentence("16:00", new Date("2026-12-16T10:00:00Z"), "da")).toBe(
      "Levering i aften kl. 18:15–22:30.",
    );
    // Friday 2026-12-18 16:30 UTC = 17:30 CET (after 16:00 -> Monday)
    expect(deliverySentence("16:00", new Date("2026-12-18T16:30:00Z"), "da")).toBe(
      "Levering mandag aften kl. 18:15–22:30.",
    );
  });

  it("enforces dry-parcel and <=11 kg rules", () => {
    expect(orderHasBlockedGoods({ titles: ["Keramik vase", "Kaffebønner"] })).toBe(false);
    expect(orderHasBlockedGoods({ titles: ["Frostvarer - Laks"] })).toBe(true);
    expect(orderHasBlockedGoods({ comments: ["Skal sendes på køl"] })).toBe(true);
    expect(weightIsAllowed(11)).toBe(true);
    expect(weightIsAllowed(11.1)).toBe(false);
  });

  it("encrypts and decrypts multi-tenant credentials at rest with AES-256-GCM", () => {
    const dir = mkdtempSync(join(tmpdir(), "ema-erp-store-"));
    const filePath = join(dir, "tenants.json");
    const encKey = randomBytes(32).toString("hex");
    try {
      const store1 = createJsonTenantStore(filePath, encKey);
      store1.upsert({
        id: "t1",
        name: "Test ApS",
        platform: "economic",
        emaApiKey: "ema_secret_123",
        credentials: { appSecretToken: "app_sec", agreementGrantToken: "grant_tok" },
      });

      const raw = readFileSync(filePath, "utf8");
      expect(raw).not.toContain("ema_secret_123");
      expect(raw).not.toContain("grant_tok");
      expect(raw).toContain('"alg":"aes-256-gcm"');

      const store2 = createJsonTenantStore(filePath, encKey);
      const loaded = store2.get("t1");
      expect(loaded?.emaApiKey).toBe("ema_secret_123");
      expect(loaded?.credentials.agreementGrantToken).toBe("grant_tok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
