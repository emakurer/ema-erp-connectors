import { createHmac, timingSafeEqual } from "node:crypto";

export function signHmacSha256(payload: string, secret: string, encoding: "base64" | "hex" = "base64"): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest(encoding);
}

export function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyHmacSha256(
  payload: string,
  header: string | null | undefined,
  secret: string,
  encoding: "base64" | "hex" = "base64",
): boolean {
  if (!secret) return true;
  if (!header) return false;
  const normalized = header.replace(/^sha256=/i, "").trim();
  const expected = signHmacSha256(payload, secret, encoding);
  return timingSafeCompare(expected, normalized);
}

export function verifyBearerOrQueryToken(
  authHeader: string | null | undefined,
  queryToken: string | null | undefined,
  expected: string,
): boolean {
  if (!expected) return true;
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const provided = bearer || (queryToken ?? "").trim();
  if (!provided) return false;
  return timingSafeCompare(provided, expected);
}
