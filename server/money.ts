// Money as whole numbers: every amount is kept in kuruş, and every sum is of whole numbers, so nothing rounds twice. A
// rate is kept as a whole number of ten-thousandths of a percent: 14% is 140000, 0.759% is 7590, so the rates the file
// sets are exact and each line is rounded to the kuruş once, half away from zero.

/** a * b / c, rounded half away from zero, on whole numbers. */
function mulDiv(a: bigint, b: bigint, c: bigint): bigint {
  const n = a * b;
  const neg = n < 0n !== c < 0n;
  const abs = (x: bigint) => (x < 0n ? -x : x);
  const q = (abs(n) * 2n + abs(c)) / (abs(c) * 2n);
  return neg ? -q : q;
}

/** One hundred percent, in the units rates are kept in. */
export const PERCENT = 1_000_000;

/** amount * rate, where rate is in ten-thousandths of a percent (PERCENT is 100%), rounded to the kuruş. */
export const ofRate = (amount: number, rate: number) => Number(mulDiv(BigInt(amount), BigInt(rate), BigInt(PERCENT)));

/** amount * num / den, rounded to the kuruş. */
export const share = (amount: number, num: number, den: number) => Number(mulDiv(BigInt(amount), BigInt(num), BigInt(den)));

/** 14, "14%", "0.759%", "20,75 %": a rate, or null. Up to four decimals. */
export function parseRate(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/\s*%$/, "").replace(",", ".") : "";
  const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(s);
  if (!m) return null;
  const r = Number(m[1]) * 10_000 + Number((m[2] ?? "").padEnd(4, "0"));
  return r <= PERCENT * 10 ? r : null;
}

/** A rate as the file writes it: 140000 is "14%", 7590 is "0.759%". */
export function rateText(rate: number, sep = "."): string {
  const whole = Math.trunc(rate / 10_000);
  const frac = String(rate % 10_000)
    .padStart(4, "0")
    .replace(/0+$/, "");
  return `${whole}${frac ? sep + frac : ""}%`;
}

/** Kuruş as a decimal text with the separator given: 123456 is 1234.56 or 1234,56. */
export function decimalText(kurus: number, sep = "."): string {
  const neg = kurus < 0;
  const s = String(Math.abs(kurus)).padStart(3, "0");
  return `${neg ? "-" : ""}${s.slice(0, -2)}${sep}${s.slice(-2)}`;
}

/** Kuruş as people read it on a payslip: 1234567 is "12.345,67" in Turkish and German, "12,345.67" in English. */
export function moneyText(kurus: number, lang: "en" | "tr" | "de"): string {
  const [th, dec] = lang === "en" ? [",", "."] : [".", ","];
  const neg = kurus < 0;
  const s = String(Math.abs(kurus)).padStart(3, "0");
  const whole = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, th);
  return `${neg ? "-" : ""}${whole}${dec}${s.slice(-2)}`;
}

/** 45000, "45.000,00", "45,000.50", "26005.50 TL": kuruş, or null. Negative amounts are kept. */
export function parseAmount(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[\s ]/g, "").replace(/(TL|TRY|₺)$/i, "");
  if (!s) return null;
  const neg = s.startsWith("-");
  s = s.replace(/^-/, "");
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    s = s.replace(dec === "." ? /,/g : /\./g, "").replace(dec, ".");
  } else if (lastComma >= 0) s = /^\d+,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  else if (lastDot >= 0 && (s.split(".").length > 2 || /^\d{1,3}\.\d{3}$/.test(s))) s = s.replace(/\./g, "");
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(n)) return null;
  return neg ? -n : n;
}

/** An IBAN checked by its mod-97 digits; TR IBANs are 26 characters. Returns it without spaces, upper case. */
export function iban(raw: string): string | null {
  const s = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return null;
  if (s.startsWith("TR") && s.length !== 26) return null;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1 ? s : null;
}

/** An IBAN with only its first and last four characters: TR33 **** 8413 26. */
export const maskIban = (s: string) => `${s.slice(0, 4)} **** ${s.slice(-4)}`;

/** A T.C. kimlik number, both check digits verified. */
export function tckn(raw: string): string | null {
  const s = raw.replace(/\s/g, "");
  if (!/^[1-9]\d{10}$/.test(s)) return null;
  const d = [...s].map(Number);
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  if ((((odd * 7 - even) % 10) + 10) % 10 !== d[9]) return null;
  return d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10] ? s : null;
}

/** A tax number (VKN) of 10 digits, its check digit verified. */
export function vkn(raw: string): string | null {
  const s = raw.replace(/\s/g, "");
  if (!/^\d{10}$/.test(s)) return null;
  const d = [...s].map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const t = (d[i]! + 9 - i) % 10;
    let v = (t * 2 ** (9 - i)) % 9;
    if (t !== 0 && v === 0) v = 9;
    sum += v;
  }
  return (10 - (sum % 10)) % 10 === d[9] ? s : null;
}
