export const DEFAULT_CUTOFF = "16:00";

const WEEKDAY_DA = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
const WEEKDAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const CPH_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hour12: false,
});

const SHORT_TO_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

export function normalizeCutoff(raw: unknown): string {
  const match = String(raw ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return DEFAULT_CUTOFF;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return DEFAULT_CUTOFF;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function copenhagenParts(date: Date): {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  weekday: number;
} {
  const parts = CPH_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    weekday: SHORT_TO_INDEX[get("weekday")] ?? 1,
  };
}

export function isWeekday(now: Date): boolean {
  const wd = copenhagenParts(now).weekday;
  return wd >= 1 && wd <= 5;
}

export function isBeforeCutoff(cutoff: unknown, now: Date): boolean {
  const limit = normalizeCutoff(cutoff);
  const [hour, minute] = limit.split(":").map(Number);
  const local = copenhagenParts(now);
  return local.hour * 60 + local.minute < hour * 60 + minute;
}

export function deliveryDay(cutoff: unknown, now: Date): {
  year: string;
  month: string;
  day: string;
  weekday: number;
} {
  const local = copenhagenParts(now);
  let cursor = new Date(Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day), 12, 0, 0));
  const sameDay = isWeekday(now) && isBeforeCutoff(cutoff, now);
  if (!sameDay) {
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    while (!isWeekday(cursor)) {
      cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    }
  }
  const promised = copenhagenParts(cursor);
  return { year: promised.year, month: promised.month, day: promised.day, weekday: promised.weekday };
}

export function deliverySentence(cutoff: unknown, now: Date, lang: "da" | "en" = "da"): string {
  const local = copenhagenParts(now);
  const promised = deliveryDay(cutoff, now);
  const sameDay = promised.year === local.year && promised.month === local.month && promised.day === local.day;
  if (sameDay) {
    return lang === "en" ? "Evening delivery 18:15–22:30." : "Levering i aften kl. 18:15–22:30.";
  }
  return lang === "en"
    ? `Delivery ${WEEKDAY_EN[promised.weekday]} evening 18:15–22:30.`
    : `Levering ${WEEKDAY_DA[promised.weekday]} aften kl. 18:15–22:30.`;
}
