/**
 * Zealand evening-delivery coverage.
 * Matches EMA-OS and e-commerce connector rules:
 * Road-connected Sjælland including Møn and Bogø (1000–3699, 4000–4799).
 * Bornholm (3700–3799), ferry islands without a bridge (4244, 4245, 4305, 4592),
 * Lolland-Falster, Fyn and Jylland are excluded.
 */

const FERRY_ISLANDS = new Set([4244, 4245, 4305, 4592]);

export function normalizePostcode(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const input = String(raw).trim().toUpperCase().replace(/^DK[-\s]?/i, "").replace(/\s+/g, "");
  const match = input.match(/^(\d{4})$/);
  if (!match) return null;
  return Number.parseInt(match[1], 10);
}

export function isDenmark(country: unknown): boolean {
  const code = String(country ?? "").trim().toUpperCase();
  return code === "" || code === "DK" || code === "DNK" || code === "DENMARK" || code === "DANMARK";
}

export function isSjaelland(postcode: number): boolean {
  if (postcode >= 3700 && postcode <= 3799) return false;
  if (FERRY_ISLANDS.has(postcode)) return false;
  if (postcode >= 1000 && postcode <= 3699) return true;
  if (postcode >= 4000 && postcode <= 4799) return true;
  return false;
}

export function isEveningPostcode(country: unknown, postcode: unknown): boolean {
  if (!isDenmark(country)) return false;
  const zip = normalizePostcode(postcode);
  return zip !== null && isSjaelland(zip);
}
