import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configWarnings, minimumWageOf, parseConfig, rulesFor, watchConfig } from "./config.ts";
import { FILE_ONLY, RULES_2026, SETTINGS } from "./test-app.ts";

describe("the settings file", () => {
  it("starts with Türkiye's sample rules, not checked, and three kinds of overtime", () => {
    const c = parseConfig("");
    expect(c.rules.map((r) => [r.year, r.checked])).toEqual([
      [2025, false],
      [2026, false],
    ]);
    expect(minimumWageOf(rulesFor(c, 2026)!, 11)).toBe(33030_00);
    expect(rulesFor(c, 2026)!.incomeTax.brackets.map((b) => b.upto)).toEqual([190000_00, 400000_00, 1500000_00, 5300000_00, null]);
    expect(c.pay).toMatchObject({ day: 25, basis: "gross", hoursPerMonth: 225, overtime: { overtime: 1_500_000, extra: 1_250_000, holiday: 1_000_000 } });
    expect(c.items.map((i) => i.id)).toEqual(["bonus", "commission", "notice", "severance", "advance", "garnishment"]);
    expect(c.items.find((i) => i.id === "severance")).toMatchObject({ sgk: false, incomeTax: false, stamp: true });
    expect(c.language).toBe("tr");
    expect(c.approval.fourEyes).toBe(true);
  });

  it("reads config/payroll.yaml as shipped, with the same sample rules as the defaults", () => {
    const c = parseConfig(readFileSync(new URL("../config/payroll.yaml", import.meta.url), "utf8"));
    expect(c.people).toHaveLength(2);
    expect(c.rules).toEqual(parseConfig("").rules);
    expect(c.items.find((i) => i.id === "severance")).toMatchObject({ name: "Kıdem tazminatı", sgk: false, incomeTax: false, stamp: true });
  });

  it("reads the test settings and the file's people", () => {
    const c = parseConfig(SETTINGS.replaceAll("FAKES", "http://fakes"));
    expect(c.hr).toEqual({ url: "http://fakes/hr", token: "HR_TOKEN" });
    expect(c.pay.net).toEqual(["deniz@example.com"]);
    const f = parseConfig(FILE_ONLY);
    expect(f.people[0]).toMatchObject({ email: "ali@example.com", salary: 85000_00, period: "month", start: "2021-02-01", department: "sales" });
  });

  it("takes a minimum wage that changes in the year", () => {
    const c = parseConfig(`rules:${RULES_2026.replace("minimum_wage: 33030.00", 'minimum_wage: { 1: 30000, 7: "33.030,00" }')}`);
    const r = rulesFor(c, 2026)!;
    expect(minimumWageOf(r, 6)).toBe(30000_00);
    expect(minimumWageOf(r, 7)).toBe(33030_00);
  });

  it.each([
    ["nonsense: 1", "unknown nonsense"],
    ["language: fr", "language is en, tr or de"],
    ["company: { tax_number: '1234567891' }", "company.tax_number is the company's VKN"],
    ["company: { iban: TR00 }", "company.iban"],
    ["pay: { day: 31 }", "pay.day"],
    ["pay: { basis: hourly }", "pay.basis"],
    ["pay: { overtime: { overtime: 600% } }", "pay.overtime.overtime is a rate"],
    ["items: { correction: { name: X } }", "not correction"],
    ["items: { advance: { kind: deduction, sgk: true } }", "a deduction is taken after tax"],
    ["bank: { format: pain.001 }", "needs company.iban"],
    ["exports: { separator: ',', decimal: ',' }", "must differ"],
    [`rules:\n  2026: { minimum_wage: 33030 }`, "rules.2026.sgk"],
    [`rules:${RULES_2026.replace("{ upto: 400000, rate: 20% }", "{ upto: 100000, rate: 20% }")}`, "is more than the bracket before"],
    [`rules:${RULES_2026.replace("{ rate: 40% }", "{ upto: 9000000, rate: 40% }")}`, "the last has none"],
    [`rules:${RULES_2026.replace("ceiling: 7.5x", "ceiling: 0.5x")}`, "rules.2026.sgk.ceiling"],
    ["people: { ali@example.com: { start: 2026-01-01 } }", "salary is required"],
    ["people: { ali@example.com: { start: 2026-01-01, salary: 1, national_id: '12345678901' } }", "T.C. kimlik number"],
    ["hr: { url: http://hr.example.com }", "https:// address"],
    ["hr: { url: https://hr.example.com, token: secret-value }", "environment variable"],
  ])("refuses %s", (yaml, message) => {
    expect(() => parseConfig(yaml)).toThrow(message);
  });

  it("warns about rules not checked, tokens not set and nobody to pay", () => {
    const w = configWarnings(parseConfig("hr: { url: http://hr:8080 }"), {}, 2026);
    expect(w).toEqual([
      "hr: PAYROLL_HR_TOKEN is not set, so people and pay are not read from HR.",
      "rules.2026: not checked yet. Check every rate against the year's announcements, then set checked: true; until then runs of 2026 cannot be approved.",
      "company.iban is not set: the bank file leaves the account pay goes out from empty.",
    ]);
    expect(configWarnings(parseConfig(""), {}, 2027)).toContain("rules: there are no rules for 2027; runs of 2027 cannot be calculated.");
    expect(configWarnings(parseConfig(""), {}, 2026)).toContain("people: there is nobody to pay. Link HR under hr, or list people in the file.");
  });

  it("is read again when it changes, and a mistake keeps the last good version", () => {
    const dir = mkdtempSync(join(tmpdir(), "payroll-config-"));
    const path = join(dir, "payroll.yaml");
    writeFileSync(path, "language: en\n");
    const applied: string[] = [];
    const w = watchConfig(path, (c) => (applied.push(c.language), []), { everyMs: 60_000 });
    writeFileSync(path, "language: xx\n");
    w.read();
    expect(w.state.error).toContain("language is en, tr or de");
    writeFileSync(path, "language: de\n");
    w.read();
    expect(w.state.error).toBeNull();
    expect(applied).toEqual(["en", "de"]);
    w.stop();
  });
});
