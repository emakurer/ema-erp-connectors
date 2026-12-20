/**
 * EMA Kurer evening delivery is for standard dry parcels only (max 11 kg).
 * Chilled, frozen and temperature-controlled goods are refused.
 */

export const MAX_WEIGHT_KG = 11;

const DEFAULT_BLOCKED = [
  "køl", "koel", "kølevar", "frost", "frossen", "frozen",
  "chilled", "refrigerat", "cold chain", "kølekæde",
  "temperatur", "fresh food", "fersk",
];

export function blockedGoodsKeywords(extra: string[] = []): string[] {
  return [...DEFAULT_BLOCKED, ...extra.map((i) => i.trim().toLowerCase()).filter(Boolean)];
}

export function textLooksTemperatureControlled(text: unknown, keywords: string[] = DEFAULT_BLOCKED): boolean {
  const value = String(text ?? "").toLowerCase();
  if (!value) return false;
  return keywords.some((kw) => value.includes(kw));
}

export function orderHasBlockedGoods(
  fields: { titles?: unknown[]; tags?: unknown[]; comments?: unknown[]; shippingTitle?: unknown },
  keywords: string[] = DEFAULT_BLOCKED,
): boolean {
  const haystack = [
    fields.shippingTitle,
    ...(fields.titles ?? []),
    ...(fields.tags ?? []),
    ...(fields.comments ?? []),
  ];
  return haystack.some((item) => textLooksTemperatureControlled(item, keywords));
}

export function weightIsAllowed(weightKg: unknown): boolean {
  if (weightKg === null || weightKg === undefined || weightKg === "") return true;
  const weight = Number(weightKg);
  if (!Number.isFinite(weight) || weight <= 0) return true;
  return weight <= MAX_WEIGHT_KG;
}
