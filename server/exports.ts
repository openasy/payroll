// What finance takes out of a run: the bank's payment file, the payroll summary (bordro icmali), the data the
// accountant files the Muhtasar ve Prim Hizmet Beyannamesi with, a journal for the books, and each payslip as a PDF.
// Payroll files nothing with SGK or the tax office itself: these go to your accountant or payroll provider. Every file
// taken out is written to the access log.
import { bankCsv, bankPain001, type Payment } from "./bank.ts";
import { csvText } from "./csv.ts";
import { maskIban, decimalText, moneyText, rateText } from "./money.ts";
import { payslipPdf, type PdfRow } from "./pdf.ts";
import type { Payroll, RunRow, SlipOut } from "./payroll.ts";
import { bad, conflict, forbidden, type Actor } from "./store.ts";
import { dayText, monthText, wordsOf } from "./words.ts";

export type ExportKind = "summary" | "muhsgk" | "journal";
export const EXPORT_KINDS: ExportKind[] = ["summary", "muhsgk", "journal"];

export function createExports(p: Payroll) {
  const locked = (r: RunRow) => r.state === "approved" || r.state === "paid";
  const fileName = (r: RunRow, what: string, ext: string) => `payroll-${r.month}-${what}.${ext}`;

  /** The bank's file: net pay and expenses paid back to each person's IBAN, as CSV or pain.001. */
  function bankFile(who: Actor, id: string, query: URLSearchParams) {
    if (!p.isFinance(who)) throw forbidden("The bank file holds IBANs and pay; it needs the editor role.");
    const c = p.cfg();
    const r = p.mustRun(id);
    if (!locked(r)) throw conflict("The bank file is made once the run is approved.");
    const format = query.get("format") ?? c.bank.format;
    if (format !== "csv" && format !== "pain.001") throw bad("format is csv or pain.001.");
    if (format === "pain.001" && !c.company.iban) throw conflict("pain.001 needs company.iban in the file: the account pay goes out from.");
    const description = c.bank.description.replace("{month}", r.month);
    const payments: Payment[] = [];
    const missing: string[] = [];
    for (const { row, data } of p.runSlips(r)) {
      if (data.slip.paid <= 0) continue;
      if (!data.iban) missing.push(row.name);
      else
        payments.push({
          name: row.name,
          iban: data.iban,
          amount: data.slip.paid,
          employeeId: row.employee_id,
          reference: `${r.month}-${row.employee_id ?? row.person}`,
        });
    }
    p.access(who, "bank-file", r.id, null, `${format}, ${payments.length} payments`);
    p.event(r.id, who, "bank-file", format);
    p.count(p.counters.exports, "bank");
    const headers = { "x-payroll-missing-iban": encodeURIComponent(missing.join(", ")) };
    if (format === "csv")
      return {
        filename: fileName(r, "bank", "csv"),
        type: "text/csv; charset=utf-8",
        body: bankCsv(payments, description, c.exports.separator, c.exports.decimal),
        headers,
      };
    return {
      filename: fileName(r, "bank", "xml"),
      type: "application/xml",
      body: bankPain001(payments, {
        debtor: { name: c.company.name, iban: c.company.iban, bic: c.company.bic },
        messageId: `PAYROLL-${r.month}-${r.id.slice(0, 8)}`,
        createdAt: new Date(p.store.clock()).toISOString(),
        payDate: r.pay_date,
        description,
      }),
      headers,
    };
  }

  /** The accountant's files. The summary is there for a draft too, to check; the others once the run is approved. */
  function exportFile(who: Actor, id: string, kind: string) {
    if (!p.isViewer(who)) throw forbidden("Exports need the viewer role.");
    if (!EXPORT_KINDS.includes(kind as ExportKind)) throw bad(`The export is one of ${EXPORT_KINDS.join(", ")}.`);
    const c = p.cfg();
    const r = p.mustRun(id);
    if (kind !== "summary" && !locked(r)) throw conflict(`The ${kind} file is made once the run is approved.`);
    const dec = c.exports.decimal;
    const money = (n: number) => decimalText(n, dec);
    const slips = p.runSlips(r);
    const rows: Array<Array<string | number | null>> = [];
    const sum = (lines: Array<{ code: string; amount: number }>, test: (code: string) => boolean) =>
      lines.filter((l) => test(l.code)).reduce((n, l) => n + l.amount, 0);
    if (kind === "summary") {
      rows.push([
        "employee_number",
        "name",
        "national_id",
        "department",
        "days",
        "base",
        "overtime",
        "other_earnings",
        "gross",
        "sgk_base",
        "sgk_employee",
        "unemployment_employee",
        "income_tax_base",
        "cumulative_income_tax_base",
        "income_tax",
        "income_tax_exemption",
        "stamp_tax",
        "stamp_tax_exemption",
        "deductions",
        "net",
        "expenses",
        "paid",
        "employer_sgk",
        "employer_discount",
        "employer_unemployment",
        "employer_cost",
      ]);
      for (const { row, data } of slips) {
        const l = data.slip.lines;
        const base = sum(l, (x) => x === "base");
        const overtime = sum(l, (x) => x.startsWith("overtime:"));
        rows.push([
          row.employee_id,
          row.name,
          data.nationalId,
          data.departmentName,
          data.slip.days,
          money(base),
          money(overtime),
          money(data.slip.gross - base - overtime),
          money(data.slip.gross),
          money(data.slip.sgkBase),
          money(-sum(l, (x) => x === "sgk_employee")),
          money(-sum(l, (x) => x === "unemployment_employee")),
          money(data.slip.taxBase),
          money(data.slip.cumulativeTaxBase),
          money(-sum(l, (x) => x === "income_tax")),
          money(sum(l, (x) => x === "income_tax_exemption")),
          money(-sum(l, (x) => x === "stamp_tax")),
          money(sum(l, (x) => x === "stamp_tax_exemption")),
          money(-l.filter((x) => x.kind === "deduction" && x.code.startsWith("item:")).reduce((n, x) => n + x.amount, 0)),
          money(data.slip.net),
          money(sum(l, (x) => x === "expenses")),
          money(data.slip.paid),
          money(sum(l, (x) => x === "employer_sgk")),
          money(-sum(l, (x) => x === "employer_discount")),
          money(sum(l, (x) => x === "employer_unemployment")),
          money(data.slip.employerCost),
        ]);
      }
    } else if (kind === "muhsgk") {
      // What the Muhtasar ve Prim Hizmet Beyannamesi asks of each person; the accountant or provider files it.
      rows.push([
        "national_id",
        "first_names",
        "last_name",
        "document_type",
        "days",
        "missing_days",
        "missing_day_code",
        "start",
        "end",
        "sgk_base",
        "income_tax_base",
        "income_tax",
        "income_tax_exemption",
        "income_tax_due",
        "stamp_tax_due",
        "employee_number",
      ]);
      const first = `${r.month}-01`;
      for (const { row, data } of slips) {
        const parts = row.name.trim().split(/\s+/);
        const l = data.slip.lines;
        const whole = data.start <= first && (!data.end || data.end.slice(0, 7) > r.month);
        rows.push([
          data.nationalId,
          parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0]!,
          parts.length > 1 ? parts.at(-1)! : "",
          "1",
          data.slip.days,
          whole ? 30 - data.slip.days : 0,
          whole && data.slip.days < 30 ? data.missingCode : null,
          data.start.slice(0, 7) === r.month ? data.start : null,
          data.end && data.end.slice(0, 7) === r.month ? data.end : null,
          money(data.slip.sgkBase),
          money(data.slip.taxBase),
          money(-sum(l, (x) => x === "income_tax")),
          money(sum(l, (x) => x === "income_tax_exemption")),
          money(data.slip.incomeTax),
          money(data.slip.stampTax),
          row.employee_id,
        ]);
      }
    } else {
      // A journal for the books: wages and the employer's share on each department's expense account, against what
      // is owed to the people, SGK and the tax office.
      rows.push(["date", "account", "description", "debit", "credit"]);
      const date = r.pay_date;
      const what = `Payroll ${r.month}`;
      const debit = new Map<string, number>();
      const credit = new Map<string, number>();
      const add = (m: Map<string, number>, account: string, amount: number) => amount && m.set(account, (m.get(account) ?? 0) + amount);
      for (const { data } of slips) {
        const l = data.slip.lines;
        const expense = (data.department && c.accounts.departments[data.department]) || c.accounts.expense;
        add(debit, expense, data.slip.employerCost);
        const sgk = -sum(l, (x) => x === "sgk_employee" || x === "unemployment_employee") + sum(l, (x) => x.startsWith("employer_"));
        add(credit, c.accounts.sgk, sgk);
        add(credit, c.accounts.tax, data.slip.incomeTax + data.slip.stampTax);
        for (const x of l.filter((y) => y.kind === "deduction" && y.code.startsWith("item:"))) {
          const it = c.items.find((i) => `item:${i.id}` === x.code);
          add(credit, it?.account ?? c.accounts.net, -x.amount);
        }
        add(credit, c.accounts.net, data.slip.net);
      }
      for (const [a, n] of debit) rows.push([date, a, what, money(n), null]);
      for (const [a, n] of credit) rows.push([date, a, what, null, money(n)]);
    }
    p.access(who, "export", r.id, null, kind);
    p.event(r.id, who, "exported", kind);
    p.count(p.counters.exports, kind);
    return { filename: fileName(r, kind, "csv"), type: "text/csv; charset=utf-8", body: csvText(rows, c.exports.separator) };
  }

  /** A payslip as a PDF, in the language asked for. */
  function payslipFile(slip: SlipOut) {
    const c = p.cfg();
    const lang = slip.language;
    const w = wordsOf(lang);
    const m = (n: number) => `${moneyText(n, lang)} TL`;
    const qty = (n: number | undefined, unit: string | undefined) =>
      n === undefined
        ? undefined
        : unit === "hours"
          ? `${moneyText(n, lang).replace(/[.,]00$/, "")} ${w("hourUnit")}`
          : `${String(n).replace(".", lang === "en" ? "." : ",")} ${w("dayUnit")}`;
    const row = (l: SlipOut["lines"][number]): PdfRow => ({
      label: l.label,
      quantity: qty(l.quantity, l.unit),
      base: l.base !== undefined && l.code !== "base" ? moneyText(l.base, lang) : undefined,
      rate: l.rate !== undefined ? rateText(l.rate, lang === "en" ? "." : ",") : undefined,
      amount: m(l.amount),
      note: l.agreedNet !== undefined ? w("agreedNet", { amount: m(l.agreedNet) }) : (l.note ?? undefined),
    });
    const earnings = slip.lines.filter((l) => l.kind === "earning");
    const deductions = slip.lines.filter((l) => l.kind === "deduction" || l.kind === "tax");
    const employer = slip.lines.filter((l) => l.kind === "employer");
    const payments = slip.lines.filter((l) => l.kind === "payment");
    const head = { label: "", quantity: w("quantity"), base: w("basis"), rate: w("rate"), amount: w("amount") };
    return payslipPdf({
      title: `${w("payslip")} · ${monthText(slip.run.month, lang)}`,
      left: [
        [w("company"), c.company.name],
        ...(c.company.taxNumber ? ([[w("taxNumber"), c.company.taxNumber]] as Array<[string, string]>) : []),
        ...(c.company.sgkNumber ? ([[w("sgkNumber"), c.company.sgkNumber]] as Array<[string, string]>) : []),
        [w("employee"), slip.name],
        ...(slip.employeeId ? ([[w("number"), slip.employeeId]] as Array<[string, string]>) : []),
        ...(slip.nationalId ? ([[w("nationalId"), slip.nationalId]] as Array<[string, string]>) : []),
        ...(slip.department ? ([[w("department"), slip.department.name]] as Array<[string, string]>) : []),
      ],
      right: [
        [w("period"), monthText(slip.run.month, lang)],
        [w("payDate"), dayText(slip.run.payDate, lang)],
        [w("days"), String(slip.days)],
        ...(slip.iban ? ([[w("iban"), slip.iban]] as Array<[string, string]>) : []),
      ],
      sections: [
        { title: w("earnings"), head, rows: [...earnings.map(row), { label: w("gross"), amount: m(slip.gross), bold: true }] },
        { title: w("deductions"), head, rows: [...deductions.map(row), { label: w("net"), amount: m(slip.net), bold: true }] },
        ...(payments.length ? [{ title: w("paid"), rows: payments.map(row) }] : []),
        {
          title: w("bases"),
          rows: [
            { label: w("sgkBase"), amount: m(slip.sgkBase) },
            { label: w("taxBase"), amount: m(slip.taxBase) },
            { label: w("cumulative"), amount: m(slip.cumulativeTaxBase) },
          ],
        },
        { title: w("employer"), head, rows: [...employer.map(row), { label: w("employerCost"), amount: m(slip.employerCost), bold: true }] },
      ],
      totals: [
        [w("net"), m(slip.net)],
        [w("paid"), m(slip.paid)],
      ],
      footer: w("footer", {
        year: slip.run.rulesYear,
        by: slip.run.approvedBy ?? "",
        day: slip.run.approvedAt ? dayText(slip.run.approvedAt, lang) : "",
      }),
    });
  }

  const payslipName = (slip: SlipOut) => `payslip-${slip.run.month}-${(slip.employeeId ?? slip.name).replace(/[^A-Za-z0-9_-]+/g, "-")}.pdf`;

  return { bankFile, exportFile, payslipFile, payslipName, maskIban };
}

export type Exports = ReturnType<typeof createExports>;
