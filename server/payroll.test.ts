import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";
import { ALI, DENIZ, EMILY, FATMA, FILE_ONLY, HAKAN, IBANS, SELIN, SETTINGS, startApp, type TestApp } from "./test-app.ts";

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const slipOf = (run: any, person: string) => run.slips.find((s: any) => s.person === person || s.email === person);
const codes = (s: any) => s.flags.map((f: any) => f.code);

/** Starts November, submits it as Fatma and approves it as Selin. */
async function approvedNovember() {
  const r = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
  expect(r.status).toBe(201);
  expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit")).status).toBe(200);
  const a = await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve");
  expect(a.status).toBe(200);
  return a.body;
}

describe("a run", () => {
  it("takes the month from HR, Time and Expenses and calculates everyone", async () => {
    const { status, body: run } = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect(status).toBe(201);
    expect(run.state).toBe("draft");
    expect(run.payDate).toBe("2026-11-25");
    expect(run.people).toBe(5);
    expect(run.sources).toMatchObject({ hr: { state: "linked", people: 5 }, time: { state: "linked", people: 2 }, expenses: { state: "linked", people: 2 } });
    expect(app.fakes.state.hr.hits).toEqual(["?month=2026-11"]);
    expect(app.fakes.state.problems).toEqual([]);

    const ali = slipOf(run, "e-ali");
    expect(codes(ali)).toEqual(["overtime", "expenses"]);
    expect(ali.days).toBe(30);
    // Emily's three unpaid days are not paid.
    const emily = slipOf(run, "e-emily");
    expect(emily.days).toBe(27);
    expect(codes(emily)).toContain("unpaid-leave");
    // Deniz joins on the 10th: 21 days; no IBAN yet; paid an agreed net.
    const deniz = slipOf(run, "e-deniz");
    expect(deniz.days).toBe(21);
    expect(codes(deniz)).toEqual(expect.arrayContaining(["joiner", "no-iban"]));
    expect(deniz.net).toBe(35000_00);
    // Can leaves on the 20th, and is paid his five days of leave.
    const can = slipOf(run, "e-can");
    expect(can.days).toBe(20);
    expect(codes(can)).toContain("leaver");
    // Merve is paid by the hour, with four hours still waiting in Time.
    const merve = slipOf(run, "e-merve");
    expect(codes(merve)).toContain("hours-pending");
    expect(run.checks).toMatchObject({ errors: 0, joiners: 1, leavers: 1 });
    expect(run.totals.expenses).toBe(215000);
    expect(run.totals.paid).toBe(run.totals.net + 215000);
    expect(run.expenseBatches).toEqual([{ id: "batch-1", number: "PAY-2026-003", total: 215000, state: "included", error: null }]);
  });

  it("shows a payslip line by line in the language asked for", async () => {
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    const { body: s } = await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/payslips/e-ali?lang=tr");
    expect(s.lines.map((l: any) => l.code)).toEqual([
      "base",
      "overtime:overtime",
      "sgk_employee",
      "unemployment_employee",
      "income_tax",
      "income_tax_exemption",
      "stamp_tax",
      "stamp_tax_exemption",
      "expenses",
      "employer_sgk",
      "employer_discount",
      "employer_unemployment",
    ]);
    expect(s.lines[0]).toMatchObject({ label: "Maaş", amount: 85000_00, quantity: 30, previous: null });
    expect(s.lines[1]).toMatchObject({ label: "Fazla çalışma", amount: 3683_33 });
    expect(s.iban).toBe("TR06 **** 1327");
    expect(s.inputs.expenses).toEqual([{ batch: "batch-1", number: "PAY-2026-003", amount: 64000, claims: ["EXP-2026-0142"] }]);
    expect(s.paid).toBe(s.net + 64000);
  });

  it("is checked: no pay, no hours and failing links stop it", async () => {
    app.fakes.state.hr.employees = [...app.fakes.state.hr.employees.slice(0, 4), { ...(app.fakes.state.hr.employees[4] as object), pay: null }];
    app.fakes.state.time.status = 503;
    const { body: run } = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect(codes(slipOf(run, "e-merve"))).toContain("no-pay");
    expect(run.problems.map((p: any) => p.code)).toEqual(["time-failed"]);
    expect(run.checks.errors).toBe(2);
    expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit")).status).toBe(409);
    app.fakes.state.time.status = 200;
    app.fakes.state.hr.employees = (await import("./test-app.ts")).hrMonth();
    const again = await app.as(FATMA)("POST", "/api/v1/runs/2026-11/calculate");
    expect(again.body.checks.errors).toBe(0);
    expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit")).status).toBe(200);
  });

  it("keeps its payslips when HR cannot be read", async () => {
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    app.fakes.state.hr.status = 503;
    const { body: run } = await app.as(FATMA)("POST", "/api/v1/runs/2026-11/calculate");
    expect(run.people).toBe(5);
    expect(run.problems[0].code).toBe("hr-failed");
    expect(run.sources.hr.state).toBe("failed");
    expect((await app.as(HAKAN)("GET", "/api/v1/integrations")).body.hr.error).toContain("HR answered 503");
  });

  it("is approved by someone other than who submitted it, then locked", async () => {
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect((await app.as(HAKAN)("POST", "/api/v1/runs/2026-11/submit")).status).toBe(403);
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit");
    expect((await app.as(FATMA)("GET", "/api/v1/runs/2026-11")).body.canApprove).toBe(false);
    expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/approve")).status).toBe(403);
    expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/calculate")).status).toBe(409);
    expect((await app.as(SELIN)("POST", "/api/v1/runs/2026-11/return", {})).status).toBe(422);
    expect((await app.as(SELIN)("POST", "/api/v1/runs/2026-11/return", { reason: "Merve's hours are not in" })).body.state).toBe("draft");
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit");
    expect((await app.as(SELIN)("GET", "/api/v1/runs/2026-11")).body.canApprove).toBe(true);
    const run = (await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve")).body;
    expect(run.state).toBe("approved");
    expect(run.approvedBy).toBe("Selin Aydın");
    expect(run.history.map((h: any) => h.action)).toEqual(["created", "calculated", "submitted", "returned", "submitted", "approved"]);
    // The approved month is locked in Time, so its hours no longer change.
    await expect.poll(() => app.fakes.state.time.locked).toEqual(["2026-11"]);
    expect((await app.as(FATMA)("DELETE", "/api/v1/runs/2026-11")).status).toBe(409);
    expect((await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-10" })).status).toBe(409);
  });

  it("is still approved when Time does not lock the month, and the link shows it", async () => {
    app.fakes.state.time.lockStatus = 403;
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit");
    expect((await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve")).body.state).toBe("approved");
    await expect.poll(async () => (await app.as(HAKAN)("GET", "/api/v1/integrations")).body.time.error).toMatch(/403|viewer/);
    expect(app.fakes.state.time.locked).toEqual([]);
    expect(app.fakes.state.problems).toEqual([]);
    app.fakes.state.time.lockStatus = 200;
  });

  it("is not approved while the year's rules are not checked", async () => {
    const text = SETTINGS.replace("checked: true", "checked: false").replaceAll("FAKES", app.fakes.base);
    app.x.setConfig(parseConfig(text), text);
    const { body: run } = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect(run.problems.map((p: any) => p.code)).toEqual(["rules-unchecked"]);
    expect(run.rules).toEqual({ year: 2026, checked: false });
    expect((await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit")).status).toBe(200);
    const refused = await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve");
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toContain("not checked");
    expect((await app.as(FATMA)("GET", "/api/v1/settings")).body.file).toBeNull();
  });

  it("is paid: the bank file, and Expenses is told its batch is paid", async () => {
    await approvedNovember();
    const bank = await app.as(FATMA)("GET", "/api/v1/runs/2026-11/bank");
    expect(bank.status).toBe(200);
    expect(bank.headers.get("content-disposition")).toBe('attachment; filename="payroll-2026-11-bank.csv"');
    const lines = bank.body.trim().split("\r\n");
    expect(lines[0]).toBe("name;iban;amount;currency;description;employee_number");
    expect(lines).toHaveLength(5);
    expect(lines.find((l: string) => l.startsWith("Ali Demir"))).toMatch(new RegExp(`^Ali Demir;${IBANS[0]};\\d+,\\d{2};TRY;Maaş 2026-11;1042$`));
    expect(decodeURIComponent(bank.headers.get("x-payroll-missing-iban")!)).toBe("Deniz Kaya");
    const xml = await app.as(FATMA)("GET", "/api/v1/runs/2026-11/bank?format=pain.001");
    expect(xml.body).toContain("<CtgyPurp><Cd>SALA</Cd></CtgyPurp>");
    expect(xml.body).toContain("<Nm>Merve Celik</Nm>");
    expect(xml.body).toContain(`<DbtrAcct><Id><IBAN>${IBANS[4]}</IBAN></Id></DbtrAcct>`);
    expect((await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/bank")).status).toBe(403);

    const paid = await app.as(FATMA)("POST", "/api/v1/runs/2026-11/paid", { paidOn: "2026-11-25" });
    expect(paid.body.state).toBe("paid");
    await app.x.markExpenses();
    expect(app.fakes.state.expenses.paid).toEqual([{ id: "batch-1", paidOn: "2026-11-25" }]);
    expect((await app.as(FATMA)("GET", "/api/v1/runs/2026-11")).body.expenseBatches[0].state).toBe("marked");
    expect(app.fakes.state.problems).toEqual([]);
  });

  it("tells Expenses again until it answers", async () => {
    await approvedNovember();
    app.fakes.state.expenses.paidStatus = 503;
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/paid", {});
    await app.x.markExpenses();
    const run = (await app.as(FATMA)("GET", "/api/v1/runs/2026-11")).body;
    expect(run.expenseBatches[0]).toMatchObject({ state: "marking", error: expect.stringContaining("503") });
    app.fakes.state.expenses.paidStatus = 200;
    await app.x.tick();
    expect((await app.as(FATMA)("GET", "/api/v1/runs/2026-11")).body.expenseBatches[0].state).toBe("marked");
  });

  it("leaves out a batch of Expenses with someone not paid this month", async () => {
    const b = app.fakes.state.expenses.batches[0]!;
    b.people.push({ ...b.people[0], email: "gone@example.com", name: "Gone Person", employeeId: "9999" });
    const { body: run } = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect(run.problems[0]).toMatchObject({ code: "expenses-unmatched", level: "warning" });
    expect(run.problems[0].text).toContain("Gone Person");
    expect(run.totals.expenses).toBe(0);
    expect(run.expenseBatches).toEqual([]);
  });
});

describe("payslips", () => {
  it("are each person's own, once the run is approved", async () => {
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect((await app.as(ALI)("GET", "/api/v1/me/payslips")).body.payslips).toEqual([]);
    expect((await app.as(ALI)("GET", "/api/v1/runs/2026-11/payslips/e-ali")).status).toBe(404);
    expect((await app.as(ALI)("GET", "/api/v1/runs/2026-11")).status).toBe(403);
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit");
    await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve");
    const mine = (await app.as(ALI)("GET", "/api/v1/me/payslips")).body.payslips;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ month: "2026-11", state: "approved" });
    expect((await app.as(ALI)("GET", "/api/v1/me/payslips/2026-11")).body.name).toBe("Ali Demir");
    expect((await app.as(ALI)("GET", "/api/v1/runs/2026-11/payslips/e-ali")).status).toBe(200);
    expect((await app.as(ALI)("GET", "/api/v1/runs/2026-11/payslips/e-emily")).status).toBe(404);
    expect((await app.as(EMILY)("GET", "/api/v1/me/payslips/2026-10")).status).toBe(404);
    expect((await app.as(ALI)("GET", "/api/v1/summary")).body).toEqual({ payslips: 1, latest: "2026-11", finance: null });
    expect((await app.as(DENIZ)("GET", "/api/v1/me")).body.person).toMatchObject({ person: "e-deniz", employeeId: "1100" });
  });

  it("are a PDF, with Turkish letters", async () => {
    await approvedNovember();
    const pdf = await app.as(ALI)("GET", "/api/v1/me/payslips/2026-11/pdf?lang=tr");
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe('attachment; filename="payslip-2026-11-1042.pdf"');
    const text = (pdf.body as Buffer).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Differences [128 /Euro /Gbreve /gbreve /Idotaccent /dotlessi /Scedilla /scedilla");
    // "Ücret bordrosu" and "İşveren": Ü in Latin-1, İ and ş by the font's added codes.
    expect(text).toContain("(\\334cret bordrosu");
    expect(text).toContain("(\\203\\206veren)");
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
  });

  it("are read by finance, and every look is logged", async () => {
    await approvedNovember();
    await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/payslips/emily@example.com");
    await app.as(ALI)("GET", "/api/v1/me/payslips/2026-11");
    await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/summary");
    const log = (await app.as(SELIN)("GET", "/api/v1/access-log")).body.entries;
    expect(log.map((e: any) => [e.by.name, e.action, e.person ?? e.detail])).toEqual(
      expect.arrayContaining([
        ["Hakan Yıldız", "payslip", "e-emily"],
        ["Hakan Yıldız", "export", "summary"],
      ]),
    );
    expect(log.some((e: any) => e.by.name === "Ali Demir")).toBe(false);
    expect((await app.as(FATMA)("GET", "/api/v1/access-log")).status).toBe(403);
  });

  it("keep pay encrypted at rest", async () => {
    await approvedNovember();
    const rows = app.db.prepare("SELECT * FROM slips").all() as Array<Record<string, unknown>>;
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(IBANS[0]);
    expect(dump).not.toContain("8500000");
    expect(String(rows[0]!.sealed)).toMatch(/^v1\./);
    // A payslip copied to someone else's row does not open there.
    const r0 = rows[0]!;
    expect(() => app.keyring.open(String(r0.sealed), `slip:${String(r0.run_id)}:someone-else`)).toThrow();
  });
});

describe("one-off lines and corrections", () => {
  it("go into the month's run when it is calculated", async () => {
    const bonus = await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "bonus", amount: 10000_00, month: "2026-11", note: "Q3 target" });
    expect(bonus.status).toBe(201);
    expect(bonus.body).toMatchObject({ name: "Ali Demir", item: { id: "bonus", name: "Bonus", kind: "earning" }, state: "open" });
    await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "emily@example.com", item: "advance", amount: 2000_00, month: "2026-11" });
    expect((await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "lottery", amount: 1 })).status).toBe(422);
    expect((await app.as(HAKAN)("POST", "/api/v1/adjustments", { person: "e-ali", item: "bonus", amount: 1 })).status).toBe(403);

    const run = (await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" })).body;
    expect(codes(slipOf(run, "e-ali"))).toContain("adjustment");
    const s = (await app.as(FATMA)("GET", "/api/v1/runs/2026-11/payslips/e-ali")).body;
    expect(s.lines.find((l: any) => l.code === "item:bonus")).toMatchObject({ label: "Bonus", amount: 10000_00, note: "Q3 target" });
    const e = (await app.as(FATMA)("GET", "/api/v1/runs/2026-11/payslips/e-emily")).body;
    expect(e.lines.find((l: any) => l.code === "item:advance")).toMatchObject({ kind: "deduction", amount: -2000_00 });
    expect(run.totals.deductions).toBe(2000_00);
  });

  it("correct a locked month in the next run, with this year's base carried on", async () => {
    const nov = await approvedNovember();
    const aliNov = slipOf(nov, "e-ali");
    expect((await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "correction", amount: 1500_00 })).status).toBe(422);
    expect((await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "correction", amount: 1500_00, corrects: "2026-10" })).status).toBe(
      409,
    );
    expect((await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "bonus", amount: 1500_00, month: "2026-11" })).status).toBe(409);
    const c = await app.as(FATMA)("POST", "/api/v1/adjustments", {
      person: "e-ali",
      item: "correction",
      amount: -1500_00,
      corrects: "2026-11",
      note: "Overtime counted twice",
    });
    expect(c.status).toBe(201);
    expect(c.body.month).toBe("2026-12");

    app.clock.set(Date.parse("2026-12-10T09:00:00Z"));
    const dec = (await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-12" })).body;
    expect(dec.previous.month).toBe("2026-11");
    const ali = slipOf(dec, "e-ali");
    expect(ali.previous).toEqual({ net: aliNov.net, gross: aliNov.gross });
    const s = (await app.as(FATMA)("GET", "/api/v1/runs/2026-12/payslips/e-ali?lang=en")).body;
    expect(s.lines.find((l: any) => l.code === "item:correction")).toMatchObject({
      amount: -1500_00,
      corrects: "2026-11",
      label: "Correction: Correction for November 2026",
    });
    expect(s.inputs.ytdBefore).toBe((await app.as(FATMA)("GET", "/api/v1/runs/2026-11/payslips/e-ali")).body.cumulativeTaxBase);
    // Can left in November: he is not on December's run.
    expect(slipOf(dec, "e-can")).toBeUndefined();
    expect(dec.gone).toEqual([{ person: "e-can", name: "Can Öz", email: "can@example.com" }]);
  });

  it("are removed until their run is locked", async () => {
    const a = (await app.as(FATMA)("POST", "/api/v1/adjustments", { person: "e-ali", item: "bonus", amount: 100_00, month: "2026-11" })).body;
    expect((await app.as(HAKAN)("GET", "/api/v1/adjustments?state=open")).body.adjustments).toHaveLength(1);
    expect((await app.as(FATMA)("DELETE", `/api/v1/adjustments/${a.id}`)).status).toBe(204);
    expect((await app.as(FATMA)("DELETE", `/api/v1/adjustments/${a.id}`)).status).toBe(404);
  });
});

describe("files for the accountant", () => {
  it("are the summary, the MUHSGK data and the journal, with ; and a decimal comma", async () => {
    await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    const draft = await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/summary");
    expect(draft.status).toBe(200);
    // A byte order mark first, so Excel reads it as UTF-8 (the test's fetch reads past it).
    const raw = Buffer.from(
      await (await fetch(`${app.base}/api/v1/runs/2026-11/exports/summary`, { headers: { authorization: "Bearer test-token-user-hakan" } })).arrayBuffer(),
    );
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(draft.body.split("\r\n")[0]).toMatch(/^employee_number;name;national_id;department;days;base;/);
    expect((await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/muhsgk")).status).toBe(409);
    await app.as(FATMA)("POST", "/api/v1/runs/2026-11/submit");
    await app.as(SELIN)("POST", "/api/v1/runs/2026-11/approve");

    const muhsgk = (await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/muhsgk")).body.trim().split("\r\n");
    const emily = muhsgk.find((l: string) => l.includes(";Clark;"))!.split(";");
    // 27 days, 3 missing for unpaid leave (code 05).
    expect(emily.slice(0, 7)).toEqual(["23456789138", "Emily", "Clark", "1", "27", "3", "05"]);
    const deniz = muhsgk.find((l: string) => l.includes(";Kaya;"))!.split(";");
    expect(deniz.slice(4, 9)).toEqual(["21", "0", "", "2026-11-10", ""]);

    const journal = (await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/journal")).body.trim().split("\r\n").slice(1);
    const num = (s: string) => Number((s || "0").replace(",", "."));
    const debit = journal.reduce((n: number, l: string) => n + num(l.split(";")[3]!), 0);
    const credit = journal.reduce((n: number, l: string) => n + num(l.split(";")[4]!), 0);
    expect(Math.round(debit * 100)).toBe(Math.round(credit * 100));
    expect(journal.some((l: string) => l.startsWith("2026-11-25;760.01;Payroll 2026-11;"))).toBe(true);
    expect((await app.as(HAKAN)("GET", "/api/v1/runs/2026-11/exports/other")).status).toBe(422);
  });

  it("and the year's cost by month, department and person", async () => {
    await approvedNovember();
    const r = (await app.as(HAKAN)("GET", "/api/v1/reports/cost?year=2026")).body;
    expect(r.months.map((m: any) => m.month)).toEqual(["2026-11"]);
    expect(r.departments.map((d: any) => d.name).sort()).toEqual(["Engineering", "Sales"]);
    expect(r.people).toHaveLength(5);
  });

  it("with HR's department matched to the file's by its name, and one the file does not list shown by HR's name", async () => {
    const f = app.fakes.state.hr.employees as Array<Record<string, unknown>>;
    f[0]!.departmentId = "d-finance";
    await approvedNovember();
    const r = (await app.as(HAKAN)("GET", "/api/v1/reports/cost?year=2026")).body;
    expect(r.departments.map((d: any) => [d.id, d.name]).sort()).toEqual([
      ["d-finance", "Finance"],
      ["engineering", "Engineering"],
      ["sales", "Sales"],
    ]);
  });
});

describe("without HR", () => {
  it("pays the file's people", async () => {
    await app.close();
    app = await startApp({ settings: FILE_ONLY });
    const { body: run } = await app.as(FATMA)("POST", "/api/v1/runs", { month: "2026-11" });
    expect(run.people).toBe(2);
    expect(run.sources.hr).toEqual({ state: "file", people: 2, error: null });
    expect(run.sources.time.state).toBe("off");
    expect(codes(slipOf(run, "emily@example.com"))).toEqual(expect.arrayContaining(["no-iban", "no-national-id"]));
    const s = (await app.as(FATMA)("GET", "/api/v1/runs/2026-11/payslips/ali@example.com")).body;
    expect(s.language).toBe("tr");
    expect((await app.as(FATMA)("GET", "/api/v1/people")).body.people.map((p: any) => p.person)).toEqual(["ali@example.com", "emily@example.com"]);
  });
});
