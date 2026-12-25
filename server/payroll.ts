// Payroll: monthly runs from HR, Time and Expenses, calculated by the rules in the file, checked, approved, locked and
// paid; payslips each person reads for themselves; one-off lines and corrections for the next run; who looked at
// whose pay. The bank file and the accountant's exports are in exports.ts, the payslip PDF in pdf.ts, and the HTTP layer
// (app.ts) is outside. Everything here works on the database and the applied settings.
//
// Who sees what: every member (the user role is enough) reads their own payslips once their run is approved; viewers
// read every run and payslip, the reports and the exports (finance who checks); editors are finance who run pay: they
// start and calculate runs, add one-off lines, submit, approve (not their own, with four_eyes) and mark runs paid;
// admins also manage members and tokens and read the access log.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { atLeast } from "@openasy/auth";
import { calculate, type Line, type Slip } from "./calc.ts";
import { configWarnings, CORRECTION, itemOf, minimumWageOf, rulesFor, type Config, type ConfigFileState, type Language, type Person } from "./config.ts";
import { expensesLink, hrLink, LinkError, type ExpensesBatch, type ExpensesLink, type HrEmployee, type HrLink } from "./links.ts";
import { log } from "./log.ts";
import { maskIban, PERCENT } from "./money.ts";
import type { Keyring } from "./seal.ts";
import {
  addMonths,
  bad,
  body,
  conflict,
  createStore,
  day,
  daysBetween,
  daysIn,
  forbidden,
  kurus,
  localDay,
  month as monthOf,
  isMonth,
  notFound,
  optText,
  PayrollError,
  text,
  type Actor,
} from "./store.ts";
import { timeLink, type TimeHours, type TimeLink } from "./time.ts";
import { lineName, toLanguage } from "./words.ts";

export { PayrollError, type Actor, type ProblemCode } from "./store.ts";

// ------------------------------------------------------------------ rows and shapes

export type RunState = "draft" | "submitted" | "approved" | "paid";
export const RUN_STATES: RunState[] = ["draft", "submitted", "approved", "paid"];
const LOCKED: RunState[] = ["approved", "paid"];

export interface RunRow {
  id: string;
  month: string;
  state: RunState;
  pay_date: string;
  people: number;
  totals: string;
  problems: string;
  sources: string;
  rules_year: number;
  rules_checked: number;
  calculated_at: string | null;
  calculated_by: string | null;
  submitted_at: string | null;
  submitted_by_id: string | null;
  submitted_by: string | null;
  approved_at: string | null;
  approved_by_id: string | null;
  approved_by: string | null;
  paid_at: string | null;
  paid_on: string | null;
  paid_by: string | null;
  created_at: string;
  created_by: string;
}

export interface SlipRow {
  id: string;
  run_id: string;
  person: string;
  email: string | null;
  name: string;
  employee_id: string | null;
  department: string | null;
  flags: string;
  iban_index: string | null;
  sealed: string;
}

interface AdjustmentRow {
  id: string;
  person: string;
  email: string | null;
  name: string;
  item: string;
  month: string;
  corrects: string | null;
  amount_sealed: string;
  note_sealed: string | null;
  created_by: string;
  created_at: string;
}

export type FlagCode =
  | "joiner"
  | "leaver"
  | "no-pay"
  | "no-iban"
  | "iban-changed"
  | "no-national-id"
  | "hours-missing"
  | "hours-pending"
  | "unknown-overtime"
  | "net-changed"
  | "below-minimum"
  | "unpaid-leave"
  | "overtime"
  | "expenses"
  | "adjustment"
  | "negative-net";
export const FLAG_CODES: FlagCode[] = [
  "joiner",
  "leaver",
  "no-pay",
  "no-iban",
  "iban-changed",
  "no-national-id",
  "hours-missing",
  "hours-pending",
  "unknown-overtime",
  "net-changed",
  "below-minimum",
  "unpaid-leave",
  "overtime",
  "expenses",
  "adjustment",
  "negative-net",
];
export type Level = "error" | "warning" | "info";
export interface Flag {
  code: FlagCode;
  level: Level;
  /** Words to show with it; never an amount. */
  detail?: string;
}

export type ProblemCodeRun = "rules-unchecked" | "hr-failed" | "time-failed" | "expenses-failed" | "expenses-unmatched" | "nobody" | "not-calculated";
export const RUN_PROBLEMS: ProblemCodeRun[] = [
  "rules-unchecked",
  "hr-failed",
  "time-failed",
  "expenses-failed",
  "expenses-unmatched",
  "nobody",
  "not-calculated",
];
export interface Problem {
  code: ProblemCodeRun;
  level: Level;
  text: string;
}

export interface Totals {
  gross: number;
  deductions: number;
  sgkEmployee: number;
  unemploymentEmployee: number;
  incomeTax: number;
  stampTax: number;
  taxExemptions: number;
  net: number;
  expenses: number;
  paid: number;
  employerSgk: number;
  employerDiscount: number;
  employerUnemployment: number;
  employerCost: number;
  /** What goes to SGK: both shares and unemployment insurance, less the discount. */
  sgkDue: number;
  /** What goes to the tax office: income and stamp tax after the exemptions. */
  taxDue: number;
}
const ZERO: Totals = {
  gross: 0,
  deductions: 0,
  sgkEmployee: 0,
  unemploymentEmployee: 0,
  incomeTax: 0,
  stampTax: 0,
  taxExemptions: 0,
  net: 0,
  expenses: 0,
  paid: 0,
  employerSgk: 0,
  employerDiscount: 0,
  employerUnemployment: 0,
  employerCost: 0,
  sgkDue: 0,
  taxDue: 0,
};

type SourceState = "linked" | "file" | "off" | "failed";
interface Source {
  state: SourceState;
  people: number;
  error: string | null;
}

/** What a payslip was calculated from and what came out, kept encrypted. */
export interface SlipData {
  name: string;
  email: string | null;
  employeeId: string | null;
  nationalId: string | null;
  department: string | null;
  departmentName: string | null;
  iban: string | null;
  start: string;
  end: string | null;
  pay: { amount: number; period: "month" | "hour" | "year"; basis: "gross" | "net" } | null;
  leave: Array<{ type: string; paid: boolean; days: number }>;
  unpaidDays: number;
  missingCode: string | null;
  hours: number | null;
  pendingHours: number;
  overtime: Array<{ kind: string; hours: number }>;
  expenses: Array<{ batch: string; number: string; amount: number; claims: string[] }>;
  adjustments: string[];
  ytdBefore: number;
  slip: Slip;
}

export interface PayrollOptions {
  publicUrl: string;
  keyring: Keyring;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  fileState?: () => ConfigFileState | null;
  /** For tests: what talks to HR, Time and Expenses, instead of the real clients. */
  hr?: (c: Config) => HrLink | null;
  time?: (c: Config) => TimeLink | null;
  expenses?: (c: Config) => ExpensesLink | null;
}

interface LinkState {
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

/** Someone who is paid this month, from HR or the file, before their hours and pay are worked out. */
interface Payee {
  person: string;
  name: string;
  email: string | null;
  employeeId: string | null;
  nationalId: string | null;
  department: string | null;
  departmentName: string | null;
  start: string;
  end: string | null;
  pay: { amount: number; period: "month" | "hour" | "year"; currency: string } | null;
  iban: string | null;
  leave: Array<{ type: string; paid: boolean; days: number }>;
  annualBalance: number | null;
}

export function createPayroll(db: DatabaseSync, opts: PayrollOptions) {
  const clock = opts.clock ?? Date.now;
  const env = opts.env ?? process.env;
  const keyring = opts.keyring;
  const store = createStore(db, clock);
  const { q, one, run, tx, iso } = store;
  let config: Config | null = null;
  let configText = "";
  let hr: HrLink | null = null;
  let time: TimeLink | null = null;
  let expenses: ExpensesLink | null = null;
  const links: Record<"hr" | "time" | "expenses", LinkState> = {
    hr: { okAt: null, errorAt: null, error: null },
    time: { okAt: null, errorAt: null, error: null },
    expenses: { okAt: null, errorAt: null, error: null },
  };
  const linkOk = (k: keyof typeof links) => Object.assign(links[k], { okAt: iso(), error: null });
  const linkFailed = (k: keyof typeof links, err: unknown) =>
    Object.assign(links[k], { errorAt: iso(), error: err instanceof Error ? err.message : String(err) });
  const counters = {
    calculations: new Map<string, number>(),
    decisions: new Map<string, number>(),
    exports: new Map<string, number>(),
    views: new Map<string, number>(),
  };
  const count = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

  // ------------------------------------------------------------------ settings

  function cfg(): Config {
    if (!config) throw new PayrollError(503, "not-available", "The settings file is not applied yet.");
    return config;
  }
  const today = () => localDay(clock(), cfg().timeZone);

  function setConfig(c: Config, raw: string): string[] {
    config = c;
    configText = raw;
    hr = opts.hr ? opts.hr(c) : c.hr ? hrLink({ url: c.hr.url, token: env[c.hr.token] }) : null;
    time = opts.time ? opts.time(c) : c.time ? timeLink({ url: c.time.url, token: env[c.time.token] }) : null;
    expenses = opts.expenses ? opts.expenses(c) : c.expenses ? expensesLink({ url: c.expenses.url, token: env[c.expenses.token] }) : null;
    return configWarnings(c, env, Number(localDay(clock(), c.timeZone).slice(0, 4)));
  }

  function settings() {
    const c = config;
    return {
      file: opts.fileState?.() ?? null,
      yaml: configText,
      config: c && {
        timeZone: c.timeZone,
        language: c.language,
        company: { ...c.company, iban: c.company.iban && maskIban(c.company.iban) },
        pay: c.pay,
        missingDayCodes: c.missingDayCodes,
        items: c.items,
        rules: c.rules,
        approval: c.approval,
        compareThreshold: c.compareThreshold,
        bank: c.bank,
        accounts: c.accounts,
        exports: c.exports,
        departments: c.departments,
        people: c.people.length,
        hr: c.hr && { url: c.hr.url, token: c.hr.token },
        time: c.time && { url: c.time.url, token: c.time.token },
        expenses: c.expenses && { url: c.expenses.url, token: c.expenses.token },
      },
    };
  }

  /** The pay items one-off lines are made with. */
  const items = () => ({ items: [...cfg().items, CORRECTION] });

  // ------------------------------------------------------------------ sealing and logging

  const sealJson = (v: unknown, context: string) => keyring.seal(JSON.stringify(v), context);
  const openJson = <T>(sealed: string, context: string): T => JSON.parse(keyring.open(sealed, context).toString("utf8")) as T;
  const dataOf = (s: SlipRow) => openJson<SlipData>(s.sealed, `slip:${s.run_id}:${s.person}`);
  const amountOf = (a: AdjustmentRow) => Number(keyring.open(a.amount_sealed, `adjustment:${a.id}:amount`).toString("utf8"));
  const noteOf = (a: AdjustmentRow) => (a.note_sealed ? keyring.open(a.note_sealed, `adjustment:${a.id}:note`).toString("utf8") : null);

  /** Writes who looked at whose pay, or took which file out, to the access log and the JSON log. */
  function access(who: Actor, action: string, runId: string | null, person: string | null, detail: string | null = null) {
    run(
      "INSERT INTO access_log (at, by_id, by_name, role, action, run_id, person, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      iso(),
      who.id,
      who.name,
      who.role,
      action,
      runId,
      person,
      detail,
    );
    log("info", "pay read", { by: who.name, role: who.role, action, run: runId, person });
  }

  const event = (runId: string, who: Actor | null, action: string, t: string | null = null) =>
    run(
      "INSERT INTO events (run_id, at, by_id, by_name, action, text) VALUES (?, ?, ?, ?, ?, ?)",
      runId,
      iso(),
      who?.id ?? null,
      who?.name ?? "Payroll",
      action,
      t,
    );

  // ------------------------------------------------------------------ who may do what

  const isFinance = (who: Actor) => atLeast(who.role, "editor");
  const isViewer = (who: Actor) => atLeast(who.role, "viewer");
  function mustRun(id: string): RunRow {
    const r = one<RunRow>("SELECT * FROM runs WHERE id = ? OR month = ?", id, id);
    if (!r) throw notFound("The run");
    return r;
  }
  function mustEditor(who: Actor, what: string) {
    if (!isFinance(who)) throw forbidden(`${what} needs the editor role.`);
  }

  // ------------------------------------------------------------------ the month's people

  const departmentName = (id: string | null) => (id ? (cfg().departments.find((d) => d.id === id)?.name ?? id) : null);

  /** The days paid in a month: 30 for the whole month, the calendar days for a joiner or leaver, less unpaid leave. */
  function daysOf(m: string, start: string, end: string | null, unpaid: number): { days: number; inMonth: boolean } {
    const first = `${m}-01`;
    const last = `${m}-${String(daysIn(m)).padStart(2, "0")}`;
    const from = start > first ? start : first;
    const to = end && end < last ? end : last;
    if (from > to) return { days: 0, inMonth: false };
    const whole = from === first && to === last;
    const days = whole ? 30 : Math.min(30, daysBetween(from, to) + 1);
    return { days: Math.max(0, days - unpaid), inMonth: true };
  }

  const fromFile = (p: Person): Payee => ({
    person: p.email,
    name: p.name,
    email: p.email,
    employeeId: p.employeeId,
    nationalId: p.nationalId,
    department: p.department,
    departmentName: departmentName(p.department),
    start: p.start,
    end: p.end,
    pay: { amount: p.salary, period: p.period, currency: "TRY" },
    iban: p.iban,
    leave: [],
    annualBalance: null,
  });
  const fromHr = (e: HrEmployee): Payee => {
    // HR's department is matched to the file's by id or name, so its expense account applies.
    const name = e.departmentName?.toLocaleLowerCase("tr");
    const known = cfg().departments.find((d) => d.id === e.department || d.name.toLocaleLowerCase("tr") === name);
    return {
      person: e.id,
      name: e.name,
      email: e.email,
      employeeId: e.number,
      nationalId: e.nationalId,
      department: known?.id ?? e.department,
      departmentName: known?.name ?? e.departmentName,
      start: e.start,
      end: e.end,
      pay: e.pay,
      iban: e.iban,
      leave: e.leave,
      annualBalance: e.annualBalance,
    };
  };

  /** The income tax base this year before a month: approved and paid runs, and the file's opening balance. */
  function ytdBefore(p: Payee, m: string): number {
    const year = m.slice(0, 4);
    const rows = q<SlipRow>(
      `SELECT s.* FROM slips s JOIN runs r ON r.id = s.run_id
       WHERE r.state IN ('approved', 'paid') AND r.month >= ? AND r.month < ? AND (s.person = ? OR (s.email IS NOT NULL AND s.email = ?))`,
      `${year}-01`,
      m,
      p.person,
      p.email ?? "",
    );
    const keys = [p.email, p.employeeId?.toLowerCase(), p.person.toLowerCase()].filter(Boolean);
    const opening = cfg().opening.find((o) => o.year === Number(year) && keys.includes(o.who))?.taxBase ?? 0;
    return rows.reduce((n, s) => n + dataOf(s).slip.taxBase, opening);
  }

  const totalsOf = (slips: Slip[]): Totals => {
    const t = { ...ZERO };
    for (const s of slips) {
      const line = (code: string) => s.lines.filter((l) => l.code === code).reduce((n, l) => n + l.amount, 0);
      t.gross += s.gross;
      t.deductions -= s.lines.filter((l) => l.kind === "deduction" && l.code.startsWith("item:")).reduce((n, l) => n + l.amount, 0);
      t.sgkEmployee -= line("sgk_employee");
      t.unemploymentEmployee -= line("unemployment_employee");
      t.incomeTax += s.incomeTax;
      t.stampTax += s.stampTax;
      t.taxExemptions += line("income_tax_exemption") + line("stamp_tax_exemption");
      t.net += s.net;
      t.expenses += line("expenses");
      t.paid += s.paid;
      t.employerSgk += line("employer_sgk");
      t.employerDiscount -= line("employer_discount");
      t.employerUnemployment += line("employer_unemployment");
      t.employerCost += s.employerCost;
    }
    t.sgkDue = t.sgkEmployee + t.unemploymentEmployee + t.employerSgk - t.employerDiscount + t.employerUnemployment;
    t.taxDue = t.incomeTax + t.stampTax;
    return t;
  };

  // ------------------------------------------------------------------ calculating a run

  async function calculateRun(who: Actor, id: string) {
    mustEditor(who, "Calculating a run");
    const r0 = mustRun(id);
    if (r0.state !== "draft") throw conflict("Only a draft run is calculated again; send it back to draft first.");
    const c = cfg();
    const m = r0.month;
    const rules = rulesFor(c, Number(m.slice(0, 4)));
    if (!rules) throw conflict(`The file has no rules for ${m.slice(0, 4)}: add them under rules before calculating.`);
    const problems: Problem[] = [];
    const sources: Record<"hr" | "time" | "expenses", Source> = {
      hr: { state: c.hr ? "linked" : "file", people: 0, error: null },
      time: { state: time ? "linked" : "off", people: 0, error: null },
      expenses: { state: expenses ? "linked" : "off", people: 0, error: null },
    };

    // HR, or the file's people.
    let payees: Payee[];
    if (hr) {
      try {
        payees = (await hr.month(m)).map(fromHr);
        linkOk("hr");
      } catch (err) {
        linkFailed("hr", err);
        count(counters.calculations, "failed");
        const msg = (err as Error).message;
        sources.hr = { state: "failed", people: 0, error: msg };
        tx(() => {
          const now = mustRun(r0.id);
          if (now.state !== "draft") return;
          const kept = (JSON.parse(now.problems) as Problem[]).filter((p) => p.code !== "hr-failed");
          run(
            "UPDATE runs SET problems = ?, sources = ? WHERE id = ?",
            JSON.stringify([{ code: "hr-failed", level: "error", text: `People and pay could not be read from HR: ${msg}` }, ...kept]),
            JSON.stringify({ ...(JSON.parse(now.sources) as object), hr: sources.hr }),
            r0.id,
          );
          event(r0.id, who, "calculation-failed", msg);
        });
        log("warn", "the month could not be read from HR", { month: m, error: msg });
        return getRun(who, r0.id);
      }
    } else payees = c.people.map(fromFile);
    sources.hr.people = payees.length;

    // Time's hours.
    let hours: TimeHours[] = [];
    if (time) {
      try {
        hours = await time.month(m);
        sources.time.people = hours.length;
        linkOk("time");
      } catch (err) {
        linkFailed("time", err);
        sources.time = { state: "failed", people: 0, error: (err as Error).message };
        problems.push({ code: "time-failed", level: "error", text: `Hours and overtime could not be read from Time: ${(err as Error).message}` });
      }
    }

    // Expenses' payroll batches of the month, not paid back in another run.
    let batches: ExpensesBatch[] = [];
    if (expenses) {
      try {
        const taken = new Set(q<{ batch_id: string }>("SELECT batch_id FROM expense_batches WHERE run_id != ?", r0.id).map((b) => b.batch_id));
        batches = (await expenses.month(m)).filter((b) => b.state === "sent" && !taken.has(b.id));
        sources.expenses.people = new Set(batches.flatMap((b) => b.people.map((p) => p.email))).size;
        linkOk("expenses");
      } catch (err) {
        linkFailed("expenses", err);
        sources.expenses = { state: "failed", people: 0, error: (err as Error).message };
        problems.push({ code: "expenses-failed", level: "error", text: `Expenses to pay back could not be read: ${(err as Error).message}` });
      }
    }

    const prevRun = one<RunRow>("SELECT * FROM runs WHERE month = ?", addMonths(m, -1));
    const prevSlips = prevRun ? q<SlipRow>("SELECT * FROM slips WHERE run_id = ?", prevRun.id) : [];
    const adjustments = q<AdjustmentRow>("SELECT * FROM adjustments WHERE month = ? ORDER BY created_at", m);
    const monthNumber = Number(m.slice(5, 7));
    const mw = minimumWageOf(rules, monthNumber);
    const first = `${m}-01`;
    const last = `${m}-${String(daysIn(m)).padStart(2, "0")}`;
    const used = { hours: new Set<TimeHours>(), people: new Set<string>() };

    // Who is paid this month, and the batches of Expenses whose every person is one of them: a batch is paid back
    // whole or not at all, as Expenses marks it paid whole.
    const month: Array<{ p: Payee; unpaid: number; days: number }> = [];
    for (const p of payees) {
      if (month.some((x) => x.p.person === p.person)) continue;
      const unpaid = Math.round(p.leave.filter((l) => !l.paid).reduce((n, l) => n + l.days, 0));
      const { days, inMonth } = daysOf(m, p.start, p.end, unpaid);
      if (inMonth) month.push({ p, unpaid, days });
    }
    const matches = (p: Payee, x: { email: string | null; employeeId: string | null }) =>
      (!!x.employeeId && !!p.employeeId && x.employeeId === p.employeeId) || (!!x.email && x.email === p.email);
    const unmatched = batches.filter((b) => b.people.some((x) => !month.some((y) => matches(y.p, x))));
    for (const b of unmatched) {
      const names = b.people.filter((x) => !month.some((y) => matches(y.p, x))).map((x) => x.name);
      problems.push({
        code: "expenses-unmatched",
        level: "warning",
        text: `${b.number} is not paid back with this run: ${names.join(", ")} ${names.length === 1 ? "is" : "are"} not paid this month. Pay it by transfer in Expenses.`,
      });
    }
    batches = batches.filter((b) => !unmatched.includes(b));

    const out: Array<{ p: Payee; data: SlipData; flags: Flag[] }> = [];
    for (const { p, unpaid, days } of month) {
      used.people.add(p.person);
      const flags: Flag[] = [];
      const match = (x: { email: string | null; employeeId: string | null }) => matches(p, x);
      const h = hours.find((x) => !used.hours.has(x) && match(x));
      if (h) used.hours.add(h);
      const overtime: Array<{ kind: string; hours: number; rate: number }> = [];
      for (const o of h?.overtime ?? []) {
        const rate = c.pay.overtime[o.kind];
        if (rate === undefined) flags.push({ code: "unknown-overtime", level: "warning", detail: o.kind });
        else overtime.push({ ...o, rate });
      }
      if (overtime.length) flags.push({ code: "overtime", level: "info" });
      if (h?.pending) flags.push({ code: "hours-pending", level: "warning" });
      const paidBack = batches.flatMap((b) =>
        b.people
          .filter((x) => match({ email: x.email, employeeId: x.employeeId }))
          .map((x) => ({ batch: b.id, number: b.number, amount: x.amount, claims: x.claims })),
      );
      if (paidBack.length) flags.push({ code: "expenses", level: "info" });
      const mine = adjustments.filter((a) => a.person === p.person || (!!a.email && a.email === p.email));
      if (mine.length) flags.push({ code: "adjustment", level: "info" });
      const keys = [p.email, p.employeeId?.toLowerCase(), p.person.toLowerCase()].filter(Boolean);
      const basis = c.pay.basis === "net" || c.pay.net.some((n) => keys.includes(n)) ? "net" : "gross";
      const pay = p.pay && p.pay.currency === "TRY" ? { amount: p.pay.amount, period: p.pay.period, basis: basis as "gross" | "net" } : null;
      if (!pay) flags.push({ code: "no-pay", level: "error", detail: p.pay ? p.pay.currency : undefined });
      if (pay?.period === "hour" && !h) flags.push({ code: "hours-missing", level: "error" });
      const leaving = !!p.end && p.end >= first && p.end <= last;
      if (p.start >= first && p.start <= last) flags.push({ code: "joiner", level: "info" });
      if (leaving) flags.push({ code: "leaver", level: "info" });
      if (unpaid > 0) flags.push({ code: "unpaid-leave", level: "info" });
      if (!p.iban) flags.push({ code: "no-iban", level: "warning" });
      if (!p.nationalId) flags.push({ code: "no-national-id", level: "warning" });
      const monthly = pay ? (pay.period === "year" ? Math.round(pay.amount / 12) : pay.period === "month" ? pay.amount : null) : null;
      if (monthly !== null && basis === "gross" && monthly < mw) flags.push({ code: "below-minimum", level: "warning" });

      const ytd = ytdBefore(p, m);
      const slip = calculate({
        month: m,
        rules,
        pay: pay ?? { amount: 0, period: "month", basis: "gross" },
        days: pay ? days : 0,
        hours: h ? h.hours : null,
        overtime: pay ? overtime : [],
        hoursPerMonth: c.pay.hoursPerMonth,
        leavePayout: pay && leaving && c.pay.leavePayout && (p.annualBalance ?? 0) > 0 ? Math.round(p.annualBalance! * 100) : 0,
        items: mine.flatMap((a) => {
          const it = itemOf(c, a.item);
          return it ? [{ ...it, amount: amountOf(a), corrects: a.corrects, note: noteOf(a) }] : [];
        }),
        expenses: paidBack.reduce((n, x) => n + x.amount, 0),
        ytdTaxBase: ytd,
      });
      if (slip.net < 0) flags.push({ code: "negative-net", level: "error" });
      const prev = prevSlips.find((s) => s.person === p.person || (!!s.email && s.email === p.email));
      if (prev && p.iban && prev.iban_index && prev.iban_index !== keyring.index(p.iban)) flags.push({ code: "iban-changed", level: "warning" });
      if (prev) {
        const was = dataOf(prev).slip.net;
        if (was > 0 && Math.abs(slip.net - was) * PERCENT > was * c.compareThreshold) {
          const pct = Math.round(((slip.net - was) * 100) / was);
          flags.push({ code: "net-changed", level: "warning", detail: `${pct > 0 ? "+" : ""}${pct}%` });
        }
      }
      const sickOrUnpaid = p.leave.find((l) => !l.paid);
      out.push({
        p,
        flags,
        data: {
          name: p.name,
          email: p.email,
          employeeId: p.employeeId,
          nationalId: p.nationalId,
          department: p.department,
          departmentName: p.departmentName ?? departmentName(p.department),
          iban: p.iban,
          start: p.start,
          end: p.end,
          pay,
          leave: p.leave,
          unpaidDays: unpaid,
          missingCode: sickOrUnpaid ? (c.missingDayCodes[sickOrUnpaid.type] ?? c.missingDayCodes.default ?? "13") : null,
          hours: h ? h.hours : null,
          pendingHours: h?.pending ?? 0,
          overtime: h?.overtime ?? [],
          expenses: paidBack,
          adjustments: mine.map((a) => a.id),
          ytdBefore: ytd,
          slip,
        },
      });
    }
    if (!out.length) problems.push({ code: "nobody", level: "error", text: "Nobody worked a day of this month: check HR, or the people in the file." });
    if (!rules.checked)
      problems.push({
        code: "rules-unchecked",
        level: "error",
        text: `The rules of ${rules.year} are not checked: check every rate against the year's announcements and set rules.${rules.year}.checked: true in the file.`,
      });
    const totals = totalsOf(out.map((o) => o.data.slip));
    const paidBatches = batches;

    const result = tx(() => {
      const now = mustRun(r0.id);
      if (now.state !== "draft") throw conflict("The run was submitted while it was being calculated.");
      run("DELETE FROM slips WHERE run_id = ?", now.id);
      for (const o of out)
        run(
          "INSERT INTO slips (id, run_id, person, email, name, employee_id, department, flags, iban_index, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          randomUUID(),
          now.id,
          o.p.person,
          o.p.email,
          o.p.name,
          o.p.employeeId,
          o.p.department,
          JSON.stringify(o.flags),
          o.p.iban ? keyring.index(o.p.iban) : null,
          sealJson(o.data, `slip:${now.id}:${o.p.person}`),
        );
      run("DELETE FROM expense_batches WHERE run_id = ?", now.id);
      for (const b of paidBatches)
        run(
          "INSERT INTO expense_batches (run_id, batch_id, number, total, state, updated_at) VALUES (?, ?, ?, ?, 'included', ?)",
          now.id,
          b.id,
          b.number,
          b.people.reduce((n, x) => n + x.amount, 0),
          iso(),
        );
      run(
        "UPDATE runs SET people = ?, totals = ?, problems = ?, sources = ?, rules_year = ?, rules_checked = ?, calculated_at = ?, calculated_by = ? WHERE id = ?",
        out.length,
        JSON.stringify(totals),
        JSON.stringify(problems),
        JSON.stringify(sources),
        rules.year,
        rules.checked ? 1 : 0,
        iso(),
        who.name,
        now.id,
      );
      event(now.id, who, "calculated", `${out.length}`);
      return now.id;
    });
    count(counters.calculations, "ok");
    return getRun(who, result);
  }

  // ------------------------------------------------------------------ runs

  /** The pay day of a month. */
  function payDateOf(m: string): string {
    const d = cfg().pay.day;
    return `${m}-${String(d === "last" ? daysIn(m) : d).padStart(2, "0")}`;
  }

  const problemsOf = (r: RunRow) => JSON.parse(r.problems) as Problem[];
  const flagsOf = (s: SlipRow) => JSON.parse(s.flags) as Flag[];
  const errorsOf = (r: RunRow) => {
    const slipErrors = q<SlipRow>("SELECT flags FROM slips WHERE run_id = ?", r.id).reduce(
      (n, s) => n + flagsOf(s).filter((f) => f.level === "error").length,
      0,
    );
    return problemsOf(r).filter((p) => p.level === "error").length + slipErrors;
  };
  const totalsOfRow = (r: RunRow | undefined) => (r && r.calculated_at ? ({ ...ZERO, ...(JSON.parse(r.totals) as Partial<Totals>) } as Totals) : null);

  function mayApprove(who: Actor, r: RunRow): boolean {
    return r.state === "submitted" && isFinance(who) && !(cfg().approval.fourEyes && r.submitted_by_id === who.id) && !!r.rules_checked && errorsOf(r) === 0;
  }

  function runOut(r: RunRow, who: Actor) {
    const prev = one<RunRow>("SELECT * FROM runs WHERE month = ?", addMonths(r.month, -1));
    const flags = q<SlipRow>("SELECT flags FROM slips WHERE run_id = ?", r.id).flatMap(flagsOf);
    const problems = problemsOf(r);
    return {
      id: r.id,
      month: r.month,
      state: r.state,
      payDate: r.pay_date,
      people: r.people,
      rules: { year: r.rules_year, checked: !!r.rules_checked },
      currency: "TRY" as const,
      totals: totalsOfRow(r),
      previous: prev ? { month: prev.month, state: prev.state, people: prev.people, totals: totalsOfRow(prev) } : null,
      problems,
      checks: {
        errors: problems.filter((p) => p.level === "error").length + flags.filter((f) => f.level === "error").length,
        warnings: problems.filter((p) => p.level === "warning").length + flags.filter((f) => f.level === "warning").length,
        joiners: flags.filter((f) => f.code === "joiner").length,
        leavers: flags.filter((f) => f.code === "leaver").length,
      },
      createdBy: r.created_by,
      createdAt: r.created_at,
      calculatedAt: r.calculated_at,
      calculatedBy: r.calculated_by,
      submittedBy: r.submitted_by,
      submittedAt: r.submitted_at,
      approvedBy: r.approved_by,
      approvedAt: r.approved_at,
      paidBy: r.paid_by,
      paidAt: r.paid_at,
      paidOn: r.paid_on,
      canEdit: r.state === "draft" && isFinance(who),
      canApprove: mayApprove(who, r),
    };
  }

  function listRuns(who: Actor, query: URLSearchParams) {
    if (!isViewer(who)) throw forbidden("Runs need the viewer role; your own payslips are under /api/v1/me/payslips.");
    const year = query.get("year");
    if (year !== null && !/^\d{4}$/.test(year)) throw bad("year is a year, such as 2026.");
    const rows = year
      ? q<RunRow>("SELECT * FROM runs WHERE month LIKE ? ORDER BY month DESC", `${year}-%`)
      : q<RunRow>("SELECT * FROM runs ORDER BY month DESC");
    return { runs: rows.map((r) => runOut(r, who)) };
  }

  async function createRun(who: Actor, raw: unknown) {
    mustEditor(who, "Starting a run");
    const b = body(raw, ["month", "payDate"]);
    const m = monthOf(b.month);
    if (m > addMonths(today().slice(0, 7), 1)) throw bad("month is at most next month.");
    if (!rulesFor(cfg(), Number(m.slice(0, 4)))) throw conflict(`The file has no rules for ${m.slice(0, 4)}: add them under rules first.`);
    const payDate = b.payDate === undefined ? payDateOf(m) : day(b.payDate, "payDate");
    const id = tx(() => {
      if (one("SELECT 1 FROM runs WHERE month = ?", m)) throw conflict(`There is a run for ${m} already.`);
      const later = one<{ month: string }>("SELECT month FROM runs WHERE month > ? AND state IN ('approved', 'paid') ORDER BY month LIMIT 1", m);
      if (later) throw conflict(`${later.month} is locked already; a month before it is corrected in the next run instead.`);
      const nid = randomUUID();
      run(
        "INSERT INTO runs (id, month, state, pay_date, rules_year, problems, created_at, created_by) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?)",
        nid,
        m,
        payDate,
        Number(m.slice(0, 4)),
        JSON.stringify([{ code: "not-calculated", level: "error", text: "Not calculated yet." }]),
        iso(),
        who.name,
      );
      event(nid, who, "created");
      return nid;
    });
    return calculateRun(who, id);
  }

  function slipSummary(s: SlipRow, prev: SlipRow | undefined) {
    const d = dataOf(s);
    const p = prev ? dataOf(prev).slip : null;
    return {
      person: s.person,
      name: s.name,
      email: s.email,
      employeeId: s.employee_id,
      department: s.department ? { id: s.department, name: d.departmentName ?? s.department } : null,
      days: d.slip.days,
      gross: d.slip.gross,
      deductions: d.slip.gross - d.slip.net,
      net: d.slip.net,
      paid: d.slip.paid,
      employerCost: d.slip.employerCost,
      previous: p ? { net: p.net, gross: p.gross } : null,
      flags: flagsOf(s),
    };
  }

  function getRun(who: Actor, id: string) {
    if (!isViewer(who)) throw forbidden("Runs need the viewer role; your own payslips are under /api/v1/me/payslips.");
    const r = mustRun(id);
    const prevRun = one<RunRow>("SELECT * FROM runs WHERE month = ?", addMonths(r.month, -1));
    const prev = prevRun ? q<SlipRow>("SELECT * FROM slips WHERE run_id = ?", prevRun.id) : [];
    const slips = q<SlipRow>("SELECT * FROM slips WHERE run_id = ? ORDER BY name COLLATE NOCASE", r.id);
    if (slips.length) access(who, "run", r.id, null, `${slips.length} people`);
    count(counters.views, "run");
    return {
      ...runOut(r, who),
      sources: JSON.parse(r.sources) as Record<string, Source>,
      slips: slips.map((s) =>
        slipSummary(
          s,
          prev.find((x) => x.person === s.person || (!!x.email && x.email === s.email)),
        ),
      ),
      gone: prev
        .filter((x) => !slips.some((s) => s.person === x.person || (!!x.email && x.email === s.email)))
        .map((x) => ({ person: x.person, name: x.name, email: x.email })),
      expenseBatches: q<{ batch_id: string; number: string; total: number; state: string; error: string | null }>(
        "SELECT batch_id, number, total, state, error FROM expense_batches WHERE run_id = ? ORDER BY number",
        r.id,
      ).map((b) => ({ id: b.batch_id, number: b.number, total: b.total, state: b.state, error: b.error })),
      history: q<{ at: string; by_id: string | null; by_name: string; action: string; text: string | null }>(
        "SELECT at, by_id, by_name, action, text FROM events WHERE run_id = ? ORDER BY id",
        r.id,
      ).map((e) => ({ at: e.at, by: { id: e.by_id, name: e.by_name }, action: e.action, text: e.text })),
    };
  }

  function submit(who: Actor, id: string) {
    mustEditor(who, "Submitting a run");
    tx(() => {
      const r = mustRun(id);
      if (r.state !== "draft") throw conflict(`The run is ${r.state}; only a draft is submitted.`);
      if (!r.calculated_at || !r.people) throw conflict("The run has nobody on it yet; calculate it first.");
      const errors = errorsOf(r) - (r.rules_checked ? 0 : 1);
      if (errors > 0) throw conflict(`The run has ${errors} problem(s) to fix before it is submitted.`);
      run("UPDATE runs SET state = 'submitted', submitted_at = ?, submitted_by_id = ?, submitted_by = ? WHERE id = ?", iso(), who.id, who.name, r.id);
      event(r.id, who, "submitted");
    });
    return getRun(who, id);
  }

  function approve(who: Actor, id: string) {
    mustEditor(who, "Approving a run");
    const c = cfg();
    tx(() => {
      const r = mustRun(id);
      if (r.state !== "submitted") throw conflict(`The run is ${r.state}; only a submitted run is approved.`);
      if (c.approval.fourEyes && r.submitted_by_id === who.id) throw forbidden("Someone other than who submitted the run approves it (approval.four_eyes).");
      const rules = rulesFor(c, r.rules_year);
      if (!rules?.checked || !r.rules_checked)
        throw conflict(`The rules of ${r.rules_year} are not checked. Check them, set checked: true in the file, and calculate the run again.`);
      if (errorsOf(r) > 0) throw conflict("The run has problems to fix; send it back and calculate it again.");
      run("UPDATE runs SET state = 'approved', approved_at = ?, approved_by_id = ?, approved_by = ? WHERE id = ?", iso(), who.id, who.name, r.id);
      // One-off lines of the month are now part of a locked run.
      event(r.id, who, "approved");
    });
    count(counters.decisions, "approved");
    lockTime(mustRun(id).month);
    return getRun(who, id);
  }

  function sendBack(who: Actor, id: string, raw: unknown) {
    mustEditor(who, "Sending a run back");
    const b = body(raw, ["reason"]);
    const reason = text(b.reason, "reason", 500);
    tx(() => {
      const r = mustRun(id);
      if (r.state !== "submitted") throw conflict(`The run is ${r.state}; only a submitted run is sent back.`);
      run("UPDATE runs SET state = 'draft', submitted_at = NULL, submitted_by_id = NULL, submitted_by = NULL WHERE id = ?", r.id);
      event(r.id, who, "returned", reason);
    });
    count(counters.decisions, "returned");
    return getRun(who, id);
  }

  function markPaid(who: Actor, id: string, raw: unknown) {
    mustEditor(who, "Marking a run paid");
    const b = body(raw, ["paidOn"]);
    const paidOn = b.paidOn === undefined ? today() : day(b.paidOn, "paidOn");
    tx(() => {
      const r = mustRun(id);
      if (r.state === "paid") return;
      if (r.state !== "approved") throw conflict(`The run is ${r.state}; it is paid once approved.`);
      run("UPDATE runs SET state = 'paid', paid_at = ?, paid_on = ?, paid_by = ? WHERE id = ?", iso(), paidOn, who.name, r.id);
      run("UPDATE expense_batches SET state = 'marking', updated_at = ? WHERE run_id = ? AND state = 'included'", iso(), r.id);
      event(r.id, who, "paid", paidOn);
    });
    void markExpenses();
    return getRun(who, id);
  }

  function removeRun(who: Actor, id: string) {
    mustEditor(who, "Removing a run");
    tx(() => {
      const r = mustRun(id);
      if (r.state !== "draft") throw conflict("Only a draft run is removed; an approved run is corrected in a later one.");
      run("DELETE FROM runs WHERE id = ?", r.id);
    });
  }

  /** Locks the approved month in Time, so its hours no longer change. Time also locks a month by itself after the days
   * its file sets, so a failure here is logged and shown on the integrations page, not tried again. */
  function lockTime(month: string) {
    if (!time) return;
    time.lock(month).then(
      () => linkOk("time"),
      (err) => {
        linkFailed("time", err);
        log("warn", "Time did not lock the approved month", { month, error: (err as Error).message });
      },
    );
  }

  /** Tells Expenses which of its batches were paid with a paid run; tried again until it answers. */
  let marking: Promise<void> | null = null;
  function markExpenses(): Promise<void> {
    marking ??= markNow().finally(() => (marking = null));
    return marking;
  }
  async function markNow(): Promise<void> {
    if (!expenses) return;
    {
      for (const b of q<{ run_id: string; batch_id: string; number: string; tries: number }>(
        "SELECT eb.run_id, eb.batch_id, eb.number, eb.tries FROM expense_batches eb WHERE eb.state = 'marking' ORDER BY eb.updated_at",
      )) {
        const r = one<RunRow>("SELECT * FROM runs WHERE id = ?", b.run_id);
        try {
          await expenses.paid(b.batch_id, r?.paid_on ?? today());
          run("UPDATE expense_batches SET state = 'marked', error = NULL, updated_at = ? WHERE run_id = ? AND batch_id = ?", iso(), b.run_id, b.batch_id);
          event(b.run_id, null, "expenses-marked", b.number);
          linkOk("expenses");
        } catch (err) {
          linkFailed("expenses", err);
          run(
            "UPDATE expense_batches SET error = ?, tries = tries + 1, updated_at = ? WHERE run_id = ? AND batch_id = ?",
            (err as Error).message,
            iso(),
            b.run_id,
            b.batch_id,
          );
          if (err instanceof LinkError && err.permanent)
            log("warn", "Expenses refused to mark a batch paid", { batch: b.number, error: (err as Error).message });
        }
      }
    }
  }

  // ------------------------------------------------------------------ payslips

  const langOf = (query: URLSearchParams | null): Language => toLanguage(query?.get("lang")) ?? cfg().language;

  function slipOut(r: RunRow, s: SlipRow, lang: Language, who: Actor) {
    const d = dataOf(s);
    const prevRun = one<RunRow>("SELECT * FROM runs WHERE month = ?", addMonths(r.month, -1));
    const prevRow = prevRun
      ? one<SlipRow>("SELECT * FROM slips WHERE run_id = ? AND (person = ? OR (email IS NOT NULL AND email = ?))", prevRun.id, s.person, s.email ?? "")
      : undefined;
    const prev = prevRow ? dataOf(prevRow).slip : null;
    const line = (l: Line) => ({
      ...l,
      label: lineName(l.code, lang, l),
      previous: prev ? (prev.lines.filter((x) => x.code === l.code && x.name === l.name).reduce((n, x) => n + x.amount, 0) as number) : null,
    });
    const viewer = isViewer(who);
    return {
      run: { id: r.id, month: r.month, state: r.state, payDate: r.pay_date, approvedBy: r.approved_by, approvedAt: r.approved_at, rulesYear: r.rules_year },
      person: s.person,
      name: s.name,
      email: s.email,
      employeeId: s.employee_id,
      nationalId: d.nationalId,
      department: s.department ? { id: s.department, name: d.departmentName ?? s.department } : null,
      start: d.start,
      end: d.end,
      iban: d.iban ? maskIban(d.iban) : null,
      language: lang,
      currency: "TRY" as const,
      days: d.slip.days,
      lines: d.slip.lines.map(line),
      gross: d.slip.gross,
      net: d.slip.net,
      paid: d.slip.paid,
      sgkBase: d.slip.sgkBase,
      taxBase: d.slip.taxBase,
      cumulativeTaxBase: d.slip.cumulativeTaxBase,
      incomeTax: d.slip.incomeTax,
      stampTax: d.slip.stampTax,
      employerCost: d.slip.employerCost,
      bracket: d.slip.bracket,
      flags: flagsOf(s),
      inputs: {
        pay: d.pay,
        leave: d.leave,
        unpaidDays: d.unpaidDays,
        hours: d.hours,
        pendingHours: d.pendingHours,
        overtime: d.overtime,
        expenses: d.expenses,
        ytdBefore: d.ytdBefore,
      },
      previous: prev && prevRun ? { month: prevRun.month, gross: prev.gross, net: prev.net, paid: prev.paid } : null,
      canCorrect: viewer && isFinance(who) && LOCKED.includes(r.state),
    };
  }

  function findSlip(r: RunRow, person: string): SlipRow {
    const s = one<SlipRow>("SELECT * FROM slips WHERE run_id = ? AND (person = ? OR email = ?)", r.id, person, person.toLowerCase());
    if (!s) throw notFound("The payslip");
    return s;
  }

  /** One payslip: finance reads every one; a person reads their own once the run is approved. */
  function getSlip(who: Actor, runId: string, person: string, query: URLSearchParams | null) {
    const r = mustRun(runId);
    const s = findSlip(r, person);
    const own = !!who.email && s.email === who.email;
    if (!isViewer(who) && !(own && LOCKED.includes(r.state))) throw notFound("The payslip");
    if (!own) access(who, "payslip", r.id, s.person);
    count(counters.views, own ? "own" : "payslip");
    return slipOut(r, s, langOf(query), who);
  }

  function myPayslips(who: Actor) {
    if (!who.email) return { payslips: [] };
    const rows = q<SlipRow & { month: string; pay_date: string; state: RunState }>(
      `SELECT s.*, r.month, r.pay_date, r.state FROM slips s JOIN runs r ON r.id = s.run_id
       WHERE s.email = ? AND r.state IN ('approved', 'paid') ORDER BY r.month DESC`,
      who.email,
    );
    return {
      payslips: rows.map((s) => {
        const d = dataOf(s).slip;
        return { run: s.run_id, month: s.month, payDate: s.pay_date, state: s.state, gross: d.gross, net: d.net, paid: d.paid };
      }),
    };
  }

  function myPayslip(who: Actor, m: string, query: URLSearchParams | null) {
    if (!isMonth(m)) throw bad("The month is YYYY-MM.");
    const r = one<RunRow>("SELECT * FROM runs WHERE month = ? AND state IN ('approved', 'paid')", m);
    const s = r && who.email ? one<SlipRow>("SELECT * FROM slips WHERE run_id = ? AND email = ?", r.id, who.email) : undefined;
    if (!r || !s) throw notFound("Your payslip for this month");
    count(counters.views, "own");
    return slipOut(r, s, langOf(query), who);
  }

  // ------------------------------------------------------------------ one-off lines and corrections

  function adjustmentOut(a: AdjustmentRow) {
    const it = itemOf(cfg(), a.item);
    const r = one<RunRow>("SELECT state FROM runs WHERE month = ?", a.month);
    return {
      id: a.id,
      person: a.person,
      name: a.name,
      email: a.email,
      item: { id: a.item, name: it?.name ?? a.item, kind: it?.kind ?? "earning", inFile: !!it },
      amount: amountOf(a),
      month: a.month,
      corrects: a.corrects,
      note: noteOf(a),
      state: r && LOCKED.includes(r.state as RunState) ? ("applied" as const) : ("open" as const),
      createdBy: a.created_by,
      createdAt: a.created_at,
    };
  }

  function listAdjustments(who: Actor, query: URLSearchParams) {
    if (!isViewer(who)) throw forbidden("One-off lines need the viewer role.");
    const m = query.get("month");
    if (m !== null && !isMonth(m)) throw bad("month is YYYY-MM.");
    const state = query.get("state") ?? "all";
    if (!["open", "applied", "all"].includes(state)) throw bad("state is open, applied or all.");
    const rows = m
      ? q<AdjustmentRow>("SELECT * FROM adjustments WHERE month = ? ORDER BY created_at DESC", m)
      : q<AdjustmentRow>("SELECT * FROM adjustments ORDER BY month DESC, created_at DESC");
    return { adjustments: rows.map(adjustmentOut).filter((a) => state === "all" || a.state === state) };
  }

  /** The month a new line goes into: the earliest that is not locked, from this month on. */
  function openMonth(after: string | null): string {
    let m = today().slice(0, 7);
    const lastLocked = one<{ month: string }>("SELECT month FROM runs WHERE state IN ('approved', 'paid', 'submitted') ORDER BY month DESC LIMIT 1")?.month;
    if (lastLocked && lastLocked >= m) m = addMonths(lastLocked, 1);
    if (after && after >= m) m = addMonths(after, 1);
    return m;
  }

  async function createAdjustment(who: Actor, raw: unknown) {
    mustEditor(who, "Adding a one-off line");
    const b = body(raw, ["person", "item", "amount", "month", "corrects", "note"]);
    const it = itemOf(cfg(), text(b.item, "item", 32));
    if (!it) throw bad(`item is one of ${[...cfg().items, CORRECTION].map((i) => i.id).join(", ")}.`);
    const amount = kurus(b.amount, "amount", { negative: it.id === CORRECTION.id });
    const corrects = b.corrects === undefined || b.corrects === null ? null : monthOf(b.corrects, "corrects");
    if (it.id === CORRECTION.id && !corrects) throw bad("A correction names the month it corrects, in corrects.");
    if (corrects) {
      const r = one<RunRow>("SELECT * FROM runs WHERE month = ?", corrects);
      if (!r || !LOCKED.includes(r.state)) throw conflict(`${corrects} has no approved run; change its run instead of correcting it.`);
    }
    const target = b.month === undefined ? openMonth(corrects) : monthOf(b.month);
    if (corrects && target <= corrects) throw bad("A correction goes into a month after the one it corrects.");
    const note = optText(b.note, "note", 300) ?? null;
    const whom = text(b.person, "person", 254);
    const isWhom = (x: { person: string; email: string | null; employeeId: string | null }) =>
      x.person === whom || x.email === whom.toLowerCase() || x.employeeId === whom;
    let p: { person: string; name: string; email: string | null } | undefined = peopleList(who).people.find(isWhom);
    // Someone on no run yet, such as a joiner this month, is found in HR's month.
    if (!p && hr) {
      try {
        const e = (await hr.month(target)).map(fromHr).find(isWhom);
        if (e) p = { person: e.person, name: e.name, email: e.email };
      } catch (err) {
        throw new PayrollError(502, "link-failed", `HR could not be read to find the person: ${(err as Error).message}`);
      }
    }
    if (!p) throw bad("person is someone on a run, in HR's month or in the file: their id, email or employee number.");
    const id = randomUUID();
    tx(() => {
      const r = one<RunRow>("SELECT * FROM runs WHERE month = ?", target);
      if (r && r.state !== "draft") throw conflict(`The run of ${target} is ${r.state}; a line goes into a later month.`);
      run(
        "INSERT INTO adjustments (id, person, email, name, item, month, corrects, amount_sealed, note_sealed, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        p.person,
        p.email,
        p.name,
        it.id,
        target,
        corrects,
        keyring.seal(String(amount), `adjustment:${id}:amount`),
        note ? keyring.seal(note, `adjustment:${id}:note`) : null,
        who.name,
        iso(),
      );
      if (r) event(r.id, who, "line-added", `${p.name}: ${it.name}`);
    });
    return adjustmentOut(one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", id)!);
  }

  function removeAdjustment(who: Actor, id: string) {
    mustEditor(who, "Removing a one-off line");
    tx(() => {
      const a = one<AdjustmentRow>("SELECT * FROM adjustments WHERE id = ?", id);
      if (!a) throw notFound("The line");
      const r = one<RunRow>("SELECT * FROM runs WHERE month = ?", a.month);
      if (r && r.state !== "draft") throw conflict(`The run of ${a.month} is ${r.state}; the line is part of it now.`);
      run("DELETE FROM adjustments WHERE id = ?", id);
    });
  }

  /** People a one-off line can be for: everyone on the latest runs, and the file's people. */
  function peopleList(who: Actor) {
    if (!isViewer(who)) throw forbidden("People need the viewer role.");
    const seen = new Map<
      string,
      { person: string; name: string; email: string | null; employeeId: string | null; department: string | null; lastMonth: string | null }
    >();
    for (const s of q<SlipRow & { month: string }>("SELECT s.*, r.month FROM slips s JOIN runs r ON r.id = s.run_id ORDER BY r.month DESC")) {
      if (!seen.has(s.person))
        seen.set(s.person, { person: s.person, name: s.name, email: s.email, employeeId: s.employee_id, department: s.department, lastMonth: s.month });
    }
    if (!cfg().hr)
      for (const p of cfg().people)
        if (!seen.has(p.email))
          seen.set(p.email, { person: p.email, name: p.name, email: p.email, employeeId: p.employeeId, department: p.department, lastMonth: null });
    return { people: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, "tr")) };
  }

  // ------------------------------------------------------------------ reports

  function costReport(who: Actor, query: URLSearchParams) {
    if (!isViewer(who)) throw forbidden("Reports need the viewer role.");
    const year = query.get("year") ?? today().slice(0, 4);
    if (!/^\d{4}$/.test(year)) throw bad("year is a year, such as 2026.");
    const runs = q<RunRow>("SELECT * FROM runs WHERE month LIKE ? ORDER BY month", `${year}-%`);
    const departments = new Map<string, { id: string | null; name: string; people: Set<string>; gross: number; employerCost: number }>();
    const people = new Map<
      string,
      {
        person: string;
        name: string;
        department: string | null;
        months: number;
        gross: number;
        net: number;
        incomeTax: number;
        stampTax: number;
        sgkEmployee: number;
        employerCost: number;
        taxBase: number;
      }
    >();
    for (const r of runs) {
      if (!LOCKED.includes(r.state)) continue;
      for (const s of q<SlipRow>("SELECT * FROM slips WHERE run_id = ?", r.id)) {
        const d = dataOf(s);
        const key = s.department ?? "";
        const dep = departments.get(key) ?? { id: s.department, name: d.departmentName ?? "", people: new Set<string>(), gross: 0, employerCost: 0 };
        dep.people.add(s.person);
        dep.gross += d.slip.gross;
        dep.employerCost += d.slip.employerCost;
        departments.set(key, dep);
        const p = people.get(s.person) ?? {
          person: s.person,
          name: s.name,
          department: d.departmentName,
          months: 0,
          gross: 0,
          net: 0,
          incomeTax: 0,
          stampTax: 0,
          sgkEmployee: 0,
          employerCost: 0,
          taxBase: 0,
        };
        p.months++;
        p.gross += d.slip.gross;
        p.net += d.slip.net;
        p.incomeTax += d.slip.incomeTax;
        p.stampTax += d.slip.stampTax;
        p.sgkEmployee -= d.slip.lines.filter((l) => l.code === "sgk_employee" || l.code === "unemployment_employee").reduce((n, l) => n + l.amount, 0);
        p.employerCost += d.slip.employerCost;
        p.taxBase = d.slip.cumulativeTaxBase;
        people.set(s.person, p);
      }
    }
    access(who, "report", null, null, `cost ${year}`);
    return {
      year: Number(year),
      currency: "TRY" as const,
      months: runs.map((r) => ({ month: r.month, state: r.state, people: r.people, totals: totalsOfRow(r) })),
      departments: [...departments.values()]
        .map((d) => ({ id: d.id, name: d.name, people: d.people.size, gross: d.gross, employerCost: d.employerCost }))
        .sort((a, b) => b.employerCost - a.employerCost),
      people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, "tr")),
    };
  }

  function accessLog(who: Actor, query: URLSearchParams) {
    if (!atLeast(who.role, "admin")) throw forbidden("The access log needs the admin role.");
    const limit = Math.min(500, Math.max(1, Number(query.get("limit") ?? 100) || 100));
    return {
      entries: q<{
        at: string;
        by_id: string | null;
        by_name: string;
        role: string;
        action: string;
        run_id: string | null;
        person: string | null;
        detail: string | null;
      }>("SELECT * FROM access_log ORDER BY id DESC LIMIT ?", limit).map((e) => ({
        at: e.at,
        by: { id: e.by_id, name: e.by_name, role: e.role },
        action: e.action,
        run: e.run_id,
        person: e.person,
        detail: e.detail,
      })),
    };
  }

  // ------------------------------------------------------------------ the caller

  function me(who: Actor) {
    const last = who.email
      ? one<SlipRow & { month: string }>(
          "SELECT s.*, r.month FROM slips s JOIN runs r ON r.id = s.run_id WHERE s.email = ? AND r.state IN ('approved', 'paid') ORDER BY r.month DESC LIMIT 1",
          who.email,
        )
      : undefined;
    return {
      member: { id: who.id, name: who.name, email: who.email, role: who.role },
      person: last ? { person: last.person, name: last.name, employeeId: last.employee_id, department: last.department } : null,
    };
  }

  function summary(who: Actor) {
    const mine = who.email
      ? one<{ n: number }>("SELECT COUNT(*) AS n FROM slips s JOIN runs r ON r.id = s.run_id WHERE s.email = ? AND r.state IN ('approved', 'paid')", who.email)!
          .n
      : 0;
    const latest = who.email
      ? one<{ month: string }>(
          "SELECT r.month FROM slips s JOIN runs r ON r.id = s.run_id WHERE s.email = ? AND r.state IN ('approved', 'paid') ORDER BY r.month DESC LIMIT 1",
          who.email,
        )
      : undefined;
    const finance = isViewer(who)
      ? (() => {
          const states = Object.fromEntries(RUN_STATES.map((s) => [s, 0])) as Record<RunState, number>;
          for (const r of q<{ state: RunState; n: number }>("SELECT state, COUNT(*) AS n FROM runs GROUP BY state")) states[r.state] = r.n;
          const open = q<RunRow>("SELECT * FROM runs WHERE state = 'submitted'");
          return {
            runs: states,
            toApprove: open.filter((r) => mayApprove(who, r)).length,
            openLines: q<AdjustmentRow>("SELECT * FROM adjustments").filter((a) => {
              const r = one<{ state: string }>("SELECT state FROM runs WHERE month = ?", a.month);
              return !r || r.state === "draft";
            }).length,
            nextMonth: openMonth(null),
          };
        })()
      : null;
    return { payslips: mine, latest: latest?.month ?? null, finance };
  }

  // ------------------------------------------------------------------ for exports

  /** A locked or any run's payslips with what they were calculated from, for the files finance takes out. */
  function runSlips(r: RunRow) {
    return q<SlipRow>("SELECT * FROM slips WHERE run_id = ? ORDER BY name COLLATE NOCASE", r.id).map((s) => ({ row: s, data: dataOf(s) }));
  }

  // ------------------------------------------------------------------ the background

  let ticking = false;
  async function tick() {
    if (ticking || !config) return;
    ticking = true;
    try {
      await markExpenses();
    } catch (err) {
      log("error", "background work failed", { error: String(err) });
    } finally {
      ticking = false;
    }
  }

  function integrations() {
    const c = config;
    const state = (k: keyof typeof links, on: boolean, extra: Record<string, unknown> = {}) => ({ configured: on, ...links[k], ...extra });
    return {
      hr: state("hr", !!c?.hr, { url: c?.hr?.url ?? null, filePeople: c?.people.length ?? 0 }),
      time: state("time", !!c?.time, { url: c?.time?.url ?? null }),
      expenses: state("expenses", !!c?.expenses, {
        url: c?.expenses?.url ?? null,
        waiting: one<{ n: number }>("SELECT COUNT(*) AS n FROM expense_batches WHERE state = 'marking'")!.n,
      }),
    };
  }

  function gauges() {
    const runs: Record<string, number> = {};
    for (const r of q<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM runs GROUP BY state")) runs[r.state] = r.n;
    const latest = one<{ people: number }>("SELECT people FROM runs ORDER BY month DESC LIMIT 1");
    return {
      runs,
      people: latest?.people ?? 0,
      expensesWaiting: one<{ n: number }>("SELECT COUNT(*) AS n FROM expense_batches WHERE state = 'marking'")!.n,
      links: Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.error ? 0 : 1])),
      rulesUnchecked: config ? (rulesFor(config, Number(today().slice(0, 4)))?.checked === false ? 1 : 0) : 0,
      counters,
    };
  }

  return {
    store,
    keyring,
    config: () => config,
    cfg,
    today,
    setConfig,
    settings,
    items,
    access,
    event,
    count,
    counters,
    isFinance,
    isViewer,
    mustRun,
    findSlip,
    runSlips,
    departmentName,
    listRuns,
    createRun,
    calculateRun,
    getRun,
    submit,
    approve,
    sendBack,
    markPaid,
    removeRun,
    markExpenses,
    getSlip,
    slipOut,
    myPayslips,
    myPayslip,
    listAdjustments,
    createAdjustment,
    removeAdjustment,
    peopleList,
    costReport,
    accessLog,
    me,
    summary,
    tick,
    integrations,
    gauges,
  };
}
export type Payroll = ReturnType<typeof createPayroll>;
export type SlipOut = ReturnType<Payroll["slipOut"]>;
