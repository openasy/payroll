// What the pages share: data loading with the session, formatting money, rates and months, and the state a run is shown in.
import { useAuth } from "@openasy/auth/react";
import { StatusBadge, type Tone } from "@openasy/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, MfaSetupRequired, Unauthorized, type Flag, type Level, type RunState } from "./api.ts";
import type { T } from "./i18n.ts";
import { viewerLocale } from "./i18n.ts";

/** Data loading with the session; when it ends, the sign-in screen comes back. */
export function useApi() {
  const { expired, refresh } = useAuth();
  return useCallback(
    async <R,>(path: string, init?: RequestInit): Promise<R> => {
      try {
        return await api<R>(path, init);
      } catch (err) {
        if (err instanceof Unauthorized) expired();
        if (err instanceof MfaSetupRequired) void refresh();
        throw err;
      }
    },
    [expired, refresh],
  );
}
export type Call = ReturnType<typeof useApi>;

/** Loads a path when it changes; `reload` loads it again. undefined while loading, null when it failed. */
export function useLoad<R>(call: Call, path: string | null) {
  const [data, setData] = useState<R | null>();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void call<R>(path).then(
      (d) => live && setData(d),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
  }, [call, path, n]);
  return [data, () => setN((x) => x + 1)] as const;
}

export const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });
export const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
export const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });

/** A status line after something was done, read out by screen readers. */
export function Notice({ children, tone = "success" }: { children: ReactNode; tone?: "success" | "danger" }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`mb-2.5 rounded-md px-3 py-2 text-sm text-fg ${tone === "danger" ? "bg-danger-soft" : "bg-success-soft"}`}
    >
      {children}
    </div>
  );
}

export type Note = { text: string; tone?: "danger" } | null;

export function Code({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <pre aria-label={label} className="pay-code m-0 overflow-x-auto rounded-md bg-canvas px-2.5 py-2 font-mono text-2xs leading-relaxed text-fg">
      {children}
    </pre>
  );
}

// ---------------------------------------------------------------- formatting

/** Kuruş as people read it: 6400000 is "64,000.00 TL" in English and "64.000,00 TL" in Turkish. */
export function money(kurus: number, locale: string = viewerLocale()) {
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(kurus / 100)} TL`;
}

/** An amount as typed in a field: "2400", "2.400,50", "-1.500" or "2,400.50"; kuruş, or null when it is not one. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/\s|TL|TRY|₺/gi, "");
  const neg = s.startsWith("-");
  s = s.replace(/^-/, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  const dec = lastComma > lastDot ? (/,\d{1,2}$/.test(s) ? "," : null) : lastDot > lastComma ? (/\.\d{1,2}$/.test(s) ? "." : null) : null;
  s = dec === "," ? s.replace(/\./g, "").replace(",", ".") : dec === "." ? s.replace(/,/g, "") : s.replace(/[.,]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  const n = Number(w) * 100 + Number(f.padEnd(2, "0"));
  return neg ? -n : n;
}

/** A change between two amounts as a share: +4.2% or -12%. */
export function change(now: number, was: number, locale: string = viewerLocale()): string {
  if (!was) return "";
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format((now - was) / was);
}

/** A number as typed: "1,5" or "1.5"; null when it is not one above 0. */
export function parseNumber(raw: string): number | null {
  const n = Number(raw.trim().replace(",", "."));
  return raw.trim() && Number.isFinite(n) && n > 0 ? n : null;
}

export const num = (n: number, locale: string = viewerLocale(), digits = 2) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);

/** A rate kept in ten-thousandths of a percent (140000 is 14%), as the language writes it: 14% or %14. */
export const rate = (r: number, locale: string = viewerLocale()) =>
  new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 4 }).format(r / 1_000_000);

/** Hours kept in hundredths: 650 is 6.5. */
export const hours = (h: number, locale: string = viewerLocale()) => num(h / 100, locale);

export const day = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const shortDay = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
export const monthName = (m: string, locale: string = viewerLocale()) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
export const when = (iso: string, locale: string = viewerLocale()) =>
  new Date(iso).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Today as YYYY-MM-DD in the browser's zone. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The first and last day of a month, YYYY-MM. */
export function monthRange(m: string): { from: string; to: string } {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, "0")}` };
}

/** The last n months, newest first, as YYYY-MM. */
export function lastMonths(n: number, from = today()): string[] {
  const [y, m] = from.split("-").map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 15));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

// ---------------------------------------------------------------- runs

export const RUN_TONE: Record<RunState, Tone> = { draft: "neutral", submitted: "warning", approved: "success", paid: "info" };

export function RunBadge({ state, t }: { state: RunState; t: T }) {
  return <StatusBadge tone={RUN_TONE[state]}>{t(`state.${state}`)}</StatusBadge>;
}

export const LEVEL_TONE: Record<Level, Tone> = { error: "danger", warning: "warning", info: "neutral" };

/** A payslip's checks as small badges, the worst first. */
export function Flags({ flags, t }: { flags: Flag[]; t: T }) {
  const order: Level[] = ["error", "warning", "info"];
  return (
    <span className="inline-flex flex-wrap gap-1">
      {[...flags]
        .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
        .map((f) => (
          <StatusBadge key={f.code + (f.detail ?? "")} tone={LEVEL_TONE[f.level]}>
            {t(`flag.${f.code}`)}
            {f.detail ? ` ${f.detail}` : ""}
          </StatusBadge>
        ))}
    </span>
  );
}

/** A link that downloads a file from the API, styled as a small button. */
export function Download({ href, label, children, disabled }: { href: string; label: string; children: ReactNode; disabled?: boolean }) {
  return disabled ? (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs text-fg-muted opacity-60" aria-disabled="true">
      {children}
    </span>
  ) : (
    <a
      href={href}
      download
      aria-label={label}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong px-2 text-xs text-fg no-underline hover:bg-subtle"
    >
      {children}
    </a>
  );
}
