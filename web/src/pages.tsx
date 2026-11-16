// Integrations (HR, Time, Expenses, and the call Time answers) and the read-only settings file with each year's rates.
import { Callout, PageHeader, Panel, StatusBadge, useLocalePreference } from "@openasy/ui";
import type { ReactNode } from "react";
import type { Ctx } from "./App.tsx";
import type { Integrations, LinkState, Settings, YearRules } from "./api.ts";
import { Code, money, rate, useLoad, when } from "./common.tsx";
import { FileSettingsPage, type FileSettingsGroup } from "./FileSettings.tsx";
import { useT, type T } from "./i18n.ts";

function LinkPanel({
  title,
  detail,
  link,
  example,
  children,
}: {
  title: string;
  detail: string;
  link: LinkState | null;
  example: string;
  children?: ReactNode;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const state = !link?.configured ? "off" : link.errorAt && (!link.okAt || link.errorAt > link.okAt) ? "failing" : link.okAt ? "ok" : "waiting";
  return (
    <Panel
      title={title}
      description={detail}
      aria-label={title}
      actions={
        <StatusBadge tone={state === "ok" ? "success" : state === "failing" ? "danger" : state === "waiting" ? "warning" : "neutral"}>
          {t(`integrations.state.${state}`)}
        </StatusBadge>
      }
    >
      {!link?.configured ? (
        <Code label={title}>{example}</Code>
      ) : (
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          {link.url && <span className="font-mono text-fg">{link.url}</span>}
          {children}
          {link.okAt && <span>{t("integrations.okAt", { when: when(link.okAt, locale) })}</span>}
          {state === "failing" && link.error && <span className="text-danger-text">{link.error}</span>}
        </div>
      )}
    </Panel>
  );
}

/** What Payroll asks Time for, so Time can answer it. */
export const TIME_CALL = `GET /api/v1/payroll?month=2026-11
Authorization: Bearer <a Time token with the viewer role>

{ "month": "2026-11",
  "people": [
    { "email": "ali@example.com", "employeeId": "1042",
      "hours": 172.5,
      "overtime": [{ "kind": "overtime", "hours": 6.5 }],
      "pendingHours": 4 } ] }`;

export function IntegrationsPage(ctx: Ctx) {
  const t = useT();
  const [links] = useLoad<Integrations>(ctx.call, "/api/v1/integrations");
  if (links === undefined) return <PageHeader title={t("integrations.title")} description={t("loading")} />;
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      <div className="pay-halves grid gap-2.5">
        <LinkPanel
          title="HR"
          detail={t("integrations.hr")}
          link={links?.hr ?? null}
          example={`hr:
  url: http://hr:8080
  token: PAYROLL_HR_TOKEN   # an HR token with the viewer role`}
        >
          <span>GET /api/v1/payroll?month=</span>
        </LinkPanel>
        <LinkPanel
          title="Time"
          detail={t("integrations.time")}
          link={links?.time ?? null}
          example={`time:
  url: http://time:8080
  token: PAYROLL_TIME_TOKEN`}
        >
          <span>GET /api/v1/payroll?month=</span>
        </LinkPanel>
        <LinkPanel
          title="Expenses"
          detail={t("integrations.expenses")}
          link={links?.expenses ?? null}
          example={`expenses:
  url: http://expenses:8080
  token: PAYROLL_EXPENSES_TOKEN   # an Expenses token with the editor role`}
        >
          {links && links.expenses.waiting > 0 && <span className="text-warning-text">{t("integrations.waiting", { count: links.expenses.waiting })}</span>}
        </LinkPanel>
        <Panel title={t("integrations.timeCall")} description={t("integrations.timeCallDetail")}>
          <Code label={t("integrations.timeCall")}>{TIME_CALL}</Code>
          <a href="/api/docs/" className="mt-2 block text-xs">
            {t("integrations.reference")}
          </a>
        </Panel>
      </div>
    </>
  );
}

function rulesGroup(r: YearRules, t: T, locale: string): FileSettingsGroup {
  const at = `rules.${r.year}`;
  const ceiling = "times" in r.sgk.ceiling ? t("settings.times", { n: r.sgk.ceiling.times / 100 }) : money(r.sgk.ceiling.amount, locale);
  let from = 0;
  const brackets = r.incomeTax.brackets
    .map((b) => {
      const text =
        b.upto === null
          ? t("settings.above", { from: money(from, locale), rate: rate(b.rate, locale) })
          : t("settings.upTo", { to: money(b.upto, locale), rate: rate(b.rate, locale) });
      from = b.upto ?? from;
      return text;
    })
    .join("; ");
  return {
    title: t("settings.rulesOf", { year: r.year }),
    description: r.checked ? t("settings.checked") : t("settings.notChecked"),
    items: [
      {
        label: t("settings.checkedLabel"),
        value: <StatusBadge tone={r.checked ? "success" : "danger"}>{r.checked ? t("settings.yes") : t("settings.no")}</StatusBadge>,
        path: `${at}.checked`,
      },
      {
        label: t("settings.minimumWage"),
        value: r.minimumWage
          .map((m) => (r.minimumWage.length > 1 ? `${t("settings.fromMonth", { month: m.from })} ${money(m.amount, locale)}` : money(m.amount, locale)))
          .join(", "),
        path: `${at}.minimum_wage`,
      },
      {
        label: t("settings.sgkEmployee"),
        value: `${rate(r.sgk.employee, locale)} + ${rate(r.sgk.unemploymentEmployee, locale)}`,
        path: `${at}.sgk.employee`,
      },
      {
        label: t("settings.sgkEmployer"),
        value: `${rate(r.sgk.employer, locale)} + ${rate(r.sgk.unemploymentEmployer, locale)}${r.sgk.employerDiscount ? `, ${t("settings.discount", { rate: rate(r.sgk.employerDiscount, locale) })}` : ""}`,
        path: `${at}.sgk.employer`,
      },
      { label: t("settings.ceiling"), value: ceiling, path: `${at}.sgk.ceiling` },
      { label: t("settings.brackets"), value: brackets, path: `${at}.income_tax.brackets` },
      { label: t("settings.stamp"), value: rate(r.stampTax.rate, locale), path: `${at}.stamp_tax.rate` },
      {
        label: t("settings.exemption"),
        value: r.incomeTax.minimumWageExemption && r.stampTax.minimumWageExemption ? t("settings.yes") : t("settings.no"),
        path: `${at}.income_tax.minimum_wage_exemption`,
      },
    ],
  };
}

export function SettingsFilePage({ settings }: Ctx & { settings: Settings }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const f = settings.file;
  const c = settings.config;
  const applied = f?.appliedAt ? when(f.appliedAt, locale) : t("settings.notYet");
  return (
    <FileSettingsPage
      file="payroll.yaml"
      applied={applied}
      yaml={settings.yaml || t("settings.noFile")}
      problems={
        <>
          {f?.error && (
            <Callout tone="danger" title={t("file.notApplied")} className="mb-2.5">
              {f.error}
            </Callout>
          )}
          {!!f?.warnings.length && (
            <Callout tone="warning" title={t("settings.warnings")} className="mb-2.5">
              <ul className="pay-list">
                {f.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Callout>
          )}
        </>
      }
      groups={
        c
          ? [
              ...[...c.rules].reverse().map((r) => rulesGroup(r, t, locale)),
              {
                title: t("settings.pay"),
                items: [
                  { label: t("settings.company"), value: [c.company.name, c.company.taxNumber].filter(Boolean).join(", "), path: "company" },
                  { label: t("settings.payDay"), value: c.pay.day === "last" ? t("settings.lastDay") : String(c.pay.day), path: "pay.day" },
                  {
                    label: t("settings.basisLabel"),
                    value: `${t(`settings.basis.${c.pay.basis}`)}${c.pay.net.length ? `; ${t("settings.netPeople", { count: c.pay.net.length })}` : ""}`,
                    path: "pay.basis",
                  },
                  { label: t("settings.hoursPerMonth"), value: String(c.pay.hoursPerMonth), path: "pay.hours_per_month" },
                  {
                    label: t("settings.overtime"),
                    value: Object.entries(c.pay.overtime)
                      .map(([k, v]) => `${k} ${rate(v, locale)}`)
                      .join(", "),
                    path: "pay.overtime",
                  },
                  { label: t("settings.leavePayout"), value: c.pay.leavePayout ? t("settings.yes") : t("settings.no"), path: "pay.leave_payout" },
                  { label: t("settings.items"), value: c.items.map((i) => i.name).join(", "), path: "items" },
                ],
              },
              {
                title: t("settings.approvalFiles"),
                items: [
                  { label: t("settings.fourEyes"), value: c.approval.fourEyes ? t("settings.yes") : t("settings.no"), path: "approval.four_eyes" },
                  { label: t("settings.compare"), value: rate(c.compareThreshold, locale), path: "compare.threshold" },
                  { label: t("settings.bank"), value: `${c.bank.format}, “${c.bank.description}”`, path: "bank" },
                  {
                    label: t("settings.accounts"),
                    value: `${c.accounts.expense} / ${c.accounts.net}, ${c.accounts.tax}, ${c.accounts.sgk}`,
                    path: "accounts",
                  },
                  {
                    label: t("settings.exports"),
                    value: `${c.exports.separator === "\t" ? "Tab" : c.exports.separator} ${c.exports.decimal}`,
                    path: "exports",
                  },
                ],
              },
              {
                title: t("settings.links"),
                items: [
                  { label: "HR", value: c.hr ? c.hr.url : t("settings.filePeople", { count: c.people }), path: c.hr ? "hr" : "people" },
                  { label: "Time", value: c.time?.url ?? t("settings.off"), path: "time" },
                  { label: "Expenses", value: c.expenses?.url ?? t("settings.off"), path: "expenses" },
                ],
              },
            ]
          : []
      }
    />
  );
}
