// The UI is an ordinary client of the public API (ADR 0014, 0018). Types follow openapi.json. Every amount is a whole
// number of kuruş, as the API gives it; the pages never work out pay themselves.

export interface ProductLink {
  id: string;
  url: string;
}

export type RunState = "draft" | "submitted" | "approved" | "paid";
export type Level = "error" | "warning" | "info";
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

export interface Ref {
  id: string;
  name: string;
}

export interface Me {
  member: { id: string; name: string; email: string | null; role: string };
  person: { person: string; name: string; employeeId: string | null; department: string | null } | null;
}

export interface Summary {
  payslips: number;
  latest: string | null;
  finance: { runs: Record<RunState, number>; toApprove: number; openLines: number; nextMonth: string } | null;
}

export interface Flag {
  code: FlagCode;
  level: Level;
  detail?: string;
}

export interface RunProblem {
  code: "rules-unchecked" | "hr-failed" | "time-failed" | "expenses-failed" | "expenses-unmatched" | "nobody" | "not-calculated";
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
  sgkDue: number;
  taxDue: number;
}

export interface Run {
  id: string;
  month: string;
  state: RunState;
  payDate: string;
  people: number;
  rules: { year: number; checked: boolean };
  totals: Totals | null;
  previous: { month: string; state: RunState; people: number; totals: Totals | null } | null;
  problems: RunProblem[];
  checks: { errors: number; warnings: number; joiners: number; leavers: number };
  createdBy: string;
  createdAt: string;
  calculatedAt: string | null;
  calculatedBy: string | null;
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  paidBy: string | null;
  paidAt: string | null;
  paidOn: string | null;
  canEdit: boolean;
  canApprove: boolean;
}

export interface SlipSummary {
  person: string;
  name: string;
  email: string | null;
  employeeId: string | null;
  department: Ref | null;
  days: number;
  gross: number;
  deductions: number;
  net: number;
  paid: number;
  employerCost: number;
  previous: { net: number; gross: number } | null;
  flags: Flag[];
}

export interface Source {
  state: "linked" | "file" | "off" | "failed";
  people: number;
  error: string | null;
}

export interface RunDetail extends Run {
  sources: Partial<Record<"hr" | "time" | "expenses", Source>>;
  slips: SlipSummary[];
  gone: Array<{ person: string; name: string; email: string | null }>;
  expenseBatches: Array<{ id: string; number: string; total: number; state: "included" | "marking" | "marked"; error: string | null }>;
  history: Array<{ at: string; by: { id: string | null; name: string }; action: string; text: string | null }>;
}

export interface Line {
  code: string;
  kind: "earning" | "deduction" | "tax" | "employer" | "payment";
  label: string;
  amount: number;
  base?: number;
  rate?: number;
  quantity?: number;
  unit?: "days" | "hours";
  name?: string;
  corrects?: string;
  note?: string;
  agreedNet?: number;
  previous: number | null;
}

export interface Payslip {
  run: { id: string; month: string; state: RunState; payDate: string; approvedBy: string | null; approvedAt: string | null; rulesYear: number };
  person: string;
  name: string;
  email: string | null;
  employeeId: string | null;
  nationalId: string | null;
  department: Ref | null;
  start: string;
  end: string | null;
  iban: string | null;
  language: "en" | "tr" | "de";
  days: number;
  lines: Line[];
  gross: number;
  net: number;
  paid: number;
  sgkBase: number;
  taxBase: number;
  cumulativeTaxBase: number;
  incomeTax: number;
  stampTax: number;
  employerCost: number;
  bracket: number;
  flags: Flag[];
  inputs: {
    pay: { amount: number; period: "month" | "hour" | "year"; basis: "gross" | "net" } | null;
    leave: Array<{ type: string; paid: boolean; days: number }>;
    unpaidDays: number;
    hours: number | null;
    pendingHours: number;
    overtime: Array<{ kind: string; hours: number }>;
    expenses: Array<{ batch: string; number: string; amount: number; claims: string[] }>;
    ytdBefore: number;
  };
  previous: { month: string; gross: number; net: number; paid: number } | null;
  canCorrect: boolean;
}

export interface MyPayslip {
  run: string;
  month: string;
  payDate: string;
  state: "approved" | "paid";
  gross: number;
  net: number;
  paid: number;
}

export interface Item {
  id: string;
  name: string;
  kind: "earning" | "deduction";
  sgk: boolean;
  incomeTax: boolean;
  stamp: boolean;
  account: string | null;
}

export interface Person {
  person: string;
  name: string;
  email: string | null;
  employeeId: string | null;
  department: string | null;
  lastMonth: string | null;
}

export interface Adjustment {
  id: string;
  person: string;
  name: string;
  email: string | null;
  item: { id: string; name: string; kind: "earning" | "deduction"; inFile: boolean };
  amount: number;
  month: string;
  corrects: string | null;
  note: string | null;
  state: "open" | "applied";
  createdBy: string;
  createdAt: string;
}

export interface CostReport {
  year: number;
  months: Array<{ month: string; state: RunState; people: number; totals: Totals | null }>;
  departments: Array<{ id: string | null; name: string; people: number; gross: number; employerCost: number }>;
  people: Array<{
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
  }>;
}

export interface LinkState {
  configured: boolean;
  url: string | null;
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

export interface Integrations {
  hr: LinkState & { filePeople: number };
  time: LinkState;
  expenses: LinkState & { waiting: number };
}

export interface YearRules {
  year: number;
  checked: boolean;
  minimumWage: Array<{ from: number; amount: number }>;
  sgk: {
    employee: number;
    unemploymentEmployee: number;
    employer: number;
    unemploymentEmployer: number;
    employerDiscount: number;
    ceiling: { times: number } | { amount: number };
  };
  incomeTax: { brackets: Array<{ upto: number | null; rate: number }>; minimumWageExemption: boolean };
  stampTax: { rate: number; minimumWageExemption: boolean };
}

export interface Settings {
  file: { path: string; appliedAt: string | null; error: string | null; warnings: string[] } | null;
  yaml: string;
  config: {
    timeZone: string;
    language: string;
    company: { name: string; taxNumber: string | null; sgkNumber: string | null; iban: string | null; bic: string | null };
    pay: { day: number | "last"; basis: "gross" | "net"; net: string[]; hoursPerMonth: number; overtime: Record<string, number>; leavePayout: boolean };
    missingDayCodes: Record<string, string>;
    items: Item[];
    rules: YearRules[];
    approval: { fourEyes: boolean };
    compareThreshold: number;
    bank: { format: "csv" | "pain.001"; description: string };
    accounts: { expense: string; departments: Record<string, string>; net: string; tax: string; sgk: string };
    exports: { separator: string; decimal: string };
    departments: Ref[];
    people: number;
    hr: { url: string; token: string } | null;
    time: { url: string; token: string } | null;
    expenses: { url: string; token: string } | null;
  } | null;
}

export class Unauthorized extends Error {}
/** The signed-in owner or admin has no second factor yet; the sign-in gate asks for one. */
export class MfaSetupRequired extends Error {}
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// The session is an HttpOnly cookie set by sign-in (@openasy/auth); the browser sends it, nothing is stored here.
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; detail?: string };
    if (res.status === 401) throw new Unauthorized(problem.detail);
    if (problem.code === "mfa-setup-required") throw new MfaSetupRequired(problem.detail);
    throw new ApiError(problem.detail ?? `${path}: ${res.status}`, res.status);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}
