// A payslip, line by line with last month's, and the person's own list of payslips. Finance opens any payslip of a
// run; everyone opens their own once the run is approved, and downloads it as a PDF. On a locked run finance adds a
// correction that goes into the next run.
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
  SelectField,
  TextField,
  navigate,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { FileDown, FileText, PencilLine } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Line, MyPayslip, Payslip } from "./api.ts";
import { day, Download, Flags, hours, money, monthName, Notice, parseMoney, post, rate, RunBadge, useLoad, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

/** The leave types HR's file starts with, and the overtime kinds Payroll's does; others are shown by their id. */
const LEAVE = ["annual", "marriage", "bereavement", "paternity", "maternity", "sick", "unpaid"] as const;
const KINDS = ["overtime", "extra", "holiday"] as const;
const isLeave = (x: string): x is (typeof LEAVE)[number] => (LEAVE as readonly string[]).includes(x);
const isKind = (x: string): x is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(x);

function LinesTable({
  label,
  lines,
  total,
  t,
  locale,
  withPrevious,
}: {
  label: string;
  lines: Line[];
  total?: { label: string; amount: number; previous: number | null };
  t: T;
  locale: string;
  withPrevious: boolean;
}) {
  return (
    <table aria-label={label} className="pay-lines text-sm">
      <thead>
        <tr>
          <th scope="col">{label}</th>
          <th scope="col" className="pay-num pay-wide">
            {t("slip.quantity")}
          </th>
          <th scope="col" className="pay-num pay-wide">
            {t("slip.base")}
          </th>
          <th scope="col" className="pay-num pay-wide">
            {t("slip.rate")}
          </th>
          <th scope="col" className="pay-num">
            {t("slip.amount")}
          </th>
          {withPrevious && (
            <th scope="col" className="pay-num pay-wide">
              {t("slip.lastMonth")}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => {
          const quantity =
            l.quantity === undefined ? "" : l.unit === "hours" ? t("slip.hours", { n: hours(l.quantity, locale) }) : t("slip.daysN", { count: l.quantity });
          const base = l.base !== undefined && l.code !== "base" ? money(l.base, locale) : "";
          const percent = l.rate !== undefined ? rate(l.rate, locale) : "";
          return (
            <tr key={`${l.code}-${i}`}>
              <td>
                {l.label}
                {(quantity || base || percent) && (
                  <span className="pay-narrow text-2xs text-fg-muted">{[quantity, base, percent].filter(Boolean).join(" · ")}</span>
                )}
                {(l.note || l.agreedNet !== undefined) && (
                  <span className="block text-2xs text-fg-muted">
                    {l.agreedNet !== undefined ? t("slip.agreedNet", { amount: money(l.agreedNet, locale) }) : l.note}
                  </span>
                )}
              </td>
              <td className="pay-num pay-wide">{quantity}</td>
              <td className="pay-num pay-wide font-mono">{base}</td>
              <td className="pay-num pay-wide">{percent}</td>
              <td className="pay-num font-mono">{money(l.amount, locale)}</td>
              {withPrevious && <td className="pay-num pay-wide font-mono text-fg-muted">{l.previous === null ? "" : money(l.previous, locale)}</td>}
            </tr>
          );
        })}
      </tbody>
      {total && (
        <tfoot>
          <tr>
            <td>{total.label}</td>
            <td colSpan={3} className="pay-wide" />
            <td className="pay-num font-mono">{money(total.amount, locale)}</td>
            {withPrevious && <td className="pay-num pay-wide font-mono text-fg-muted">{total.previous === null ? "" : money(total.previous, locale)}</td>}
          </tr>
        </tfoot>
      )}
    </table>
  );
}

export function PayslipView({ slip, pdf, actions, t, locale }: { slip: Payslip; pdf: string; actions?: React.ReactNode; t: T; locale: string }) {
  const prev = slip.previous;
  const earnings = slip.lines.filter((l) => l.kind === "earning");
  const taken = slip.lines.filter((l) => l.kind === "deduction" || l.kind === "tax");
  const paidBack = slip.lines.filter((l) => l.kind === "payment");
  const employer = slip.lines.filter((l) => l.kind === "employer");
  const withPrevious = !!prev;
  const i = slip.inputs;
  return (
    <>
      <KpiGrid className="mb-2.5">
        <KpiCard label={t("totals.gross")} value={money(slip.gross, locale)} />
        <KpiCard label={t("totals.net")} value={money(slip.net, locale)} />
        <KpiCard
          label={t("slip.paidToYou")}
          value={money(slip.paid, locale)}
          footer={slip.iban ? <span className="font-mono text-2xs">{slip.iban}</span> : undefined}
        />
        <KpiCard label={t("totals.employerCost")} value={money(slip.employerCost, locale)} />
      </KpiGrid>
      <div className="pay-side grid gap-2.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("slip.earnings")} flush>
            <LinesTable
              label={t("slip.earnings")}
              lines={earnings}
              total={{ label: t("totals.gross"), amount: slip.gross, previous: prev?.gross ?? null }}
              t={t}
              locale={locale}
              withPrevious={withPrevious}
            />
          </Panel>
          <Panel title={t("slip.taken")} flush>
            <LinesTable
              label={t("slip.taken")}
              lines={taken}
              total={{ label: t("totals.net"), amount: slip.net, previous: prev?.net ?? null }}
              t={t}
              locale={locale}
              withPrevious={withPrevious}
            />
          </Panel>
          {paidBack.length > 0 && (
            <Panel title={t("slip.paidBack")} flush>
              <LinesTable
                label={t("slip.paidBack")}
                lines={paidBack}
                total={{ label: t("slip.paidToYou"), amount: slip.paid, previous: prev?.paid ?? null }}
                t={t}
                locale={locale}
                withPrevious={withPrevious}
              />
            </Panel>
          )}
          <Panel title={t("slip.employer")} description={t("slip.employerDetail")} flush>
            <LinesTable
              label={t("slip.employer")}
              lines={employer}
              total={{ label: t("totals.employerCost"), amount: slip.employerCost, previous: null }}
              t={t}
              locale={locale}
              withPrevious={withPrevious}
            />
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("slip.file")} actions={<RunBadge state={slip.run.state} t={t} />}>
            <Download href={pdf} label={t("slip.downloadPdf", { month: monthName(slip.run.month, locale) })}>
              <FileDown aria-hidden className="size-3.5" />
              {t("slip.pdf")}
            </Download>
            {actions}
          </Panel>
          <Panel title={t("slip.bases")}>
            <dl className="pay-settings-list grid gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-fg-muted">{t("slip.days")}</dt>
              <dd className="m-0">{slip.days}</dd>
              <dt className="text-fg-muted">{t("slip.sgkBase")}</dt>
              <dd className="m-0 font-mono">{money(slip.sgkBase, locale)}</dd>
              <dt className="text-fg-muted">{t("slip.taxBase")}</dt>
              <dd className="m-0 font-mono">{money(slip.taxBase, locale)}</dd>
              <dt className="text-fg-muted">{t("slip.cumulative")}</dt>
              <dd className="m-0 font-mono">{money(slip.cumulativeTaxBase, locale)}</dd>
              <dt className="text-fg-muted">{t("slip.bracket")}</dt>
              <dd className="m-0">{rate(slip.bracket, locale)}</dd>
            </dl>
          </Panel>
          <Panel title={t("slip.from")} description={t("slip.fromDetail")}>
            <dl className="pay-settings-list grid gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-fg-muted">{t("slip.pay")}</dt>
              <dd className="m-0">
                {i.pay
                  ? t(`slip.period.${i.pay.period}`, { amount: money(i.pay.amount, locale) }) + (i.pay.basis === "net" ? `, ${t("slip.net")}` : "")
                  : t("slip.noPay")}
              </dd>
              <dt className="text-fg-muted">{t("slip.dates")}</dt>
              <dd className="m-0">
                {slip.end ? t("slip.fromTo", { from: day(slip.start, locale), to: day(slip.end, locale) }) : t("slip.since", { from: day(slip.start, locale) })}
              </dd>
              {i.leave.length > 0 && (
                <>
                  <dt className="text-fg-muted">{t("slip.leave")}</dt>
                  <dd className="m-0">
                    {i.leave
                      .map((l) => {
                        const n = t("slip.daysN", { count: l.days });
                        const name = isLeave(l.type) ? t(`slip.leaveType.${l.type}`) : l.type;
                        return `${name}: ${n}${l.paid || l.type === "unpaid" ? "" : ` (${t("slip.unpaid")})`}`;
                      })
                      .join(", ")}
                  </dd>
                </>
              )}
              {i.hours !== null && (
                <>
                  <dt className="text-fg-muted">{t("slip.hoursWorked")}</dt>
                  <dd className="m-0">
                    {hours(i.hours, locale)}
                    {i.pendingHours > 0 && <span className="text-warning-text"> · {t("slip.pendingHours", { n: hours(i.pendingHours, locale) })}</span>}
                  </dd>
                </>
              )}
              {i.overtime.length > 0 && (
                <>
                  <dt className="text-fg-muted">{t("slip.overtime")}</dt>
                  <dd className="m-0">
                    {i.overtime
                      .map((o) => `${isKind(o.kind) ? t(`slip.overtimeKind.${o.kind}`) : o.kind}: ${t("slip.hours", { n: hours(o.hours, locale) })}`)
                      .join(", ")}
                  </dd>
                </>
              )}
              {i.expenses.length > 0 && (
                <>
                  <dt className="text-fg-muted">{t("slip.expenses")}</dt>
                  <dd className="m-0">{i.expenses.map((e) => `${e.number}: ${e.claims.join(", ")}`).join("; ")}</dd>
                </>
              )}
              <dt className="text-fg-muted">{t("slip.ytdBefore")}</dt>
              <dd className="m-0 font-mono">{money(i.ytdBefore, locale)}</dd>
            </dl>
          </Panel>
        </div>
      </div>
    </>
  );
}

function CorrectDialog({
  ctx,
  slip,
  open,
  onOpenChange,
  onNote,
}: {
  ctx: Ctx;
  slip: Payslip;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onNote: (n: Note) => void;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<"more" | "less">("more");
  const [note, setNote] = useState("");
  const parsed = parseMoney(amount);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("correct.title", { name: slip.name, month: monthName(slip.run.month, locale) })}
      description={t("correct.detail")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed) return;
        onOpenChange(false);
        void ctx
          .call<{ month: string }>(
            "/api/v1/adjustments",
            post({
              person: slip.person,
              item: "correction",
              amount: direction === "more" ? Math.abs(parsed) : -Math.abs(parsed),
              corrects: slip.run.month,
              note: note || null,
            }),
          )
          .then(
            (a) => {
              onNote({ text: t("correct.added", { month: monthName(a.month, locale) }) });
              ctx.onChanged();
            },
            (err: Error) => onNote({ text: err.message, tone: "danger" }),
          );
      }}
      footer={
        <>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!parsed}>
            {t("correct.add")}
          </Button>
        </>
      }
    >
      <SelectField
        label={t("correct.direction")}
        value={direction}
        onChange={(e) => setDirection(e.target.value as "more" | "less")}
        options={[
          { value: "more", label: t("correct.more") },
          { value: "less", label: t("correct.less") },
        ]}
      />
      <TextField label={t("correct.amount")} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
      <TextField label={t("correct.why")} value={note} onChange={(e) => setNote(e.target.value)} />
    </Dialog>
  );
}

/** One payslip: of a run for finance (person set), or the signed-in person's own for a month (person null). */
export function PayslipPage(ctx: Ctx & { month: string; person: string | null }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const lang = locale.slice(0, 2);
  const path = ctx.person ? `/api/v1/runs/${ctx.month}/payslips/${encodeURIComponent(ctx.person)}` : `/api/v1/me/payslips/${ctx.month}`;
  const [slip] = useLoad<Payslip>(ctx.call, `${path}?lang=${lang}`);
  const [correcting, setCorrecting] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const crumbs = ctx.person
    ? [
        { label: t("runs.title"), href: "/runs" },
        { label: monthName(ctx.month, locale), href: `/runs/${ctx.month}` },
      ]
    : [{ label: t("mine.title"), href: "/mine" }];
  if (slip === undefined) return <PageHeader title={t("slip.title")} breadcrumbs={crumbs} description={t("loading")} />;
  if (slip === null)
    return (
      <>
        <PageHeader title={t("slip.title")} breadcrumbs={crumbs} />
        <Callout tone="danger" title={t("slip.notFound")}>
          {t("slip.notFoundDetail")}
        </Callout>
      </>
    );
  return (
    <>
      <PageHeader
        title={ctx.person ? slip.name : monthName(slip.run.month, locale)}
        breadcrumbs={crumbs}
        description={[
          ctx.person ? monthName(slip.run.month, locale) : slip.name,
          slip.department?.name,
          slip.employeeId && t("slip.number", { number: slip.employeeId }),
          t("runs.payDay", { day: day(slip.run.payDate, locale) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        meta={slip.flags.length > 0 && <Flags flags={slip.flags} t={t} />}
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <PayslipView
        slip={slip}
        pdf={`${path}/pdf?lang=${lang}`}
        t={t}
        locale={locale}
        actions={
          slip.canCorrect && (
            <Button size="sm" icon={<PencilLine />} className="mt-2" onClick={() => setCorrecting(true)}>
              {t("correct.button")}
            </Button>
          )
        }
      />
      {correcting && <CorrectDialog ctx={ctx} slip={slip} open={correcting} onOpenChange={setCorrecting} onNote={setNote} />}
    </>
  );
}

/** The signed-in person's payslips, newest first. */
export function MinePage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [data] = useLoad<{ payslips: MyPayslip[] }>(ctx.call, "/api/v1/me/payslips");
  const lang = locale.slice(0, 2);
  const columns: Column<MyPayslip>[] = [
    {
      id: "month",
      header: t("runs.month"),
      cell: (p) => (
        <>
          <a href={`/mine/${p.month}`} className="font-medium">
            {monthName(p.month, locale)}
          </a>
          <span className="block text-2xs text-fg-muted">{t("runs.payDay", { day: day(p.payDate, locale) })}</span>
        </>
      ),
      sortValue: (p) => p.month,
    },
    { id: "paid", header: t("slip.paidToYou"), cell: (p) => money(p.paid, locale), align: "right", mono: true },
    { id: "net", header: t("totals.net"), cell: (p) => money(p.net, locale), align: "right", mono: true },
    { id: "gross", header: t("totals.gross"), cell: (p) => money(p.gross, locale), align: "right", mono: true },
    {
      id: "pdf",
      header: t("slip.pdf"),
      cell: (p) => (
        <Download href={`/api/v1/me/payslips/${p.month}/pdf?lang=${lang}`} label={t("slip.downloadPdf", { month: monthName(p.month, locale) })}>
          <FileDown aria-hidden className="size-3.5" />
          PDF
        </Download>
      ),
    },
  ];
  return (
    <>
      <PageHeader title={t("mine.title")} description={t("mine.description")} />
      {data === null ? (
        <Callout tone="danger" title={t("loadFailed")} />
      ) : data && !data.payslips.length ? (
        <EmptyState icon={<FileText />} title={t("mine.none")}>
          {t("mine.noneDetail")}
        </EmptyState>
      ) : (
        <DataTable
          label={t("mine.title")}
          columns={columns}
          rows={data?.payslips ?? []}
          getRowId={(p) => p.month}
          loading={data === undefined}
          defaultSort={{ id: "month", direction: "desc" }}
          onRowClick={(p) => navigate(`/mine/${p.month}`)}
        />
      )}
    </>
  );
}
