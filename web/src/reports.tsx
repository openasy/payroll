// A year's pay: cost by month against the month before, by department, and each person's year so far, from approved
// and paid runs.
import { BarList, Callout, DataTable, KpiCard, KpiGrid, PageHeader, Panel, SelectField, useLocalePreference, type Column } from "@openasy/ui";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { CostReport } from "./api.ts";
import { money, monthName, today, useLoad } from "./common.tsx";
import { useT } from "./i18n.ts";

type PersonRow = CostReport["people"][number];

export function ReportsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const thisYear = Number(today().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [r] = useLoad<CostReport>(ctx.call, `/api/v1/reports/cost?year=${year}`);
  const months = (r?.months ?? []).filter((m) => m.totals && (m.state === "approved" || m.state === "paid"));
  const sum = (k: "gross" | "net" | "employerCost" | "sgkDue" | "taxDue") => months.reduce((n, m) => n + (m.totals?.[k] ?? 0), 0);
  const columns: Column<PersonRow>[] = [
    { id: "name", header: t("slip.person"), cell: (p) => p.name, sortValue: (p) => p.name },
    { id: "department", header: t("slip.department"), cell: (p) => p.department ?? "", sortValue: (p) => p.department ?? "" },
    { id: "months", header: t("reports.months"), cell: (p) => p.months, align: "right" },
    { id: "gross", header: t("totals.gross"), cell: (p) => money(p.gross, locale), align: "right", mono: true, sortValue: (p) => p.gross },
    { id: "net", header: t("totals.net"), cell: (p) => money(p.net, locale), align: "right", mono: true, sortValue: (p) => p.net },
    { id: "tax", header: t("totals.incomeTax"), cell: (p) => money(p.incomeTax, locale), align: "right", mono: true, sortValue: (p) => p.incomeTax },
    { id: "base", header: t("slip.cumulative"), cell: (p) => money(p.taxBase, locale), align: "right", mono: true, sortValue: (p) => p.taxBase },
    { id: "cost", header: t("totals.employerCost"), cell: (p) => money(p.employerCost, locale), align: "right", mono: true, sortValue: (p) => p.employerCost },
  ];
  return (
    <>
      <PageHeader
        title={t("reports.title")}
        description={t("reports.description")}
        actions={
          <SelectField
            aria-label={t("reports.year")}
            value={String(year)}
            onChange={(e) => setYear(Number(e.target.value))}
            options={[thisYear, thisYear - 1, thisYear - 2].map((y) => ({ value: String(y), label: String(y) }))}
          />
        }
      />
      {r === null && <Callout tone="danger" title={t("loadFailed")} />}
      <KpiGrid minWidth={170} className="mb-2.5">
        <KpiCard
          label={t("totals.gross")}
          value={r ? money(sum("gross"), locale) : "–"}
          delta={{ label: t("reports.monthsN", { count: months.length }), intent: "neutral" }}
        />
        <KpiCard label={t("totals.net")} value={r ? money(sum("net"), locale) : "–"} />
        <KpiCard label={t("totals.employerCost")} value={r ? money(sum("employerCost"), locale) : "–"} />
        <KpiCard label={t("totals.sgkDue")} value={r ? money(sum("sgkDue"), locale) : "–"} />
        <KpiCard label={t("totals.taxDue")} value={r ? money(sum("taxDue"), locale) : "–"} />
      </KpiGrid>
      <div className="pay-halves mb-2.5 grid gap-2.5">
        <Panel title={t("reports.byMonth")}>
          {months.length ? (
            <BarList
              label={t("reports.byMonth")}
              items={months.map((m) => ({ id: m.month, label: monthName(m.month, locale), value: (m.totals?.employerCost ?? 0) / 100 }))}
              format={(v) => money(Math.round(v * 100), locale)}
            />
          ) : (
            <p className="m-0 text-xs text-fg-muted">{t("reports.none")}</p>
          )}
        </Panel>
        <Panel title={t("reports.byDepartment")}>
          {r?.departments.length ? (
            <BarList
              label={t("reports.byDepartment")}
              items={r.departments.map((d) => ({ id: d.id ?? "none", label: d.name || t("reports.noDepartment"), value: d.employerCost / 100 }))}
              format={(v) => money(Math.round(v * 100), locale)}
            />
          ) : (
            <p className="m-0 text-xs text-fg-muted">{t("reports.none")}</p>
          )}
        </Panel>
      </div>
      <DataTable label={t("reports.people")} columns={columns} rows={r?.people ?? []} getRowId={(p) => p.person} loading={r === undefined} />
    </>
  );
}
