// Pay runs: the list of months, and one month's run: its totals against last month, the checks, each person's pay, what
// changed, the files for the bank and the accountant, and its history. A run is calculated, submitted, approved by
// someone else, and marked paid; once approved it is locked and corrected only in a later run.
import {
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  KpiCard,
  KpiGrid,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  Tabs,
  TextField,
  navigate,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { Banknote, CheckCheck, FileDown, Play, RefreshCw, Send, Trash2, Undo2, Users, Wallet } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Run, RunDetail, SlipSummary, Totals } from "./api.ts";
import { change, day, Download, Flags, money, monthName, Notice, post, RunBadge, today, useLoad, when, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

/** The months a run can be started for: from last month to next month, newest last. */
function startable(next: string): string[] {
  const [y, m] = next.split("-").map(Number) as [number, number];
  return [-1, 0, 1].map((i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 15));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

function StartDialog({ ctx, open, onOpenChange, onNote }: { ctx: Ctx; open: boolean; onOpenChange: (o: boolean) => void; onNote: (n: Note) => void }) {
  const t = useT();
  const next = ctx.summary?.finance?.nextMonth ?? today().slice(0, 7);
  const [month, setMonth] = useState(next);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("runs.start")}
      description={t("runs.startDetail")}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void ctx.call<RunDetail>("/api/v1/runs", post({ month })).then(
          (r) => {
            setBusy(false);
            onOpenChange(false);
            ctx.onChanged();
            navigate(`/runs/${r.month}`);
          },
          (err: Error) => {
            setBusy(false);
            onOpenChange(false);
            onNote({ text: err.message, tone: "danger" });
          },
        );
      }}
      footer={
        <>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" icon={<Play />} disabled={busy}>
            {busy ? t("runs.calculating") : t("runs.startAndCalculate")}
          </Button>
        </>
      }
    >
      <SelectField
        label={t("runs.month")}
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        options={startable(next).map((m) => ({ value: m, label: monthName(m) }))}
      />
    </Dialog>
  );
}

export function RunsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [data] = useLoad<{ runs: Run[] }>(ctx.call, "/api/v1/runs");
  const [starting, setStarting] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const editor = can("editor");
  const columns: Column<Run>[] = [
    {
      id: "month",
      header: t("runs.month"),
      cell: (r) => (
        <a href={`/runs/${r.month}`} className="font-medium">
          {monthName(r.month, locale)}
        </a>
      ),
      sortValue: (r) => r.month,
    },
    { id: "state", header: t("runs.state"), cell: (r) => <RunBadge state={r.state} t={t} /> },
    { id: "people", header: t("runs.people"), cell: (r) => r.people, align: "right", sortValue: (r) => r.people },
    { id: "gross", header: t("totals.gross"), cell: (r) => (r.totals ? money(r.totals.gross, locale) : ""), align: "right", mono: true },
    { id: "paid", header: t("totals.paid"), cell: (r) => (r.totals ? money(r.totals.paid, locale) : ""), align: "right", mono: true },
    {
      id: "cost",
      header: t("totals.employerCost"),
      cell: (r) => (r.totals ? money(r.totals.employerCost, locale) : ""),
      align: "right",
      mono: true,
    },
    {
      id: "change",
      header: t("runs.vsLast"),
      description: t("runs.vsLastDetail"),
      cell: (r) => (r.totals && r.previous?.totals ? change(r.totals.employerCost, r.previous.totals.employerCost, locale) : ""),
      align: "right",
      mono: true,
    },
    {
      id: "checks",
      header: t("runs.checks"),
      cell: (r) => (
        <span className="inline-flex gap-1">
          {r.checks.errors > 0 && <StatusBadge tone="danger">{t("runs.errors", { count: r.checks.errors })}</StatusBadge>}
          {r.checks.warnings > 0 && <StatusBadge tone="warning">{t("runs.warnings", { count: r.checks.warnings })}</StatusBadge>}
        </span>
      ),
    },
  ];
  return (
    <>
      <PageHeader
        title={t("runs.title")}
        description={t("runs.description")}
        actions={
          editor && (
            <Button variant="primary" icon={<Play />} onClick={() => setStarting(true)}>
              {t("runs.start")}
            </Button>
          )
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {data === null ? (
        <Callout tone="danger" title={t("loadFailed")} />
      ) : data && !data.runs.length ? (
        <EmptyState
          icon={<Banknote />}
          title={t("runs.none")}
          action={
            editor && (
              <Button variant="primary" icon={<Play />} onClick={() => setStarting(true)}>
                {t("runs.start")}
              </Button>
            )
          }
        >
          {t("runs.noneDetail")}
        </EmptyState>
      ) : (
        <DataTable
          label={t("runs.title")}
          columns={columns}
          rows={data?.runs ?? []}
          getRowId={(r) => r.id}
          loading={data === undefined}
          onRowClick={(r) => navigate(`/runs/${r.month}`)}
        />
      )}
      {starting && <StartDialog ctx={ctx} open={starting} onOpenChange={setStarting} onNote={setNote} />}
    </>
  );
}

type Tab = "people" | "changes" | "totals" | "files" | "history";
type Filter = "all" | "check" | "moves";

function PeopleTab({ run, t, locale }: { run: RunDetail; t: T; locale: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const rows = run.slips.filter((s) =>
    filter === "check" ? s.flags.some((f) => f.level !== "info") : filter === "moves" ? s.flags.some((f) => f.code === "joiner" || f.code === "leaver") : true,
  );
  const columns: Column<SlipSummary>[] = [
    {
      id: "name",
      header: t("slip.person"),
      cell: (s) => (
        <span className="flex flex-col gap-0.5">
          <a href={`/runs/${run.month}/${encodeURIComponent(s.person)}`} className="font-medium">
            {s.name}
          </a>
          {s.flags.length > 0 && <Flags flags={s.flags} t={t} />}
        </span>
      ),
      sortValue: (s) => s.name,
    },
    { id: "department", header: t("slip.department"), cell: (s) => s.department?.name ?? "", sortValue: (s) => s.department?.name ?? "" },
    { id: "days", header: t("slip.days"), cell: (s) => s.days, align: "right", sortValue: (s) => s.days },
    { id: "gross", header: t("totals.gross"), cell: (s) => money(s.gross, locale), align: "right", mono: true, sortValue: (s) => s.gross },
    { id: "deductions", header: t("slip.deductions"), cell: (s) => money(s.deductions, locale), align: "right", mono: true, sortValue: (s) => s.deductions },
    { id: "net", header: t("totals.net"), cell: (s) => money(s.net, locale), align: "right", mono: true, sortValue: (s) => s.net },
    {
      id: "change",
      header: t("runs.vsLast"),
      cell: (s) => (s.previous ? change(s.net, s.previous.net, locale) : t("slip.new")),
      align: "right",
      mono: true,
      sortValue: (s) => (s.previous?.net ? (s.net - s.previous.net) / s.previous.net : 0),
    },
    { id: "paid", header: t("totals.paid"), cell: (s) => money(s.paid, locale), align: "right", mono: true, sortValue: (s) => s.paid },
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          label={t("runs.show")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("runs.all", { count: run.slips.length }) },
            { value: "check", label: t("runs.toCheck") },
            { value: "moves", label: t("runs.moves") },
          ]}
        />
      </div>
      <DataTable
        label={t("runs.peopleTable")}
        columns={columns}
        rows={rows}
        getRowId={(s) => s.person}
        onRowClick={(s) => navigate(`/runs/${run.month}/${encodeURIComponent(s.person)}`)}
        empty={<EmptyState title={t("runs.nobodyHere")} />}
      />
    </>
  );
}

function ChangesTab({ run, t, locale }: { run: RunDetail; t: T; locale: string }) {
  const by = (code: string) => run.slips.filter((s) => s.flags.some((f) => f.code === code));
  const groups: Array<{ id: string; title: string; people: Array<{ key: string; name: string; detail?: string }> }> = [
    {
      id: "joined",
      title: t("changes.joined"),
      people: by("joiner").map((s) => ({ key: s.person, name: s.name, detail: t("changes.days", { count: s.days }) })),
    },
    {
      id: "left",
      title: t("changes.left"),
      people: [
        ...by("leaver").map((s) => ({ key: s.person, name: s.name, detail: t("changes.days", { count: s.days }) })),
        ...run.gone.map((g) => ({ key: g.person, name: g.name, detail: t("changes.notThisMonth") })),
      ],
    },
    {
      id: "net",
      title: t("changes.net"),
      people: by("net-changed").map((s) => ({
        key: s.person,
        name: s.name,
        detail: s.previous ? `${money(s.previous.net, locale)} → ${money(s.net, locale)}` : undefined,
      })),
    },
    { id: "overtime", title: t("changes.overtime"), people: by("overtime").map((s) => ({ key: s.person, name: s.name })) },
    {
      id: "unpaid",
      title: t("changes.unpaid"),
      people: by("unpaid-leave").map((s) => ({ key: s.person, name: s.name, detail: t("changes.days", { count: s.days }) })),
    },
    { id: "bank", title: t("changes.bank"), people: by("iban-changed").map((s) => ({ key: s.person, name: s.name })) },
    { id: "lines", title: t("changes.lines"), people: by("adjustment").map((s) => ({ key: s.person, name: s.name })) },
    { id: "expenses", title: t("changes.expenses"), people: by("expenses").map((s) => ({ key: s.person, name: s.name })) },
  ];
  return (
    <div className="pay-halves grid gap-2.5">
      {groups.map((g) => (
        <Panel key={g.id} title={g.title} aria-label={g.title} actions={<StatusBadge tone="neutral">{g.people.length}</StatusBadge>}>
          {g.people.length ? (
            <ul className="pay-list flex flex-col gap-1 text-sm">
              {g.people.map((p) => (
                <li key={p.key} className="flex justify-between gap-2">
                  <a href={`/runs/${run.month}/${encodeURIComponent(p.key)}`}>{p.name}</a>
                  {p.detail && <span className="text-xs text-fg-muted">{p.detail}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-xs text-fg-muted">{t("changes.none")}</p>
          )}
        </Panel>
      ))}
    </div>
  );
}

const TOTAL_ROWS: Array<{ key: keyof Totals; sign?: -1; strong?: boolean }> = [
  { key: "gross", strong: true },
  { key: "sgkEmployee", sign: -1 },
  { key: "unemploymentEmployee", sign: -1 },
  { key: "incomeTax", sign: -1 },
  { key: "stampTax", sign: -1 },
  { key: "deductions", sign: -1 },
  { key: "net", strong: true },
  { key: "expenses" },
  { key: "paid", strong: true },
];
const EMPLOYER_ROWS: Array<{ key: keyof Totals; sign?: -1; strong?: boolean }> = [
  { key: "employerSgk" },
  { key: "employerDiscount", sign: -1 },
  { key: "employerUnemployment" },
  { key: "employerCost", strong: true },
  { key: "sgkDue" },
  { key: "taxDue" },
];

function TotalsTable({ label, rows, now, was, t, locale }: { label: string; rows: typeof TOTAL_ROWS; now: Totals; was: Totals | null; t: T; locale: string }) {
  return (
    <table aria-label={label} className="pay-lines text-sm">
      <thead>
        <tr>
          <th scope="col">{label}</th>
          <th scope="col" className="pay-num">
            {t("totals.thisMonth")}
          </th>
          {was && (
            <th scope="col" className="pay-num">
              {t("totals.lastMonth")}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={r.strong ? "font-semibold" : undefined}>
            <td>{t(`totals.${r.key}`)}</td>
            <td className="pay-num font-mono">{money((r.sign ?? 1) * now[r.key], locale)}</td>
            {was && <td className="pay-num font-mono text-fg-muted">{money((r.sign ?? 1) * was[r.key], locale)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FilesTab({ run, t, locale }: { run: RunDetail; t: T; locale: string }) {
  const { can } = useAuth();
  const locked = run.state === "approved" || run.state === "paid";
  const base = `/api/v1/runs/${run.month}`;
  const file = (href: string, name: string, label: string, enabled: boolean) => (
    <li className="flex items-center justify-between gap-2 border-b border-subtle py-1.5 last:border-0">
      <span className="flex flex-col">
        <span className="text-sm">{label}</span>
        <span className="font-mono text-2xs text-fg-muted">{name}</span>
      </span>
      <Download href={href} label={t("files.download", { file: name })} disabled={!enabled}>
        <FileDown aria-hidden className="size-3.5" />
        {t("files.get")}
      </Download>
    </li>
  );
  return (
    <>
      <Callout tone="info" title={t("files.noFiling")} className="mb-2.5">
        {t("files.noFilingDetail")}
      </Callout>
      {!locked && (
        <Callout tone="warning" title={t("files.afterApproval")} className="mb-2.5">
          {t("files.afterApprovalDetail")}
        </Callout>
      )}
      <div className="pay-halves grid gap-2.5">
        <Panel title={t("files.bank")} description={t("files.bankDetail")}>
          <ul aria-label={t("files.bank")} className="pay-list">
            {file(`${base}/bank?format=csv`, `payroll-${run.month}-bank.csv`, t("files.bankCsv"), locked && can("editor"))}
            {file(`${base}/bank?format=pain.001`, `payroll-${run.month}-bank.xml`, t("files.bankXml"), locked && can("editor"))}
          </ul>
          {run.slips.some((s) => s.flags.some((f) => f.code === "no-iban")) && (
            <p className="mb-0 mt-2 text-xs text-warning-text">
              {t("files.noIban", {
                names: run.slips
                  .filter((s) => s.flags.some((f) => f.code === "no-iban"))
                  .map((s) => s.name)
                  .join(", "),
              })}
            </p>
          )}
        </Panel>
        <Panel title={t("files.accountant")} description={t("files.accountantDetail")}>
          <ul aria-label={t("files.accountant")} className="pay-list">
            {file(`${base}/exports/summary`, `payroll-${run.month}-summary.csv`, t("files.summary"), true)}
            {file(`${base}/exports/muhsgk`, `payroll-${run.month}-muhsgk.csv`, t("files.muhsgk"), locked)}
            {file(`${base}/exports/journal`, `payroll-${run.month}-journal.csv`, t("files.journal"), locked)}
          </ul>
        </Panel>
        {run.expenseBatches.length > 0 && (
          <Panel title={t("files.expenses")} description={t("files.expensesDetail")}>
            <ul aria-label={t("files.expenses")} className="pay-list flex flex-col gap-1 text-sm">
              {run.expenseBatches.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2">
                  <span>
                    {b.number} · <span className="font-mono">{money(b.total, locale)}</span>
                  </span>
                  <StatusBadge tone={b.state === "marked" ? "success" : b.state === "marking" ? "warning" : "neutral"}>
                    {t(`files.batch.${b.state}`)}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </>
  );
}

function HistoryTab({ run, t, locale }: { run: RunDetail; t: T; locale: string }) {
  return (
    <Panel title={t("history.title")}>
      <ol aria-label={t("history.title")} className="pay-list flex flex-col gap-1.5 text-sm">
        {run.history.map((h, i) => (
          <li key={i} className="flex flex-wrap justify-between gap-2">
            <span>
              {t(`history.${h.action}` as "history.created", { text: h.text ?? "" })} <span className="text-fg-muted">· {h.by.name}</span>
            </span>
            <span className="text-xs text-fg-muted">{when(h.at, locale)}</span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function RunPage(ctx: Ctx & { month: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const editor = can("editor");
  const [run, reload] = useLoad<RunDetail>(ctx.call, `/api/v1/runs/${ctx.month}`);
  const [tab, setTab] = useState<Tab>("people");
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const [paying, setPaying] = useState(false);
  const [paidOn, setPaidOn] = useState(today());
  if (run === undefined) return <PageHeader title={monthName(ctx.month, locale)} description={t("loading")} />;
  if (run === null)
    return (
      <>
        <PageHeader title={monthName(ctx.month, locale)} breadcrumbs={[{ label: t("runs.title"), href: "/runs" }]} />
        <Callout tone="danger" title={t("runs.notFound")}>
          {t("runs.notFoundDetail")}
        </Callout>
      </>
    );
  const act = (path: string, init: RequestInit, done: string) => {
    setBusy(true);
    void ctx.call<RunDetail>(`/api/v1/runs/${run.month}/${path}`, init).then(
      (r) => {
        setBusy(false);
        setNote({ text: done });
        reload();
        ctx.onChanged();
        if (r.problems.some((p) => p.code === "hr-failed")) setNote({ text: r.problems[0]!.text, tone: "danger" });
      },
      (err: Error) => {
        setBusy(false);
        setNote({ text: err.message, tone: "danger" });
      },
    );
  };
  const tot = run.totals;
  const was = run.previous?.totals ?? null;
  const delta = (now: number, before: number | undefined) =>
    before
      ? {
          label: t("runs.vsMonth", { change: change(now, before, locale), month: monthName(run.previous!.month, locale) }),
          direction: now > before ? ("up" as const) : now < before ? ("down" as const) : ("flat" as const),
          intent: "neutral" as const,
        }
      : undefined;
  const actions = (
    <span className="flex flex-wrap gap-1.5">
      {run.canEdit && (
        <>
          <Button
            icon={<Trash2 />}
            disabled={busy}
            onClick={() =>
              void ctx.call(`/api/v1/runs/${run.month}`, { method: "DELETE" }).then(
                () => (ctx.onChanged(), navigate("/runs")),
                (err: Error) => setNote({ text: err.message, tone: "danger" }),
              )
            }
          >
            {t("runs.remove")}
          </Button>
          <Button icon={<RefreshCw />} disabled={busy} onClick={() => act("calculate", post(), t("runs.calculated", { count: run.people }))}>
            {busy ? t("runs.calculating") : t("runs.calculate")}
          </Button>
          <Button variant="primary" icon={<Send />} disabled={busy || !run.people} onClick={() => act("submit", post(), t("runs.submitted"))}>
            {t("runs.submit")}
          </Button>
        </>
      )}
      {run.state === "submitted" && editor && (
        <>
          <Button icon={<Undo2 />} disabled={busy} onClick={() => setReturning(true)}>
            {t("runs.sendBack")}
          </Button>
          <Button variant="primary" icon={<CheckCheck />} disabled={busy || !run.canApprove} onClick={() => act("approve", post(), t("runs.approvedNote"))}>
            {t("runs.approve")}
          </Button>
        </>
      )}
      {run.state === "approved" && editor && (
        <Button variant="primary" icon={<Banknote />} disabled={busy} onClick={() => setPaying(true)}>
          {t("runs.markPaid")}
        </Button>
      )}
    </span>
  );
  const fourEyes = run.state === "submitted" && !run.canApprove && run.submittedBy === ctx.me.member.name;
  return (
    <>
      <PageHeader
        title={monthName(run.month, locale)}
        breadcrumbs={[{ label: t("runs.title"), href: "/runs" }]}
        meta={
          <span className="inline-flex gap-1">
            <RunBadge state={run.state} t={t} />
            {!run.rules.checked && <StatusBadge tone="danger">{t("runs.rulesUnchecked", { year: run.rules.year })}</StatusBadge>}
          </span>
        }
        description={[
          t("runs.payDay", { day: day(run.payDate, locale) }),
          run.calculatedAt && t("runs.calculatedBy", { by: run.calculatedBy ?? "", when: when(run.calculatedAt, locale) }),
          run.approvedAt && t("runs.approvedBy", { by: run.approvedBy ?? "", when: when(run.approvedAt, locale) }),
          run.paidOn && t("runs.paidOn", { day: day(run.paidOn, locale) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={editor ? actions : undefined}
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {fourEyes && (
        <Callout tone="info" title={t("runs.fourEyes")} className="mb-2.5">
          {t("runs.fourEyesDetail")}
        </Callout>
      )}
      {run.problems.map((p) => (
        <Callout
          key={p.code + p.text}
          tone={p.level === "error" ? "danger" : p.level === "warning" ? "warning" : "info"}
          title={t(`problem.${p.code}`)}
          className="mb-2.5"
        >
          {p.text}
        </Callout>
      ))}
      {tot && (
        <KpiGrid className="mb-2.5">
          <KpiCard
            label={t("runs.people")}
            value={run.people}
            icon={Users}
            delta={run.previous ? { label: t("runs.peopleLast", { count: run.previous.people }), intent: "neutral" } : undefined}
          />
          <KpiCard label={t("totals.gross")} value={money(tot.gross, locale)} delta={delta(tot.gross, was?.gross)} />
          <KpiCard label={t("totals.paid")} value={money(tot.paid, locale)} icon={Wallet} delta={delta(tot.paid, was?.paid)} />
          <KpiCard label={t("totals.employerCost")} value={money(tot.employerCost, locale)} delta={delta(tot.employerCost, was?.employerCost)} />
          <KpiCard label={t("totals.sgkDue")} value={money(tot.sgkDue, locale)} />
          <KpiCard label={t("totals.taxDue")} value={money(tot.taxDue, locale)} />
        </KpiGrid>
      )}
      <Tabs
        label={t("runs.sections")}
        value={tab}
        onChange={setTab}
        items={[
          { value: "people", label: t("tabs.people") },
          { value: "changes", label: t("tabs.changes") },
          { value: "totals", label: t("tabs.totals") },
          { value: "files", label: t("tabs.files") },
          { value: "history", label: t("tabs.history") },
        ]}
        className="mb-2.5"
      />
      {tab === "people" ? (
        <PeopleTab run={run} t={t} locale={locale} />
      ) : tab === "changes" ? (
        <ChangesTab run={run} t={t} locale={locale} />
      ) : tab === "totals" ? (
        tot ? (
          <div className="pay-halves grid gap-2.5">
            <Panel title={t("totals.people")}>
              <TotalsTable label={t("totals.people")} rows={TOTAL_ROWS} now={tot} was={was} t={t} locale={locale} />
            </Panel>
            <Panel title={t("totals.employer")}>
              <TotalsTable label={t("totals.employer")} rows={EMPLOYER_ROWS} now={tot} was={was} t={t} locale={locale} />
              <p className="mb-0 mt-2 text-xs text-fg-muted">{t("totals.exemptions", { amount: money(tot.taxExemptions, locale) })}</p>
            </Panel>
          </div>
        ) : (
          <p className="text-sm text-fg-muted">{t("runs.notCalculated")}</p>
        )
      ) : tab === "files" ? (
        <FilesTab run={run} t={t} locale={locale} />
      ) : (
        <HistoryTab run={run} t={t} locale={locale} />
      )}
      <Dialog
        open={returning}
        onOpenChange={setReturning}
        title={t("runs.sendBackTitle", { month: monthName(run.month, locale) })}
        description={t("runs.sendBackDetail", { by: run.submittedBy ?? "" })}
        onSubmit={(e) => {
          e.preventDefault();
          setReturning(false);
          act("return", post({ reason }), t("runs.sentBack"));
        }}
        footer={
          <>
            <Button type="button" onClick={() => setReturning(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={!reason.trim()}>
              {t("runs.sendBack")}
            </Button>
          </>
        }
      >
        <TextField label={t("runs.reason")} value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Dialog>
      <Dialog
        open={paying}
        onOpenChange={setPaying}
        title={t("runs.paidTitle", { month: monthName(run.month, locale) })}
        description={t("runs.paidDetail")}
        onSubmit={(e) => {
          e.preventDefault();
          setPaying(false);
          act("paid", post({ paidOn }), t("runs.paidNote"));
        }}
        footer={
          <>
            <Button type="button" onClick={() => setPaying(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary">
              {t("runs.markPaid")}
            </Button>
          </>
        }
      >
        <TextField label={t("runs.paidOnLabel")} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required />
      </Dialog>
    </>
  );
}
