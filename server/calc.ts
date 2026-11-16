// Gross to net for one person and one month, by the year's rules in the file. Pure: everything it needs comes in, and
// every line it writes comes out with its base and rate, so a payslip shows how each amount was reached. Amounts are
// kuruş; each line is rounded once, half away from zero.
//
// The order is Türkiye's:
//   1. Earnings: the month's pay for the days paid (30 a month, as SGK counts them; a joiner or leaver counts calendar
//      days, unpaid leave is taken off), or hours times the hourly rate; overtime by kind; leave paid out on leaving;
//      one-off items and corrections.
//   2. SGK base: the earnings that count toward it, no less than the minimum wage for the days and no more than the
//      ceiling for the days. The employee's share and unemployment insurance are taken from it.
//   3. Income tax base: the taxable earnings less the employee's SGK and unemployment shares. The tax is the tariff on
//      the year's cumulative base, less what the cumulative base before this month already paid.
//   4. Minimum wage exemption: the income tax the minimum wage for the days would pay at the cumulative minimum wage base
//      of the year's months, and the stamp tax on it, are not paid (GVK md. 23/18, DVK 2 sayılı tablo).
//   5. Stamp tax on the stamped earnings.
//   6. Net pay; deductions after tax; then expenses paid back, which are not pay.
//   7. The employer's cost: earnings plus the employer's SGK share (less the Treasury discount) and unemployment share.
import { minimumWageOf, type Bracket, type YearRules } from "./config.ts";
import { ofRate, PERCENT, share } from "./money.ts";

export type LineKind = "earning" | "deduction" | "tax" | "employer" | "payment";

export interface Line {
  /** base, overtime:<kind>, leave_payout, item:<id>, sgk_employee, unemployment_employee, income_tax,
   * income_tax_exemption, stamp_tax, stamp_tax_exemption, expenses, employer_sgk, employer_discount, employer_unemployment. */
  code: string;
  kind: LineKind;
  /** Positive is paid to the person (earnings, exemptions, expenses) or by the employer; negative is taken off. */
  amount: number;
  /** What the rate applies to, in kuruş. */
  base?: number;
  rate?: number;
  /** Days, or hours in hundredths. */
  quantity?: number;
  unit?: "days" | "hours";
  /** A one-off item's name, from the file. */
  name?: string;
  /** For a correction: the month it corrects. */
  corrects?: string;
  note?: string;
  /** With pay agreed as a net amount: that amount for the days, in kuruş. */
  agreedNet?: number;
}

export interface ItemInput {
  id: string;
  name: string;
  kind: "earning" | "deduction";
  amount: number;
  sgk: boolean;
  incomeTax: boolean;
  stamp: boolean;
  corrects?: string | null;
  note?: string | null;
}

export interface CalcInput {
  /** YYYY-MM. */
  month: string;
  rules: YearRules;
  /** The person's pay in kuruş for the period; with basis net, the agreed net for a month. */
  pay: { amount: number; period: "month" | "hour" | "year"; basis: "gross" | "net" };
  /** Days paid, 0 to 30. */
  days: number;
  /** Hours worked, in hundredths, for pay by the hour; null when not known. */
  hours: number | null;
  overtime: Array<{ kind: string; hours: number; rate: number }>;
  hoursPerMonth: number;
  /** Days of annual leave paid out on leaving, in hundredths of a day. */
  leavePayout: number;
  items: ItemInput[];
  /** Approved expenses paid back with this pay, in kuruş. */
  expenses: number;
  /** The year's income tax base before this month. */
  ytdTaxBase: number;
}

export interface Slip {
  lines: Line[];
  days: number;
  gross: number;
  sgkBase: number;
  taxBase: number;
  /** The year's income tax base after this month. */
  cumulativeTaxBase: number;
  incomeTax: number;
  stampTax: number;
  /** Earnings less SGK, taxes and deductions. */
  net: number;
  /** What the person is paid: net plus expenses paid back. */
  paid: number;
  employerCost: number;
  /** The share of the top bracket the cumulative base reached, for the payslip. */
  bracket: number;
}

/** The tariff on a cumulative base, in kuruş, before rounding to the kuruş. Exact: rates are whole numbers. */
function tariff(brackets: Bracket[], base: number): bigint {
  let left = BigInt(Math.max(0, base));
  let floor = 0n;
  let total = 0n; // kuruş times PERCENT
  for (const b of brackets) {
    const top = b.upto === null ? null : BigInt(b.upto);
    const width = top === null ? left : top - floor < left ? top - floor : left;
    total += width * BigInt(b.rate);
    left -= width;
    if (top !== null) floor = top;
    if (left <= 0n) break;
  }
  return total;
}

/** Income tax on `base` when the year's base before it was `before`. */
export function incomeTaxOn(brackets: Bracket[], before: number, base: number): number {
  const p = BigInt(PERCENT);
  const round = (x: bigint) => (x * 2n + p) / (2n * p);
  return Number(round(tariff(brackets, before + base)) - round(tariff(brackets, before)));
}

/** The rate of the bracket a cumulative base is in. */
export function bracketOf(brackets: Bracket[], base: number): number {
  for (const b of brackets) if (b.upto === null || base <= b.upto) return b.rate;
  return brackets.at(-1)!.rate;
}

/** The SGK ceiling for a month, in kuruş. */
export function ceilingOf(r: YearRules, monthNumber: number): number {
  const c = r.sgk.ceiling;
  return "times" in c ? share(minimumWageOf(r, monthNumber), c.times, 100) : c.amount;
}

/** The minimum wage's income tax base for a full month: the wage less the employee's SGK and unemployment shares. */
function minimumWageBase(r: YearRules, monthNumber: number, mw = minimumWageOf(r, monthNumber)): number {
  return mw - ofRate(mw, r.sgk.employee) - ofRate(mw, r.sgk.unemploymentEmployee);
}

/** The minimum wage's cumulative income tax base over the year's months before this one. */
function minimumWageYtd(r: YearRules, monthNumber: number): number {
  let n = 0;
  for (let m = 1; m < monthNumber; m++) n += minimumWageBase(r, m);
  return n;
}

function calculateGross(input: CalcInput, basePay: number): Slip {
  const r = input.rules;
  const monthNumber = Number(input.month.slice(5, 7));
  const days = Math.max(0, Math.min(30, input.days));
  const lines: Line[] = [];
  const add = (l: Line) => {
    if (l.amount !== 0 || l.code === "base") lines.push(l);
  };

  // 1. Earnings, and what each counts toward.
  const monthly = input.pay.period === "year" ? Math.round(input.pay.amount / 12) : input.pay.amount;
  const counted: Array<{ amount: number; sgk: boolean; incomeTax: boolean; stamp: boolean }> = [];
  const earn = (l: Line, flags = { sgk: true, incomeTax: true, stamp: true }) => {
    add(l);
    counted.push({ amount: l.amount, ...flags });
  };
  if (input.pay.period === "hour") earn({ code: "base", kind: "earning", amount: basePay, quantity: input.hours ?? 0, unit: "hours", base: input.pay.amount });
  else earn({ code: "base", kind: "earning", amount: basePay, quantity: days, unit: "days", base: monthly });
  // The hourly rate overtime is paid at: the hour's pay, or the month's over the hours in a month.
  const hourNum = input.pay.period === "hour" ? input.pay.amount : monthly;
  const hourDen = input.pay.period === "hour" ? 1 : input.hoursPerMonth;
  for (const o of input.overtime) {
    if (o.hours <= 0) continue;
    const amount = share(hourNum, o.hours * o.rate, hourDen * 100 * PERCENT);
    earn({ code: `overtime:${o.kind}`, kind: "earning", amount, quantity: o.hours, unit: "hours", rate: o.rate, base: share(hourNum, 1, hourDen) });
  }
  if (input.leavePayout > 0) {
    const daily = input.pay.period === "hour" ? share(input.pay.amount, input.hoursPerMonth, 30) : share(monthly, 1, 30);
    earn({ code: "leave_payout", kind: "earning", amount: share(daily, input.leavePayout, 100), quantity: input.leavePayout / 100, unit: "days", base: daily });
  }
  for (const i of input.items.filter((x) => x.kind === "earning"))
    earn(
      { code: `item:${i.id}`, kind: "earning", amount: i.amount, name: i.name, ...(i.corrects && { corrects: i.corrects }), ...(i.note && { note: i.note }) },
      { sgk: i.sgk, incomeTax: i.incomeTax, stamp: i.stamp },
    );
  const gross = counted.reduce((n, c) => n + c.amount, 0);

  // 2. SGK, for the days paid.
  const mw = minimumWageOf(r, monthNumber);
  const mwDays = share(mw, days, 30);
  const sgkEarnings = Math.max(
    0,
    counted.filter((c) => c.sgk).reduce((n, c) => n + c.amount, 0),
  );
  const sgkBase = days === 0 ? 0 : Math.min(Math.max(sgkEarnings, mwDays), share(ceilingOf(r, monthNumber), days, 30));
  const sgkEmployee = ofRate(sgkBase, r.sgk.employee);
  const unemploymentEmployee = ofRate(sgkBase, r.sgk.unemploymentEmployee);
  add({ code: "sgk_employee", kind: "deduction", amount: -sgkEmployee, base: sgkBase, rate: r.sgk.employee });
  add({ code: "unemployment_employee", kind: "deduction", amount: -unemploymentEmployee, base: sgkBase, rate: r.sgk.unemploymentEmployee });

  // 3. Income tax on the cumulative base.
  const taxable = counted.filter((c) => c.incomeTax).reduce((n, c) => n + c.amount, 0);
  const taxBase = Math.max(0, taxable - sgkEmployee - unemploymentEmployee);
  const incomeTax = incomeTaxOn(r.incomeTax.brackets, input.ytdTaxBase, taxBase);
  add({ code: "income_tax", kind: "tax", amount: -incomeTax, base: taxBase });

  // 4. The minimum wage exemption, for the days paid.
  let taxExempt = 0;
  if (r.incomeTax.minimumWageExemption && days > 0) {
    const mwBase = share(minimumWageBase(r, monthNumber, mw), days, 30);
    taxExempt = Math.min(incomeTax, incomeTaxOn(r.incomeTax.brackets, minimumWageYtd(r, monthNumber), mwBase));
    add({ code: "income_tax_exemption", kind: "tax", amount: taxExempt, base: mwBase });
  }

  // 5. Stamp tax.
  const stamped = Math.max(
    0,
    counted.filter((c) => c.stamp).reduce((n, c) => n + c.amount, 0),
  );
  const stampTax = ofRate(stamped, r.stampTax.rate);
  add({ code: "stamp_tax", kind: "tax", amount: -stampTax, base: stamped, rate: r.stampTax.rate });
  let stampExempt = 0;
  if (r.stampTax.minimumWageExemption && days > 0) {
    stampExempt = Math.min(stampTax, ofRate(mwDays, r.stampTax.rate));
    add({ code: "stamp_tax_exemption", kind: "tax", amount: stampExempt, base: mwDays, rate: r.stampTax.rate });
  }

  // 6. Net, deductions after tax, and expenses paid back.
  let net = gross - sgkEmployee - unemploymentEmployee - (incomeTax - taxExempt) - (stampTax - stampExempt);
  for (const i of input.items.filter((x) => x.kind === "deduction")) {
    add({ code: `item:${i.id}`, kind: "deduction", amount: -i.amount, name: i.name, ...(i.note && { note: i.note }) });
    net -= i.amount;
  }
  if (input.expenses > 0) add({ code: "expenses", kind: "payment", amount: input.expenses });

  // 7. The employer's cost.
  const employerSgk = ofRate(sgkBase, r.sgk.employer);
  const discount = ofRate(sgkBase, r.sgk.employerDiscount);
  const employerUnemployment = ofRate(sgkBase, r.sgk.unemploymentEmployer);
  add({ code: "employer_sgk", kind: "employer", amount: employerSgk, base: sgkBase, rate: r.sgk.employer });
  add({ code: "employer_discount", kind: "employer", amount: -discount, base: sgkBase, rate: r.sgk.employerDiscount });
  add({ code: "employer_unemployment", kind: "employer", amount: employerUnemployment, base: sgkBase, rate: r.sgk.unemploymentEmployer });

  const cumulativeTaxBase = input.ytdTaxBase + taxBase;
  return {
    lines,
    days,
    gross,
    sgkBase,
    taxBase,
    cumulativeTaxBase,
    incomeTax: incomeTax - taxExempt,
    stampTax: stampTax - stampExempt,
    net,
    paid: net + input.expenses,
    employerCost: gross + employerSgk - discount + employerUnemployment,
    bracket: bracketOf(r.incomeTax.brackets, cumulativeTaxBase),
  };
}

/** The month's base pay on a gross basis: the month's pay for the days, or the hours at the hourly rate. */
function grossBase(input: CalcInput): number {
  if (input.pay.period === "hour") return share(input.pay.amount, input.hours ?? 0, 100);
  const monthly = input.pay.period === "year" ? Math.round(input.pay.amount / 12) : input.pay.amount;
  return input.days >= 30 ? monthly : share(monthly, Math.max(0, input.days), 30);
}

/**
 * The payslip. With an agreed net, the base pay is grossed up: the smallest gross base whose net, without the month's
 * one-off items, is at least the agreed net for the days. One-off items then come on top, as on a gross basis.
 */
export function calculate(input: CalcInput): Slip {
  if (input.pay.basis === "gross" || input.pay.period === "hour") return calculateGross(input, grossBase(input));
  const target = grossBase(input);
  const alone: CalcInput = { ...input, items: [], overtime: [], leavePayout: 0, expenses: 0 };
  let lo = target;
  let hi = target * 4 + 100_00;
  if (target === 0) return calculateGross(input, 0);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (calculateGross(alone, mid).net >= target) hi = mid;
    else lo = mid + 1;
  }
  const slip = calculateGross(input, lo);
  const base = slip.lines.find((l) => l.code === "base");
  if (base) base.agreedNet = target;
  return slip;
}
