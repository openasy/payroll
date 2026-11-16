// The words Payroll writes itself: the names of a payslip's lines and the payslip PDF, in English, Turkish and German.
// The names of one-off pay items come from the file. A payslip is written in the reader's language when the page asks
// for one, and in the file's `language` otherwise.
import type { Language } from "./config.ts";

const EN = {
  base: "Salary",
  baseHours: "Pay for hours worked",
  overtime: "Overtime",
  "overtime:overtime": "Overtime",
  "overtime:extra": "Extra hours",
  "overtime:holiday": "Work on a public holiday",
  leave_payout: "Unused annual leave paid out",
  sgk_employee: "SGK, employee's share",
  unemployment_employee: "Unemployment insurance, employee's share",
  income_tax: "Income tax",
  income_tax_exemption: "Minimum wage exemption, income tax",
  stamp_tax: "Stamp tax",
  stamp_tax_exemption: "Minimum wage exemption, stamp tax",
  expenses: "Expenses paid back",
  employer_sgk: "SGK, employer's share",
  employer_discount: "Treasury discount",
  employer_unemployment: "Unemployment insurance, employer's share",
  correction: "Correction for {month}",
  payslip: "Payslip",
  period: "Period",
  payDate: "Pay date",
  employee: "Employee",
  number: "Employee number",
  nationalId: "T.C. kimlik no",
  department: "Department",
  days: "Days paid",
  iban: "Paid to",
  earnings: "Earnings",
  deductions: "Deductions and taxes",
  employer: "Paid by the employer",
  gross: "Gross pay",
  net: "Net pay",
  paid: "Paid to you",
  employerCost: "Cost to the employer",
  sgkBase: "SGK base",
  taxBase: "Income tax base",
  bases: "Bases",
  cumulative: "Income tax base this year",
  amount: "Amount",
  basis: "Base",
  rate: "Rate",
  quantity: "Days or hours",
  dayUnit: "days",
  hourUnit: "hours",
  agreedNet: "agreed net {amount}",
  footer: "Calculated by OpenAsy Payroll with the rules of {year}. Approved by {by} on {day}.",
  company: "Employer",
  taxNumber: "Tax number",
  sgkNumber: "SGK workplace number",
};
export type Words = typeof EN;

const TR: Words = {
  base: "Maaş",
  baseHours: "Çalışılan saatlerin ücreti",
  overtime: "Fazla mesai",
  "overtime:overtime": "Fazla çalışma",
  "overtime:extra": "Fazla sürelerle çalışma",
  "overtime:holiday": "Resmî tatilde çalışma",
  leave_payout: "Kullanılmayan yıllık izin ücreti",
  sgk_employee: "SGK işçi payı",
  unemployment_employee: "İşsizlik sigortası işçi payı",
  income_tax: "Gelir vergisi",
  income_tax_exemption: "Asgari ücret gelir vergisi istisnası",
  stamp_tax: "Damga vergisi",
  stamp_tax_exemption: "Asgari ücret damga vergisi istisnası",
  expenses: "Ödenen masraflar",
  employer_sgk: "SGK işveren payı",
  employer_discount: "Hazine indirimi",
  employer_unemployment: "İşsizlik sigortası işveren payı",
  correction: "{month} düzeltmesi",
  payslip: "Ücret bordrosu",
  period: "Dönem",
  payDate: "Ödeme günü",
  employee: "Çalışan",
  number: "Sicil no",
  nationalId: "T.C. kimlik no",
  department: "Departman",
  days: "Ödenen gün",
  iban: "Ödendiği hesap",
  earnings: "Kazançlar",
  deductions: "Kesintiler ve vergiler",
  employer: "İşverenin ödediği",
  gross: "Brüt ücret",
  net: "Net ücret",
  paid: "Size ödenen",
  employerCost: "İşverene maliyet",
  sgkBase: "SGK matrahı",
  taxBase: "Gelir vergisi matrahı",
  bases: "Matrahlar",
  cumulative: "Kümülatif vergi matrahı",
  amount: "Tutar",
  basis: "Matrah",
  rate: "Oran",
  quantity: "Gün ya da saat",
  dayUnit: "gün",
  hourUnit: "saat",
  agreedNet: "anlaşılan net {amount}",
  footer: "OpenAsy Payroll ile {year} kurallarına göre hesaplandı. {day} tarihinde {by} onayladı.",
  company: "İşveren",
  taxNumber: "Vergi no",
  sgkNumber: "SGK işyeri sicil no",
};

const DE: Words = {
  base: "Gehalt",
  baseHours: "Lohn für geleistete Stunden",
  overtime: "Überstunden",
  "overtime:overtime": "Überstunden",
  "overtime:extra": "Mehrarbeit",
  "overtime:holiday": "Arbeit an einem Feiertag",
  leave_payout: "Ausgezahlter Resturlaub",
  sgk_employee: "SGK, Arbeitnehmeranteil",
  unemployment_employee: "Arbeitslosenversicherung, Arbeitnehmeranteil",
  income_tax: "Einkommensteuer",
  income_tax_exemption: "Mindestlohnfreibetrag, Einkommensteuer",
  stamp_tax: "Stempelsteuer",
  stamp_tax_exemption: "Mindestlohnfreibetrag, Stempelsteuer",
  expenses: "Erstattete Auslagen",
  employer_sgk: "SGK, Arbeitgeberanteil",
  employer_discount: "Nachlass des Schatzamts",
  employer_unemployment: "Arbeitslosenversicherung, Arbeitgeberanteil",
  correction: "Korrektur für {month}",
  payslip: "Gehaltsabrechnung",
  period: "Zeitraum",
  payDate: "Zahltag",
  employee: "Mitarbeiter",
  number: "Personalnummer",
  nationalId: "T.C.-Kimlik-Nr.",
  department: "Abteilung",
  days: "Bezahlte Tage",
  iban: "Gezahlt auf",
  earnings: "Bezüge",
  deductions: "Abzüge und Steuern",
  employer: "Vom Arbeitgeber gezahlt",
  gross: "Brutto",
  net: "Netto",
  paid: "An Sie ausgezahlt",
  employerCost: "Kosten des Arbeitgebers",
  sgkBase: "SGK-Bemessungsgrundlage",
  taxBase: "Steuerbemessungsgrundlage",
  bases: "Bemessungsgrundlagen",
  cumulative: "Steuerbemessungsgrundlage im Jahr",
  amount: "Betrag",
  basis: "Grundlage",
  rate: "Satz",
  quantity: "Tage oder Stunden",
  dayUnit: "Tage",
  hourUnit: "Stunden",
  agreedNet: "vereinbartes Netto {amount}",
  footer: "Berechnet von OpenAsy Payroll nach den Regeln für {year}. Genehmigt von {by} am {day}.",
  company: "Arbeitgeber",
  taxNumber: "Steuernummer",
  sgkNumber: "SGK-Betriebsnummer",
};

const WORDS: Record<Language, Words> = { en: EN, tr: TR, de: DE };

/** The words of a language, with {placeholders} filled. */
export function wordsOf(lang: Language) {
  const w = WORDS[lang];
  return (key: keyof Words, values: Record<string, string | number> = {}) => w[key].replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
}

/** The month as people write it: "November 2026", "Kasım 2026", "November 2026". */
export const monthText = (month: string, lang: Language) =>
  new Date(`${month}-15T12:00:00Z`).toLocaleDateString(lang, { month: "long", year: "numeric", timeZone: "UTC" });

/** A day as people write it: 25 Nov 2026, 25 Kas 2026, 25. Nov. 2026. */
export const dayText = (d: string, lang: Language) =>
  new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The name of a payslip line in a language: the file's name for one-off items. */
export function lineName(code: string, lang: Language, line: { name?: string; corrects?: string; unit?: string }): string {
  const w = wordsOf(lang);
  if (code === "base") return line.unit === "hours" ? w("baseHours") : w("base");
  if (code.startsWith("item:")) {
    const name = line.name ?? code.slice(5);
    return line.corrects ? `${name}: ${w("correction", { month: monthText(line.corrects, lang) })}` : name;
  }
  if (code.startsWith("overtime:")) return code in WORDS[lang] ? w(code as keyof Words) : `${w("overtime")} (${code.slice(9)})`;
  return code in WORDS[lang] ? w(code as keyof Words) : code;
}

export const toLanguage = (v: string | null | undefined): Language | null => {
  const l = (v ?? "").toLowerCase().slice(0, 2);
  return l === "en" || l === "tr" || l === "de" ? l : null;
};
