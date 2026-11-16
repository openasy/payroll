// Time: the hours Payroll pays. Time has published no API for this yet; this module is the one place that knows the
// call, so Time can match it (README, "What Payroll calls in Time").
//
//   GET {time.url}/api/v1/payroll?month=YYYY-MM
//   Authorization: Bearer <a Time token with the viewer role>
//
//   200 {
//     "month": "2026-11",
//     "people": [
//       {
//         "email": "ali@example.com",       // the person's work email, as in HR
//         "employeeId": "1042",             // HR's employee number, or null
//         "hours": 172.5,                   // approved hours worked in the month
//         "overtime": [                     // approved hours over the schedule, by kind
//           { "kind": "overtime", "hours": 6.5 },
//           { "kind": "holiday", "hours": 8 }
//         ],
//         "pendingHours": 4                 // hours still waiting for approval, not paid (optional)
//       }
//     ]
//   }
//
// Hours are decimal numbers with up to two decimals. Only approved time is sent. A kind is one Payroll's file names under
// pay.overtime (overtime, extra, holiday by default); hours of a kind the file does not name are shown on the run to fix
// and not paid. People are matched to HR by employeeId first, then by email.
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
}

/** Hours as Time writes them, in hundredths; null when it is not a number of hours. */
const hundredths = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000 ? Math.round(v * 100) : null);

/** One person's month as Time answers it, or null when it names nobody. */
export function readTimeHours(v: unknown): TimeHours | null {
  const p = obj(v);
  const email = mail(p?.email);
  const employeeId = str(p?.employeeId, 40);
  if (!p || (!email && !employeeId)) return null;
  const overtime = Array.isArray(p.overtime)
    ? p.overtime.flatMap((x) => {
        const o = obj(x);
        const kind = str(o?.kind, 32)?.toLowerCase();
        const hours = hundredths(o?.hours);
        return kind && hours ? [{ kind, hours }] : [];
      })
    : [];
  return { email, employeeId, hours: hundredths(p.hours) ?? 0, overtime, pending: hundredths(p.pendingHours) ?? 0 };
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
  };
}
