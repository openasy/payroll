// Payroll's settings, from one YAML file (PAYROLL_CONFIG): the company, how pay is worked out (pay day, gross or net
// pay, hours in a month, overtime rates, leave paid out on leaving), the pay items one-off lines use, the rules and
// rates of each year (minimum wage, SGK, income tax brackets, stamp tax and the minimum wage exemption), approval, the
// bank file, the accountant's accounts and exports, the people used when HR is not linked, and the links to HR, Time
// and Expenses. As in the other products, the file is the only way in: no screen or API route changes these. It is
// applied whole or not at all, read again within a minute of a change, and a file with a mistake leaves the last good
// version in place. Runs, payslips and adjustments are kept in the database.
//
// Payroll does not guess rates. The defaults below are a sample of Türkiye's rules for 2025 and 2026, marked
// `checked: false`: a run of a year whose rules are not checked is calculated but cannot be approved.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parse } from "yaml";
import { iban as checkIban, parseAmount, parseRate, PERCENT, tckn, vkn } from "./money.ts";

export type Language = "en" | "tr" | "de";
export const LANGUAGES: Language[] = ["en", "tr", "de"];

export interface PayItem {
  id: string;
  name: string;
  kind: "earning" | "deduction";
  /** An earning that counts toward the SGK base, the income tax base and the stamp tax. Deductions are after tax. */
  sgk: boolean;
  incomeTax: boolean;
  stamp: boolean;
  /** The accountant's account for a deduction (or an earning's own expense account), such as 196 for advances. */
  account: string | null;
}

export interface Bracket {
  /** The top of the bracket in kuruş, on the year's cumulative income tax base; null for the last. */
  upto: number | null;
  rate: number;
}

export interface YearRules {
  year: number;
  /** Someone has checked these against the year's announcements; a run is approved only when true. */
  checked: boolean;
  /** The gross monthly minimum wage, in kuruş, by the month it starts (1 to 12). */
  minimumWage: Array<{ from: number; amount: number }>;
  sgk: {
    employee: number;
    unemploymentEmployee: number;
    employer: number;
    unemploymentEmployer: number;
    /** The Treasury's discount on the employer's share (5 points), when the workplace has it. */
    employerDiscount: number;
    /** The top of the SGK base: a multiple of the minimum wage (in hundredths) or an amount in kuruş. */
    ceiling: { times: number } | { amount: number };
  };
  incomeTax: { brackets: Bracket[]; minimumWageExemption: boolean };
  stampTax: { rate: number; minimumWageExemption: boolean };
}

export interface Person {
  email: string;
  name: string;
  employeeId: string | null;
  nationalId: string | null;
  department: string | null;
  start: string;
  end: string | null;
  /** In kuruş: a month's, an hour's or a year's pay, by period. */
  salary: number;
  period: "month" | "hour" | "year";
  iban: string | null;
}

export type BankFormat = "csv" | "pain.001";

export interface Link {
  url: string;
  token: string;
}

export interface Config {
  timeZone: string;
  language: Language;
  company: { name: string; taxNumber: string | null; sgkNumber: string | null; iban: string | null; bic: string | null };
  pay: {
    /** The day of the month pay goes out; "last" for the month's last day. */
    day: number | "last";
    basis: "gross" | "net";
    /** People paid an agreed net amount whatever basis says, by email or employee number. */
    net: string[];
    hoursPerMonth: number;
    /** Overtime kinds Time sends, and what an hour of each pays, as a share of the hourly rate. */
    overtime: Record<string, number>;
    /** On leaving, pay the annual leave balance HR gives (İş Kanunu md. 59). */
    leavePayout: boolean;
  };
  /** The SGK code for days missing for each leave type (eksik gün nedeni), with `default` for the rest. */
  missingDayCodes: Record<string, string>;
  items: PayItem[];
  rules: YearRules[];
  approval: { fourEyes: boolean };
  /** A payslip whose net changed by more than this share from last month is shown to check. */
  compareThreshold: number;
  bank: { format: BankFormat; description: string };
  accounts: { expense: string; departments: Record<string, string>; net: string; tax: string; sgk: string };
  exports: { separator: ";" | "," | "\t"; decimal: "," | "." };
  departments: Array<{ id: string; name: string }>;
  people: Person[];
  /** Income tax base already used this year before Payroll, by email or employee number. */
  opening: Array<{ who: string; year: number; taxBase: number }>;
  hr: Link | null;
  time: Link | null;
  expenses: Link | null;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
const TOP = [
  "time_zone",
  "language",
  "company",
  "pay",
  "leave",
  "items",
  "rules",
  "approval",
  "compare",
  "bank",
  "accounts",
  "exports",
  "departments",
  "people",
  "opening",
  "hr",
  "time",
  "expenses",
];
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function keys(v: Record<string, unknown>, at: string, allowed: string[]) {
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`${at}: unknown ${extra.join(", ")}; it takes ${allowed.join(", ")}.`);
}

function text(v: unknown, at: string, max = 80): string {
  if ((typeof v !== "string" && typeof v !== "number") || !String(v).trim() || String(v).length > max)
    throw new Error(`${at} is a text of 1 to ${max} characters.`);
  return String(v).trim();
}
const optText = (v: unknown, at: string, max = 80) => (v === undefined || v === null ? null : text(v, at, max));

function env(v: unknown, at: string): string {
  if (typeof v !== "string" || !ENV.test(v))
    throw new Error(`${at} is the name of an environment variable, such as PAYROLL_HR_TOKEN, never the secret itself.`);
  return v;
}

function rate(v: unknown, at: string, max = 100): number {
  const r = parseRate(v);
  if (r === null || r > max * 10_000) throw new Error(`${at} is a rate from 0% to ${max}%, such as 14% or 0.759%.`);
  return r;
}

/** A TRY amount in the file, in kuruş. */
function lira(v: unknown, at: string): number {
  const a = parseAmount(v);
  if (a === null || a < 0) throw new Error(`${at} is an amount in TRY, such as 33030 or 33030.50.`);
  return a;
}

function bool(v: unknown, at: string, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") throw new Error(`${at} is true or false.`);
  return v;
}

function isDay(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
}
function dayOf(v: unknown, at: string): string {
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : v;
  if (!isDay(s)) throw new Error(`${at} is a day, YYYY-MM-DD.`);
  return s;
}

/** An address of another product: https://, or http:// inside the install (localhost, or a host without dots). */
function baseUrl(raw: unknown, at: string): string {
  const url = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  const inside = url && (/^(localhost|127\.0\.0\.1)$/.test(url.hostname) || !url.hostname.includes("."));
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && inside)) || url.search || url.hash)
    throw new Error(`${at} is an https:// address, such as https://hr.example.com (http:// only for a host without dots, such as http://hr:8080).`);
  return url.origin + url.pathname.replace(/\/$/, "");
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
function email(v: unknown, at: string): string {
  if (typeof v !== "string" || !EMAIL.test(v.trim()) || v.length > 254) throw new Error(`${at} is an email address.`);
  return v.trim().toLowerCase();
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_ITEMS: PayItem[] = [
  { id: "bonus", name: "Bonus", kind: "earning", sgk: true, incomeTax: true, stamp: true, account: null },
  { id: "commission", name: "Commission", kind: "earning", sgk: true, incomeTax: true, stamp: true, account: null },
  { id: "notice", name: "Notice pay", kind: "earning", sgk: false, incomeTax: true, stamp: true, account: null },
  { id: "severance", name: "Severance pay", kind: "earning", sgk: false, incomeTax: false, stamp: true, account: null },
  { id: "advance", name: "Advance", kind: "deduction", sgk: false, incomeTax: false, stamp: false, account: "196" },
  { id: "garnishment", name: "Garnishment", kind: "deduction", sgk: false, incomeTax: false, stamp: false, account: "335.90" },
];

/** A correction of a locked month: an earning (or, negative, less of one) that counts like pay. Always there. */
export const CORRECTION: PayItem = { id: "correction", name: "Correction", kind: "earning", sgk: true, incomeTax: true, stamp: true, account: null };

// A sample of Türkiye's rules, to be checked against the Resmî Gazete, GİB and SGK each year before it is used.
const SAMPLE_RULES = `
2025:
  checked: false
  minimum_wage: 26005.50
  sgk: { employee: 14%, unemployment_employee: 1%, employer: 20.75%, unemployment_employer: 2%, employer_discount: 5%, ceiling: 7.5x }
  income_tax:
    brackets: [{ upto: 158000, rate: 15% }, { upto: 330000, rate: 20% }, { upto: 1200000, rate: 27% }, { upto: 4300000, rate: 35% }, { rate: 40% }]
    minimum_wage_exemption: true
  stamp_tax: { rate: 0.759%, minimum_wage_exemption: true }
2026:
  checked: false
  minimum_wage: 33030.00
  sgk: { employee: 14%, unemployment_employee: 1%, employer: 21.75%, unemployment_employer: 2%, employer_discount: 5%, ceiling: 7.5x }
  income_tax:
    brackets: [{ upto: 190000, rate: 15% }, { upto: 400000, rate: 20% }, { upto: 1500000, rate: 27% }, { upto: 5300000, rate: 35% }, { rate: 40% }]
    minimum_wage_exemption: true
  stamp_tax: { rate: 0.759%, minimum_wage_exemption: true }
`;

function rulesOf(v: unknown): YearRules[] {
  if (!isObj(v) || !Object.keys(v).length || Object.keys(v).length > 30)
    throw new Error("rules is a map of years to their rates, such as 2026: { minimum_wage, sgk, income_tax, stamp_tax }.");
  const out: YearRules[] = [];
  for (const [y, r] of Object.entries(v)) {
    const at = `rules.${y}`;
    if (!/^20\d{2}$/.test(y)) throw new Error(`${at}: a year is four digits, such as 2026.`);
    if (!isObj(r)) throw new Error(`${at} is a map with checked, minimum_wage, sgk, income_tax and stamp_tax.`);
    keys(r, at, ["checked", "minimum_wage", "sgk", "income_tax", "stamp_tax"]);
    // The minimum wage: one amount for the year, or the amount from each month it changed.
    let minimumWage: YearRules["minimumWage"];
    if (isObj(r.minimum_wage)) {
      minimumWage = Object.entries(r.minimum_wage).map(([m, a]) => {
        const from = Number(m);
        if (!/^\d{1,2}$/.test(m) || from < 1 || from > 12) throw new Error(`${at}.minimum_wage: ${m} is a month, 1 to 12.`);
        return { from, amount: lira(a, `${at}.minimum_wage.${m}`) };
      });
      minimumWage.sort((a, b) => a.from - b.from);
      if (minimumWage[0]?.from !== 1) throw new Error(`${at}.minimum_wage starts in month 1.`);
    } else minimumWage = [{ from: 1, amount: lira(r.minimum_wage, `${at}.minimum_wage`) }];
    if (minimumWage.some((m) => m.amount < 100_00)) throw new Error(`${at}.minimum_wage is the gross monthly minimum wage, such as 33030.00.`);

    const s = r.sgk;
    if (!isObj(s)) throw new Error(`${at}.sgk is a map with employee, unemployment_employee, employer, unemployment_employer, employer_discount and ceiling.`);
    keys(s, `${at}.sgk`, ["employee", "unemployment_employee", "employer", "unemployment_employer", "employer_discount", "ceiling"]);
    const req = (k: string) => {
      if (s[k] === undefined) throw new Error(`${at}.sgk.${k} is required.`);
      return rate(s[k], `${at}.sgk.${k}`, 50);
    };
    const c = s.ceiling;
    const times = typeof c === "string" ? /^(\d{1,2}(?:\.\d{1,2})?)\s*x$/.exec(c.trim()) : null;
    const ceiling: YearRules["sgk"]["ceiling"] | null = times
      ? { times: Math.round(Number(times[1]) * 100) }
      : c === undefined
        ? null
        : { amount: lira(c, `${at}.sgk.ceiling`) };
    if (!ceiling || ("times" in ceiling && ceiling.times < 100))
      throw new Error(`${at}.sgk.ceiling is a multiple of the minimum wage, such as 7.5x, or an amount.`);
    const sgk = {
      employee: req("employee"),
      unemploymentEmployee: req("unemployment_employee"),
      employer: req("employer"),
      unemploymentEmployer: req("unemployment_employer"),
      employerDiscount: s.employer_discount === undefined ? 0 : rate(s.employer_discount, `${at}.sgk.employer_discount`, 50),
      ceiling,
    };
    if (sgk.employerDiscount > sgk.employer) throw new Error(`${at}.sgk.employer_discount is more than the employer's share.`);

    const it = r.income_tax;
    if (!isObj(it)) throw new Error(`${at}.income_tax is a map with brackets and minimum_wage_exemption.`);
    keys(it, `${at}.income_tax`, ["brackets", "minimum_wage_exemption"]);
    if (!Array.isArray(it.brackets) || it.brackets.length < 1 || it.brackets.length > 10)
      throw new Error(`${at}.income_tax.brackets is a list such as [{ upto: 190000, rate: 15% }, ..., { rate: 40% }].`);
    let last = 0;
    const brackets = it.brackets.map((b, i): Bracket => {
      const bat = `${at}.income_tax.brackets[${i}]`;
      if (!isObj(b)) throw new Error(`${bat} is { upto, rate }.`);
      keys(b, bat, ["upto", "rate"]);
      const isLast = i === (it.brackets as unknown[]).length - 1;
      if (isLast !== (b.upto === undefined || b.upto === null)) throw new Error(`${bat}: every bracket but the last has upto; the last has none.`);
      const upto = isLast ? null : lira(b.upto, `${bat}.upto`);
      if (upto !== null && upto <= last) throw new Error(`${bat}.upto is more than the bracket before.`);
      if (upto !== null) last = upto;
      return { upto, rate: rate(b.rate, `${bat}.rate`, 60) };
    });

    const st = r.stamp_tax;
    if (!isObj(st)) throw new Error(`${at}.stamp_tax is a map with rate and minimum_wage_exemption.`);
    keys(st, `${at}.stamp_tax`, ["rate", "minimum_wage_exemption"]);
    out.push({
      year: Number(y),
      checked: bool(r.checked, `${at}.checked`, false),
      minimumWage,
      sgk,
      incomeTax: { brackets, minimumWageExemption: bool(it.minimum_wage_exemption, `${at}.income_tax.minimum_wage_exemption`, true) },
      stampTax: {
        rate: rate(st.rate, `${at}.stamp_tax.rate`, 5),
        minimumWageExemption: bool(st.minimum_wage_exemption, `${at}.stamp_tax.minimum_wage_exemption`, true),
      },
    });
  }
  return out.sort((a, b) => a.year - b.year);
}

/** Reads the file's text. Throws with the field at fault, so one message says what to fix. */
export function parseConfig(raw: string): Config {
  let doc: unknown;
  try {
    doc = parse(raw);
  } catch (err) {
    throw new Error(`Not valid YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isObj(doc)) throw new Error(`The file is a map of ${TOP.join(", ")}.`);
  keys(doc, "The file", TOP);

  const timeZone = doc.time_zone === undefined ? "Europe/Istanbul" : text(doc.time_zone, "time_zone", 64);
  if (!validTimeZone(timeZone)) throw new Error(`time_zone: ${timeZone} is not a time zone, such as Europe/Istanbul.`);
  const language = doc.language ?? "tr";
  if (!LANGUAGES.includes(language as Language)) throw new Error("language is en, tr or de: the payslips' language when the reader's is not known.");

  const co = doc.company ?? {};
  if (!isObj(co)) throw new Error("company is a map with name, tax_number, sgk_number, iban and bic.");
  keys(co, "company", ["name", "tax_number", "sgk_number", "iban", "bic"]);
  const taxNumber = optText(co.tax_number, "company.tax_number", 10);
  if (taxNumber && !vkn(taxNumber)) throw new Error("company.tax_number is the company's VKN, 10 digits with its check digit.");
  const sgkNumber = optText(co.sgk_number, "company.sgk_number", 40);
  if (sgkNumber && !/^[\d\s.-]{10,40}$/.test(sgkNumber)) throw new Error("company.sgk_number is the workplace's SGK number (işyeri sicil numarası), digits.");
  const companyIban = co.iban === undefined || co.iban === null ? null : checkIban(String(co.iban));
  if (co.iban !== undefined && co.iban !== null && !companyIban)
    throw new Error("company.iban is the account pay goes out from, an IBAN with its check digits.");
  const bic = optText(co.bic, "company.bic", 11);
  if (bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) throw new Error("company.bic is the bank's BIC (SWIFT code), 8 or 11 characters.");
  const company = { name: co.name === undefined ? "Company" : text(co.name, "company.name", 140), taxNumber, sgkNumber, iban: companyIban, bic };

  // How pay is worked out.
  const p = doc.pay ?? {};
  if (!isObj(p)) throw new Error("pay is a map with day, basis, net, hours_per_month, overtime and leave_payout.");
  keys(p, "pay", ["day", "basis", "net", "hours_per_month", "overtime", "leave_payout"]);
  const payDay = p.day === undefined ? 25 : p.day === "last" ? "last" : Number(p.day);
  if (payDay !== "last" && !(Number.isInteger(payDay) && payDay >= 1 && payDay <= 28)) throw new Error("pay.day is the day pay goes out, 1 to 28, or last.");
  const basis = p.basis ?? "gross";
  if (basis !== "gross" && basis !== "net") throw new Error("pay.basis is gross (salaries in HR are gross) or net (they are the agreed net).");
  if (p.net !== undefined && (!Array.isArray(p.net) || p.net.length > 5000))
    throw new Error("pay.net is a list of the people paid an agreed net, by email or employee number.");
  const net = ((p.net as unknown[] | undefined) ?? []).map((x, i) => text(x, `pay.net[${i}]`, 254).toLowerCase());
  const hoursPerMonth = p.hours_per_month === undefined ? 225 : Number(p.hours_per_month);
  if (!(Number.isInteger(hoursPerMonth) && hoursPerMonth >= 100 && hoursPerMonth <= 300))
    throw new Error("pay.hours_per_month is 100 to 300; 225 in Türkiye (7.5 hours a day, 30 days).");
  const overtime: Record<string, number> = {};
  const ot = p.overtime ?? { overtime: "150%", extra: "125%", holiday: "100%" };
  if (!isObj(ot) || Object.keys(ot).length > 20)
    throw new Error("pay.overtime is a map of the kinds of hours Time sends to what an hour pays, such as overtime: 150%.");
  for (const [k, v] of Object.entries(ot)) {
    if (!ID.test(k)) throw new Error(`pay.overtime.${k}: a kind is up to 32 lowercase letters, digits, _ and -.`);
    overtime[k] = rate(v, `pay.overtime.${k}`, 500);
  }

  // The SGK codes for missing days.
  const lv = doc.leave ?? {};
  if (!isObj(lv)) throw new Error("leave is a map with missing_day_codes.");
  keys(lv, "leave", ["missing_day_codes"]);
  const codes = lv.missing_day_codes ?? { sick: "01", unpaid: "05", default: "13" };
  if (!isObj(codes)) throw new Error('leave.missing_day_codes is a map of leave types to SGK\'s code for the missing days, such as unpaid: "05".');
  const missingDayCodes: Record<string, string> = {};
  for (const [k, v] of Object.entries(codes)) {
    const c = text(v, `leave.missing_day_codes.${k}`, 2);
    if (!/^\d{2}$/.test(c)) throw new Error(`leave.missing_day_codes.${k} is a two-digit code in quotes, such as "05".`);
    missingDayCodes[k] = c;
  }
  missingDayCodes.default ??= "13";

  // Pay items for one-off lines.
  const items: PayItem[] = [];
  const is = doc.items ?? null;
  if (is === null) items.push(...DEFAULT_ITEMS);
  else {
    if (!isObj(is) || Object.keys(is).length > 60) throw new Error("items is a map of up to 60 pay items, such as bonus: { name: Bonus, kind: earning }.");
    for (const [id, v] of Object.entries(is)) {
      const at = `items.${id}`;
      if (!ID.test(id) || id === CORRECTION.id) throw new Error(`${at}: an item id is up to 32 lowercase letters, digits, _ and -, and not correction.`);
      const it = v ?? {};
      if (!isObj(it)) throw new Error(`${at} is a map with name, kind, sgk, income_tax, stamp and account.`);
      keys(it, at, ["name", "kind", "sgk", "income_tax", "stamp", "account"]);
      const kind = it.kind ?? "earning";
      if (kind !== "earning" && kind !== "deduction") throw new Error(`${at}.kind is earning or deduction.`);
      const earning = kind === "earning";
      const item: PayItem = {
        id,
        name: it.name === undefined ? id.charAt(0).toUpperCase() + id.slice(1) : text(it.name, `${at}.name`, 60),
        kind,
        sgk: bool(it.sgk, `${at}.sgk`, earning),
        incomeTax: bool(it.income_tax, `${at}.income_tax`, earning),
        stamp: bool(it.stamp, `${at}.stamp`, earning),
        account: optText(it.account, `${at}.account`, 40),
      };
      if (!earning && (item.sgk || item.incomeTax || item.stamp))
        throw new Error(`${at}: a deduction is taken after tax; sgk, income_tax and stamp are for earnings.`);
      items.push(item);
    }
  }

  const rules = rulesOf(doc.rules ?? parse(SAMPLE_RULES));

  const ap = doc.approval ?? {};
  if (!isObj(ap)) throw new Error("approval is a map with four_eyes.");
  keys(ap, "approval", ["four_eyes"]);
  const cmp = doc.compare ?? {};
  if (!isObj(cmp)) throw new Error("compare is a map with threshold.");
  keys(cmp, "compare", ["threshold"]);

  const bk = doc.bank ?? {};
  if (!isObj(bk)) throw new Error("bank is a map with format and description.");
  keys(bk, "bank", ["format", "description"]);
  const format = bk.format ?? "csv";
  if (format !== "csv" && format !== "pain.001") throw new Error("bank.format is csv or pain.001 (ISO 20022 credit transfers).");
  if (format === "pain.001" && !companyIban) throw new Error("bank.format pain.001 needs company.iban, the account pay goes out from.");
  const description = bk.description === undefined ? "Maaş {month}" : text(bk.description, "bank.description", 100);

  const ac = doc.accounts ?? {};
  if (!isObj(ac)) throw new Error("accounts is a map with expense, departments, net, tax and sgk.");
  keys(ac, "accounts", ["expense", "departments", "net", "tax", "sgk"]);
  const deptAccounts: Record<string, string> = {};
  if (ac.departments !== undefined) {
    if (!isObj(ac.departments)) throw new Error('accounts.departments is a map of department ids to their expense account, such as engineering: "760.01".');
    for (const [d, a] of Object.entries(ac.departments)) deptAccounts[d] = text(a, `accounts.departments.${d}`, 40);
  }
  const acct = (k: string, fallback: string) => (ac[k] === undefined ? fallback : text(ac[k], `accounts.${k}`, 40));
  const accounts = { expense: acct("expense", "770"), departments: deptAccounts, net: acct("net", "335"), tax: acct("tax", "360"), sgk: acct("sgk", "361") };

  const ex = doc.exports ?? {};
  if (!isObj(ex)) throw new Error("exports is a map with separator and decimal.");
  keys(ex, "exports", ["separator", "decimal"]);
  const separator = ex.separator === undefined ? ";" : ex.separator === "tab" ? "\t" : ex.separator;
  if (separator !== ";" && separator !== "," && separator !== "\t") throw new Error('exports.separator is ";", "," or tab.');
  const decimal = ex.decimal ?? ",";
  if (decimal !== "," && decimal !== ".") throw new Error('exports.decimal is "," or ".".');
  if (separator === decimal) throw new Error("exports.separator and exports.decimal must differ.");

  // Departments and people, for when HR is not linked.
  const departments: Config["departments"] = [];
  const ds = doc.departments ?? {};
  if (!isObj(ds) || Object.keys(ds).length > 200) throw new Error("departments is a map of up to 200 department ids to names, such as sales: Sales.");
  for (const [id, v] of Object.entries(ds)) {
    if (!ID.test(id)) throw new Error(`departments.${id}: a department id is up to 32 lowercase letters, digits, _ and -.`);
    departments.push({ id, name: v === null ? id : text(v, `departments.${id}`, 60) });
  }
  const people: Person[] = [];
  const ps = doc.people ?? {};
  if (!isObj(ps) || Object.keys(ps).length > 5000)
    throw new Error("people is a map of emails to { name, employee_id, national_id, department, start, end, salary, period, iban }.");
  for (const [who, v] of Object.entries(ps)) {
    const at = `people.${who}`;
    const e = email(who, at);
    if (!isObj(v)) throw new Error(`${at} is a map with name, employee_id, national_id, department, start, end, salary, period and iban.`);
    keys(v, at, ["name", "employee_id", "national_id", "department", "start", "end", "salary", "period", "iban"]);
    const nationalId = optText(v.national_id, `${at}.national_id`, 11);
    if (nationalId && !tckn(nationalId)) throw new Error(`${at}.national_id is a T.C. kimlik number, 11 digits with its check digits.`);
    const personIban = v.iban === undefined || v.iban === null ? null : checkIban(String(v.iban));
    if (v.iban !== undefined && v.iban !== null && !personIban) throw new Error(`${at}.iban is an IBAN with its check digits.`);
    const period = v.period ?? "month";
    if (period !== "month" && period !== "hour" && period !== "year") throw new Error(`${at}.period is month, hour or year: what salary is for.`);
    const dept = optText(v.department, `${at}.department`, 32);
    if (dept && !departments.some((d) => d.id === dept)) throw new Error(`${at}.department: ${dept} is not under departments.`);
    const start = dayOf(v.start, `${at}.start`);
    const end = v.end === undefined || v.end === null ? null : dayOf(v.end, `${at}.end`);
    if (end && end < start) throw new Error(`${at}.end is before start.`);
    if (v.salary === undefined) throw new Error(`${at}.salary is required: the gross (or, with pay.basis net, the net) pay for the period.`);
    people.push({
      email: e,
      name: v.name === undefined ? e : text(v.name, `${at}.name`, 120),
      employeeId: optText(v.employee_id, `${at}.employee_id`, 40),
      nationalId,
      department: dept,
      start,
      end,
      salary: lira(v.salary, `${at}.salary`),
      period,
      iban: personIban,
    });
  }

  const opening: Config["opening"] = [];
  const op = doc.opening ?? {};
  if (!isObj(op)) throw new Error("opening is a map of emails or employee numbers to { year, tax_base }: the income tax base used this year before Payroll.");
  for (const [who, v] of Object.entries(op)) {
    const at = `opening.${who}`;
    if (!isObj(v)) throw new Error(`${at} is { year, tax_base }.`);
    keys(v, at, ["year", "tax_base"]);
    const year = Number(v.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error(`${at}.year is a year, such as 2026.`);
    opening.push({ who: who.toLowerCase(), year, taxBase: lira(v.tax_base, `${at}.tax_base`) });
  }

  const link = (v: unknown, at: string, token: string): Link | null => {
    if (v === undefined || v === null) return null;
    if (!isObj(v)) throw new Error(`${at} is a map with url and token.`);
    keys(v, at, ["url", "token"]);
    return { url: baseUrl(v.url, `${at}.url`), token: v.token === undefined ? token : env(v.token, `${at}.token`) };
  };

  return {
    timeZone,
    language: language as Language,
    company,
    pay: { day: payDay, basis, net, hoursPerMonth, overtime, leavePayout: bool(p.leave_payout, "pay.leave_payout", true) },
    missingDayCodes,
    items,
    rules,
    approval: { fourEyes: bool(ap.four_eyes, "approval.four_eyes", true) },
    compareThreshold: cmp.threshold === undefined ? 10 * 10_000 : rate(cmp.threshold, "compare.threshold"),
    bank: { format, description },
    accounts,
    exports: { separator, decimal },
    departments,
    people,
    opening,
    hr: link(doc.hr, "hr", "PAYROLL_HR_TOKEN"),
    time: link(doc.time, "time", "PAYROLL_TIME_TOKEN"),
    expenses: link(doc.expenses, "expenses", "PAYROLL_EXPENSES_TOKEN"),
  };
}

/** The pay item with this id, or the correction. */
export const itemOf = (c: Config, id: string): PayItem | undefined => (id === CORRECTION.id ? CORRECTION : c.items.find((i) => i.id === id));

/** The year's rules, or undefined when the file has none for it. */
export const rulesFor = (c: Config, year: number) => c.rules.find((r) => r.year === year);

/** The gross minimum wage of a month, in kuruş. */
export function minimumWageOf(r: YearRules, monthNumber: number): number {
  let amount = r.minimumWage[0]!.amount;
  for (const m of r.minimumWage) if (m.from <= monthNumber) amount = m.amount;
  return amount;
}

/** Things to fix that do not stop the file from being applied. */
export function configWarnings(c: Config, environment: Record<string, string | undefined>, thisYear: number): string[] {
  const w: string[] = [];
  const unset = (name: string) => !environment[name];
  if (c.hr && unset(c.hr.token)) w.push(`hr: ${c.hr.token} is not set, so people and pay are not read from HR.`);
  if (c.time && unset(c.time.token)) w.push(`time: ${c.time.token} is not set, so hours and overtime are not read from Time.`);
  if (c.expenses && unset(c.expenses.token)) w.push(`expenses: ${c.expenses.token} is not set, so approved expenses are not paid back with pay.`);
  for (const y of [thisYear, thisYear + 1]) {
    const r = rulesFor(c, y);
    if (!r && y === thisYear) w.push(`rules: there are no rules for ${y}; runs of ${y} cannot be calculated.`);
    else if (r && !r.checked)
      w.push(
        `rules.${y}: not checked yet. Check every rate against the year's announcements, then set checked: true; until then runs of ${y} cannot be approved.`,
      );
  }
  if (!c.hr && !c.people.length) w.push("people: there is nobody to pay. Link HR under hr, or list people in the file.");
  for (const d of Object.keys(c.accounts.departments))
    if (!c.departments.some((x) => x.id === d))
      w.push(`accounts.departments.${d}: there is no such department under departments${c.hr ? "; list it there with the name HR gives it" : ""}.`);
  if (!c.company.iban && c.bank.format === "csv") w.push("company.iban is not set: the bank file leaves the account pay goes out from empty.");
  for (const r of c.rules) {
    const top = r.incomeTax.brackets.at(-1)!.rate;
    if (r.sgk.employee + r.sgk.unemploymentEmployee >= PERCENT / 2 || top > PERCENT / 2) w.push(`rules.${r.year}: the rates look too high; check them.`);
  }
  return [...new Set(w)];
}

export interface ConfigFileState {
  path: string;
  /** When the file was last read and applied, or null if it never was. */
  appliedAt: string | null;
  /** Why the file on disk is not what is applied; the last good version stays until it is fixed. */
  error: string | null;
  /** Things to fix that did not stop the file from being applied. */
  warnings: string[];
}

/**
 * Reads the file now and whenever it changes (checked every `everyMs`, by size, time and content), and hands each new
 * version and its text to `apply`, which returns warnings or throws to refuse it. A file that cannot be read or applied
 * leaves the last good version in place. `stop()` ends the polling.
 */
export function watchConfig(
  path: string,
  apply: (config: Config, text: string) => string[],
  { everyMs = 60_000, onChange }: { everyMs?: number; onChange?: (state: ConfigFileState) => void } = {},
) {
  const state: ConfigFileState = { path, appliedAt: null, error: null, warnings: [] };
  let seen = "";
  const read = () => {
    let raw: string;
    let stamp: string;
    try {
      const st = statSync(path);
      raw = readFileSync(path, "utf8");
      stamp = `${st.size}:${st.mtimeMs}:${createHash("sha256").update(raw).digest("hex")}`;
    } catch (err) {
      const error = `Cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
      if (state.error !== error) ((state.error = error), onChange?.(state));
      return;
    }
    if (stamp === seen) return;
    seen = stamp;
    try {
      state.warnings = apply(parseConfig(raw), raw);
      Object.assign(state, { appliedAt: new Date().toISOString(), error: null });
    } catch (err) {
      state.error = (err as Error).message;
    }
    onChange?.(state);
  };
  read();
  const timer = setInterval(read, everyMs);
  timer.unref();
  return { state, read, stop: () => clearInterval(timer) };
}
