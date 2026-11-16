// Time: the hours Payroll pays, and locking the month Payroll approved. Calls as in Time's openapi.json (the copy in
// siblings.json):
//
//   GET  {time.url}/api/v1/payroll?month=YYYY-MM        a Time token with the viewer role reads
//   POST {time.url}/api/v1/payroll/{month}/lock         and with the editor role also locks the month
//
// Time answers in whole minutes, approved time only: `minutes` worked (public holidays included), `overtime` of the weeks
// that end in the month, `holiday` (of minutes, those on public holidays) and `pending` (in weeks not approved yet).
// Payroll pays them as hours: overtime under the kind "overtime" and holiday work under "holiday", the rates of those
// kinds under pay.overtime in Payroll's file. People are matched to HR by employeeId first, then by email.
import { callJson, LinkError, mail, obj, str } from "./links.ts";

export interface TimeHours {
  email: string | null;
  employeeId: string | null;
  /** Hours worked, in hundredths. */
  hours: number;
  /** Overtime by kind, in hundredths of an hour. */
  overtime: Array<{ kind: string; hours: number }>;
  /** Hours waiting for approval, in hundredths. */
  pending: number;
}

export interface TimeLink {
  month(month: string): Promise<TimeHours[]>;
  /** Locks the month in Time once Payroll has approved it, so its hours no longer change. */
  lock(month: string): Promise<void>;
}

/** Minutes as Time writes them, as hundredths of an hour; null when it is not a whole number of minutes. */
const hundredths = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 60_000 ? Math.round((v * 100) / 60) : null);

/** One person's month as Time answers it, or null when it names nobody. */
export function readTimeHours(v: unknown): TimeHours | null {
  const p = obj(v);
  const email = mail(p?.email);
  const employeeId = str(p?.employeeId, 40);
  if (!p || (!email && !employeeId)) return null;
  const overtime = (["overtime", "holiday"] as const).flatMap((kind) => {
    const hours = hundredths(p[kind]);
    return hours ? [{ kind, hours }] : [];
  });
  return { email, employeeId, hours: hundredths(p.minutes) ?? 0, overtime, pending: hundredths(p.pending) ?? 0 };
}

export function timeLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): TimeLink {
  const f = o.fetch ?? fetch;
  return {
    async month(month) {
      if (!o.token) throw new LinkError("The Time token is not set.", null, true);
      const body = obj(await callJson(f, `${o.url}/api/v1/payroll?month=${month}`, o.token, "Time"));
      if (!Array.isArray(body?.people)) throw new LinkError("Time's answer has no people list.");
      return body.people.flatMap((v) => readTimeHours(v) ?? []);
    },
    async lock(month) {
      if (!o.token) throw new LinkError("The Time token is not set.", null, true);
      await callJson(f, `${o.url}/api/v1/payroll/${month}/lock`, o.token, "Time", { method: "POST" });
    },
  };
}
