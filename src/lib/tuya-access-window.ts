/** Property time is always Manila, independent of the browser/server timezone. */
const MINUTE = 60_000;
export const DEFAULT_ACCESS_BUFFERS = { earlyMinutes: 180, lateMinutes: 180, cleaningMinutes: 60 };
export type AccessBuffers = typeof DEFAULT_ACCESS_BUFFERS;
export type StayWindowInput = { id: string; checkIn: string; checkOut: string; earlyMinutes?: number | null; lateMinutes?: number | null; unmanaged?: boolean };
export type AccessWindow = { start: Date; end: Date; standardStart: Date; standardEnd: Date; turnoverBefore: boolean; turnoverAfter: boolean; cleaningMinutes: number };
export type AccessPlan = { ok: true; window: AccessWindow } | { ok: false; reason: string };

export function parsePropertyTime(value: string): string {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(value.trim());
  if (!m) throw new Error("Invalid property check-in or checkout time");
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59 || (m[3] ? hour < 1 || hour > 12 : hour > 23)) throw new Error("Invalid property time");
  if (m[3]) hour = hour % 12 + (m[3].toUpperCase() === "PM" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
function at(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid stay date");
  const instant = new Date(`${date}T${parsePropertyTime(time)}:00+08:00`);
  if (!Number.isFinite(instant.getTime())) throw new Error("Invalid stay date");
  return instant;
}
export function validateBuffer(value: unknown, maximum = 720): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > maximum) {
    throw new Error("Access buffers must be whole minutes within the allowed range.");
  }
  return value;
}

type OverrideSide = "early" | "late";
const DAY_MINUTES = 24 * 60;
function clockMinutes(value: string) {
  const [hours, minutes] = parsePropertyTime(value).split(":").map(Number);
  return hours * 60 + minutes;
}

/** Convert the selected Manila wall-clock time into the existing offset.
 * Only the preceding/following 12 hours are supported, including midnight. */
export function accessOverrideMinutes(time: string | null, standardTime: string, side: OverrideSide): number | null {
  if (time === null || time === "") return null;
  if (typeof time !== "string" || !/^\d{2}:\d{2}$/.test(time)) throw new Error("Select a valid Manila time.");
  const standard = clockMinutes(standardTime), chosen = clockMinutes(time);
  const delta = side === "early" ? standard - chosen : chosen - standard;
  return validateBuffer((delta + DAY_MINUTES) % DAY_MINUTES);
}

export function accessOverrideTime(minutes: number | null | undefined, standardTime: string, side: OverrideSide): string {
  if (minutes == null) return "";
  const value = (clockMinutes(standardTime) + (side === "early" ? -1 : 1) * validateBuffer(minutes) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(value / 60)).padStart(2,"0")}:${String(value % 60).padStart(2,"0")}`;
}

export function accessOverrideDay(time: string, standardTime: string, side: OverrideSide): string {
  const minutes = accessOverrideMinutes(time, standardTime, side);
  if (minutes === null) return "";
  const absolute = clockMinutes(standardTime) + (side === "early" ? -1 : 1) * minutes;
  return absolute < 0 ? "Previous day" : absolute >= DAY_MINUTES ? "Following day" : "";
}

/** The editor displays the actual configured Manila time even when its
 * underlying mode remains automatic. Only a deliberate edit becomes fixed. */
export type AccessTimeDraft = {time:string;automatic:boolean};
export function effectiveAccessTime(iso:string|null|undefined,standardTime:string):string {
  if(iso){const instant=new Date(iso);if(Number.isFinite(+instant))return new Date(+instant+8*60*60_000).toISOString().slice(11,16);}
  return parsePropertyTime(standardTime);
}
export function accessTimeDraft(actual:string|null|undefined,minutes:number|null|undefined,standardTime:string,side:OverrideSide):AccessTimeDraft {
  return {time:minutes==null?effectiveAccessTime(actual,standardTime):accessOverrideTime(minutes,standardTime,side),automatic:minutes==null};
}
export function timeDraftOverride(draft:AccessTimeDraft,standardTime:string,side:OverrideSide):string|null {
  if(draft.automatic)return null;
  if(!draft.time)throw Error("Choose a time or use automatic timing.");
  accessOverrideMinutes(draft.time,standardTime,side);return draft.time;
}
/** A same-day adjacent stay cancels the default buffer on that side. Explicit
 * overrides are allowed only if every neighboring guest gets a cleaning gap.
 * Unmanaged / calendar-only neighbors don't have a known code expiry: no
 * explicit buffer toward those neighbors is permitted. Blocked maintenance
 * dates are represented as unmanaged neighbors too. */
export function planAccessWindows(
  stays: StayWindowInput[], checkInTime: string, checkOutTime: string,
  buffers: AccessBuffers, calendarHealthy = true,
): Map<string, AccessPlan> {
  const plans = new Map<string, AccessPlan>();
  const windows = new Map<string, AccessWindow>();
  validateBuffer(buffers.earlyMinutes); validateBuffer(buffers.lateMinutes); validateBuffer(buffers.cleaningMinutes);
  const ordered = [...stays].sort((a, b) => a.checkIn.localeCompare(b.checkIn));
  for (const s of ordered) {
    const before = ordered.filter((o) => o.id !== s.id && o.checkOut === s.checkIn);
    const after = ordered.filter((o) => o.id !== s.id && o.checkIn === s.checkOut);
    const overlap = ordered.some((o) => o.id !== s.id && o.checkIn < s.checkOut && s.checkIn < o.checkOut);
    if (overlap) { plans.set(s.id, { ok: false, reason: "Overlapping reservation or blocked dates; review access manually." }); continue; }
    const standardStart = at(s.checkIn, checkInTime), standardEnd = at(s.checkOut, checkOutTime);
    const early = s.unmanaged ? 0 : s.earlyMinutes ?? (calendarHealthy && !before.length ? buffers.earlyMinutes : 0);
    const late = s.unmanaged ? 0 : s.lateMinutes ?? (calendarHealthy && !after.length ? buffers.lateMinutes : 0);
    validateBuffer(early); validateBuffer(late);
    if ((!calendarHealthy && (early || late)) || (early && before.some(o => o.unmanaged)) || (late && after.some(o => o.unmanaged))) {
      plans.set(s.id, { ok: false, reason: "Adjacent access is unverified or the calendar is unavailable; approve in the lock app first." }); continue;
    }
    const window = {
      start: new Date(standardStart.getTime() - early * MINUTE), end: new Date(standardEnd.getTime() + late * MINUTE),
      standardStart, standardEnd, turnoverBefore: before.length > 0, turnoverAfter: after.length > 0, cleaningMinutes: buffers.cleaningMinutes,
    };
    if (window.end <= window.start) { plans.set(s.id, { ok: false, reason: "Invalid access window." }); continue; }
    windows.set(s.id, window);
    plans.set(s.id, { ok: true, window });
  }
  for (let i = 0; i < ordered.length; i++) {
    for (let j = i + 1; j < ordered.length; j++) {
      const a = ordered[i], b = ordered[j];
      const aw = windows.get(a.id), bw = windows.get(b.id);
      if (!aw || !bw) {
        // A conflicting neighbor must not silently become an ignored gap.
        if (a.checkOut === b.checkIn) {
          if (aw) plans.set(a.id, { ok: false, reason: "Adjacent access window requires review." });
          if (bw) plans.set(b.id, { ok: false, reason: "Adjacent access window requires review." });
        }
        continue;
      }
      if (bw.start.getTime() - aw.end.getTime() < buffers.cleaningMinutes * MINUTE) {
        const reason = "Guest access overlaps or leaves too little turnover time.";
        plans.set(a.id, { ok: false, reason }); plans.set(b.id, { ok: false, reason });
      }
    }
  }
  return plans;
}
export function formatAccessTime(iso: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
