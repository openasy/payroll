import { describe, expect, it } from "vitest";
import { calculate, ceilingOf, incomeTaxOn, type CalcInput } from "./calc.ts";
import { parseConfig, rulesFor } from "./config.ts";
import { RULES_2026 } from "./test-app.ts";

const rules = rulesFor(parseConfig(`rules:${RULES_2026}`), 2026)!;
const input = (o: Partial<CalcInput> = {}): CalcInput => ({
  month: "2026-11",
  rules,
  pay: { amount: 50000_00, period: "month", basis: "gross" },
  days: 30,
  hours: null,
  overtime: [],
  hoursPerMonth: 225,
  leavePayout: 0,
  items: [],
  expenses: 0,
  ytdTaxBase: 0,
  ...o,
});
const line = (s: ReturnType<typeof calculate>, code: string) => s.lines.find((l) => l.code === code)?.amount ?? 0;

describe("the tariff", () => {
  const b = rules.incomeTax.brackets;
  it("taxes each bracket at its rate, on the cumulative base", () => {
    expect(incomeTaxOn(b, 0, 190000_00)).toBe(28500_00);
    expect(incomeTaxOn(b, 0, 400000_00)).toBe(28500_00 + 42000_00);
    // 10,000 TL that cross from 15% into 20%.
    expect(incomeTaxOn(b, 185000_00, 10000_00)).toBe(750_00 + 1000_00);
    expect(incomeTaxOn(b, 6000000_00, 1000_00)).toBe(400_00);
  });

  it("sets the SGK ceiling at 7.5 times the minimum wage", () => {
    expect(ceilingOf(rules, 11)).toBe(247725_00);
  });
});

describe("gross to net", () => {
  it("pays the minimum wage net of SGK, with no income or stamp tax", () => {
    const s = calculate(input({ month: "2026-01", pay: { amount: 33030_00, period: "month", basis: "gross" } }));
    expect(line(s, "sgk_employee")).toBe(-4624_20);
    expect(line(s, "unemployment_employee")).toBe(-330_30);
    expect(s.incomeTax).toBe(0);
    expect(s.stampTax).toBe(0);
    expect(s.net).toBe(28075_50);
    // 21.75% less the 5-point discount, and 2% unemployment.
    expect(s.employerCost).toBe(33030_00 + 7184_03 - 1651_50 + 660_60);
  });

  it("works out November for 50,000 TL with 425,000 TL of base already this year", () => {
    const s = calculate(input({ ytdTaxBase: 425000_00 }));
    expect(s.taxBase).toBe(42500_00);
    expect(line(s, "income_tax")).toBe(-11475_00);
    // The minimum wage's tax at its cumulative base of ten months (280,755 TL), all in the 20% bracket.
    expect(line(s, "income_tax_exemption")).toBe(5615_10);
    expect(line(s, "stamp_tax")).toBe(-379_50);
    expect(line(s, "stamp_tax_exemption")).toBe(250_70);
    expect(s.net).toBe(50000_00 - 7000_00 - 500_00 - (11475_00 - 5615_10) - (379_50 - 250_70));
    expect(s.cumulativeTaxBase).toBe(467500_00);
    expect(s.bracket).toBe(270000);
    expect(s.paid).toBe(s.net);
  });

  it("caps the SGK base at the ceiling and keeps it at the minimum wage at least", () => {
    const high = calculate(input({ pay: { amount: 400000_00, period: "month", basis: "gross" } }));
    expect(high.sgkBase).toBe(247725_00);
    const low = calculate(input({ pay: { amount: 20000_00, period: "month", basis: "gross" } }));
    expect(low.sgkBase).toBe(33030_00);
  });

  it("pays a part month by the days, with the base and exemptions for those days", () => {
    const s = calculate(input({ days: 21 }));
    expect(line(s, "base")).toBe(35000_00);
    expect(s.sgkBase).toBe(35000_00);
    expect(s.lines.find((l) => l.code === "stamp_tax_exemption")!.base).toBe(23121_00);
  });

  it("pays overtime at its rate on the hourly rate, and leave on leaving by the day", () => {
    const s = calculate(input({ overtime: [{ kind: "overtime", hours: 650, rate: 1_500_000 }], leavePayout: 500 }));
    // 50,000 / 225 = 222.22 an hour; 6.5 hours at 150%.
    expect(line(s, "overtime:overtime")).toBe(2166_67);
    // 50,000 / 30 = 1,666.67 a day; 5 days.
    expect(line(s, "leave_payout")).toBe(8333_35);
    expect(s.gross).toBe(50000_00 + 2166_67 + 8333_35);
  });

  it("pays by the hour from the hours worked", () => {
    const s = calculate(
      input({ pay: { amount: 400_00, period: "hour", basis: "gross" }, hours: 12025, overtime: [{ kind: "holiday", hours: 800, rate: 1_000_000 }] }),
    );
    expect(line(s, "base")).toBe(48100_00);
    expect(line(s, "overtime:holiday")).toBe(3200_00);
  });

  it("counts each item toward what the file says it counts toward, and takes deductions after tax", () => {
    const severance = { id: "severance", name: "Severance pay", kind: "earning" as const, amount: 100000_00, sgk: false, incomeTax: false, stamp: true };
    const advance = { id: "advance", name: "Advance", kind: "deduction" as const, amount: 5000_00, sgk: false, incomeTax: false, stamp: false };
    const plain = calculate(input());
    const s = calculate(input({ items: [severance, advance] }));
    expect(s.sgkBase).toBe(plain.sgkBase);
    expect(s.taxBase).toBe(plain.taxBase);
    expect(line(s, "stamp_tax")).toBe(-1138_50);
    expect(s.net).toBe(plain.net + 100000_00 - (1138_50 - 379_50) - 5000_00);
  });

  it("adds expenses to what is paid, not to pay", () => {
    const s = calculate(input({ expenses: 640_00 }));
    expect(s.gross).toBe(50000_00);
    expect(s.paid).toBe(s.net + 640_00);
  });

  it("grosses up an agreed net", () => {
    const s = calculate(input({ month: "2026-03", pay: { amount: 40000_00, period: "month", basis: "net" }, ytdTaxBase: 2 * 45000_00 }));
    expect(s.net).toBe(40000_00);
    expect(s.lines[0]!.agreedNet).toBe(40000_00);
    const less = calculate(input({ month: "2026-03", pay: { amount: s.gross - 1, period: "month", basis: "gross" }, ytdTaxBase: 2 * 45000_00 }));
    expect(less.net).toBeLessThan(40000_00);
  });

  it("pays nothing for no days", () => {
    const s = calculate(input({ days: 0 }));
    expect(s.gross).toBe(0);
    expect(s.net).toBe(0);
    expect(s.employerCost).toBe(0);
  });
});
