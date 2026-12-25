// HR and Expenses, each behind a small interface so the tests can point it at a fake. Time is in time.ts.
//
// - HR: the month's people from GET /api/v1/payroll?month=YYYY-MM (hr/openapi.json, PayrollEmployee): everyone who
//   worked a day of the month, with their number, dates, department, current pay, IBAN, T.C. kimlik number, leave
//   days by type and whether each is paid, and the annual leave balance. HR logs each person's look. That answer names
//   a department by its id only; its name is read from GET /api/v1/departments.
// - Expenses: approved claims to pay back with pay, from GET /api/v1/payroll?month=YYYY-MM (expenses/openapi.json,
//   Payroll): the month's payroll batches, sent or paid, per person. Once a run is paid, Payroll marks each batch it
//   paid with POST /api/v1/batches/{id}/paid.
//
// Without HR, the file's `people` are used; without Expenses, nothing is paid back with pay.
import { iban as checkIban, parseAmount } from "./money.ts";
import { isDay } from "./store.ts";

export class LinkError extends Error {
  /** true when sending the same again gives the same answer: a refused body or token. */
  readonly permanent: boolean;
  readonly status: number | null;
  constructor(message: string, status: number | null = null, permanent = false) {
    super(message);
    this.status = status;
    this.permanent = permanent;
  }
}

export const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
export const str = (v: unknown, max = 200): string | null =>
  (typeof v === "string" || typeof v === "number") && String(v).trim() ? String(v).trim().slice(0, max) : null;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
export const mail = (v: unknown): string | null => {
  const s = str(v, 254);
  return s && EMAIL.test(s) ? s.toLowerCase() : null;
};

export async function callJson(
  f: typeof fetch,
  url: string,
  token: string | null,
  product: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, {
      method: init.method ?? "GET",
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        accept: "application/json",
        ...(init.body !== undefined && { "content-type": "application/json" }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
  } catch (err) {
    throw new LinkError(`${product} could not be reached: ${(err as Error).message}`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = str(obj(body)?.detail, 300);
    throw new LinkError(
      `${product} answered ${res.status}${detail ? `: ${detail}` : ""}`,
      res.status,
      res.status >= 400 && res.status < 500 && res.status !== 429,
    );
  }
  return body;
}

// ------------------------------------------------------------------ HR

export interface HrEmployee {
  id: string;
  number: string | null;
  name: string;
  email: string | null;
  start: string;
  end: string | null;
  department: string | null;
  departmentName: string | null;
  employmentType: string | null;
  nationalId: string | null;
  /** In kuruş; null when the caller does not read pay or none is set. */
  pay: { amount: number; period: "month" | "hour" | "year"; currency: string } | null;
  iban: string | null;
  leave: Array<{ type: string; paid: boolean; days: number }>;
  annualBalance: number | null;
}

export interface HrLink {
  month(month: string): Promise<HrEmployee[]>;
}

/** One person as HR's PayrollEmployee gives them, or null when it is not one. */
export function readHrEmployee(v: unknown, departments: Map<string, string> = new Map()): HrEmployee | null {
  const e = obj(v);
  const id = str(e?.id, 64);
  const start = e?.startDate;
  if (!e || !id || !isDay(start)) return null;
  const p = obj(e.pay);
  const department = str(e.departmentId, 64);
  const amount = p ? parseAmount(typeof p.amount === "number" ? p.amount.toFixed(2) : p.amount) : null;
  const period = p?.period === "hour" || p?.period === "year" ? p.period : "month";
  const leave = Array.isArray(e.leave)
    ? e.leave.flatMap((x) => {
        const l = obj(x);
        const type = str(l?.type, 40);
        return l && type && typeof l.days === "number" && l.days > 0 ? [{ type, paid: l.paid !== false, days: l.days }] : [];
      })
    : [];
  return {
    id,
    number: str(e.number, 40),
    name: str(e.name, 120) ?? id,
    email: mail(e.workEmail),
    start,
    end: isDay(e.endDate) ? e.endDate : null,
    department,
    departmentName: department ? (departments.get(department) ?? null) : null,
    employmentType: str(e.employmentType, 40),
    nationalId: str(e.nationalId, 11),
    pay: amount !== null && amount > 0 ? { amount, period, currency: str(p?.currency, 3)?.toUpperCase() ?? "TRY" } : null,
    iban: typeof e.iban === "string" ? checkIban(e.iban) : null,
    leave,
    annualBalance: typeof e.annualBalance === "number" ? e.annualBalance : null,
  };
}

export function hrLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): HrLink {
  const f = o.fetch ?? fetch;
  return {
    async month(month) {
      if (!o.token) throw new LinkError("The HR token is not set.", null, true);
      const [people, list] = await Promise.all([
        callJson(f, `${o.url}/api/v1/payroll?month=${month}`, o.token, "HR").then(obj),
        callJson(f, `${o.url}/api/v1/departments`, o.token, "HR").then(obj),
      ]);
      if (!Array.isArray(people?.employees)) throw new LinkError("HR's answer has no employees list.");
      if (!Array.isArray(list?.departments)) throw new LinkError("HR's answer has no departments list.");
      const departments = new Map(
        list.departments.flatMap((v): Array<[string, string]> => {
          const d = obj(v);
          const id = str(d?.id, 64);
          const name = str(d?.name, 120);
          return id && name ? [[id, name]] : [];
        }),
      );
      return people.employees.flatMap((v) => readHrEmployee(v, departments) ?? []);
    },
  };
}

// ------------------------------------------------------------------ Expenses

export interface ExpensesBatch {
  id: string;
  number: string;
  state: "sent" | "paid";
  payDate: string;
  people: Array<{ email: string; name: string; employeeId: string | null; amount: number; claims: string[] }>;
}

export interface ExpensesLink {
  month(month: string): Promise<ExpensesBatch[]>;
  paid(batchId: string, paidOn: string): Promise<void>;
}

export function expensesLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): ExpensesLink {
  const f = o.fetch ?? fetch;
  const need = () => {
    if (!o.token) throw new LinkError("The Expenses token is not set.", null, true);
    return o.token;
  };
  return {
    async month(month) {
      const body = obj(await callJson(f, `${o.url}/api/v1/payroll?month=${month}`, need(), "Expenses"));
      if (!Array.isArray(body?.batches)) throw new LinkError("Expenses' answer has no batches list.");
      if (body.currency !== undefined && body.currency !== "TRY") throw new LinkError("Expenses pays back in a currency other than TRY.");
      return body.batches.flatMap((v): ExpensesBatch[] => {
        const b = obj(v);
        const id = str(b?.id, 64);
        const number = str(b?.number, 40);
        if (!b || !id || !number || !isDay(b.payDate) || (b.state !== "sent" && b.state !== "paid") || !Array.isArray(b.people)) return [];
        const people = b.people.flatMap((x) => {
          const p = obj(x);
          const email = mail(p?.email);
          if (!p || !email || typeof p.amount !== "number" || !Number.isSafeInteger(p.amount) || p.amount <= 0) return [];
          const claims = Array.isArray(p.claims) ? p.claims.flatMap((c) => str(obj(c)?.number, 40) ?? []) : [];
          return [{ email, name: str(p.name, 120) ?? email, employeeId: str(p.employeeId, 40), amount: p.amount, claims }];
        });
        return [{ id, number, state: b.state, payDate: b.payDate, people }];
      });
    },
    async paid(batchId, paidOn) {
      await callJson(f, `${o.url}/api/v1/batches/${encodeURIComponent(batchId)}/paid`, need(), "Expenses", { method: "POST", body: { paidOn } });
    },
  };
}
