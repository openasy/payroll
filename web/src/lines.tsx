// One-off lines: a bonus, an advance taken back, severance, or a correction of a locked month. Each goes into the run
// of its month when that run is next calculated, and stays there once the run is approved.
import {
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  IconButton,
  PageHeader,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { ListPlus, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Adjustment, Item, Person } from "./api.ts";
import { money, monthName, Notice, parseMoney, post, useLoad, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";

function AddDialog({ ctx, open, onOpenChange, onDone }: { ctx: Ctx; open: boolean; onOpenChange: (o: boolean) => void; onDone: (n: Note) => void }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [people] = useLoad<{ people: Person[] }>(ctx.call, "/api/v1/people");
  const [items] = useLoad<{ items: Item[] }>(ctx.call, "/api/v1/items");
  const [person, setPerson] = useState("");
  const [item, setItem] = useState("bonus");
  const [amount, setAmount] = useState("");
  const [month, setMonth] = useState(ctx.summary?.finance?.nextMonth ?? "");
  const [note, setNote] = useState("");
  const choices = (items?.items ?? []).filter((i) => i.id !== "correction");
  const parsed = parseMoney(amount);
  const who = person || people?.people[0]?.person || "";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("lines.add")}
      description={t("lines.addDetail")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed || parsed < 0) return;
        onOpenChange(false);
        void ctx.call<Adjustment>("/api/v1/adjustments", post({ person: who, item, amount: parsed, month: month || undefined, note: note || null })).then(
          (a) => onDone({ text: t("lines.added", { item: a.item.name, name: a.name, month: monthName(a.month, locale) }) }),
          (err: Error) => onDone({ text: err.message, tone: "danger" }),
        );
      }}
      footer={
        <>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!parsed || parsed < 0 || !who}>
            {t("lines.addButton")}
          </Button>
        </>
      }
    >
      <SelectField
        label={t("lines.person")}
        value={who}
        onChange={(e) => setPerson(e.target.value)}
        options={(people?.people ?? []).map((p) => ({ value: p.person, label: p.employeeId ? `${p.name} (${p.employeeId})` : p.name }))}
      />
      <SelectField
        label={t("lines.item")}
        value={item}
        onChange={(e) => setItem(e.target.value)}
        options={choices.map((i) => ({ value: i.id, label: `${i.name} · ${t(`lines.kind.${i.kind}`)}` }))}
      />
      <TextField
        label={t("lines.amount")}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        inputMode="decimal"
        hint={t("lines.amountHint")}
        required
      />
      <TextField label={t("lines.month")} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      <TextField label={t("lines.note")} value={note} onChange={(e) => setNote(e.target.value)} />
    </Dialog>
  );
}

export function LinesPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [state, setState] = useState<"open" | "applied" | "all">("open");
  const [data, reload] = useLoad<{ adjustments: Adjustment[] }>(ctx.call, `/api/v1/adjustments?state=${state}`);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const editor = can("editor");
  const done = (n: Note) => {
    setNote(n);
    reload();
    ctx.onChanged();
  };
  const columns: Column<Adjustment>[] = [
    { id: "person", header: t("lines.person"), cell: (a) => a.name, sortValue: (a) => a.name },
    {
      id: "item",
      header: t("lines.item"),
      cell: (a) => (
        <span className="flex flex-col">
          <span>{a.item.name}</span>
          {a.corrects && <span className="text-2xs text-fg-muted">{t("lines.corrects", { month: monthName(a.corrects, locale) })}</span>}
          {a.note && <span className="text-2xs text-fg-muted">{a.note}</span>}
        </span>
      ),
    },
    {
      id: "amount",
      header: t("lines.amount"),
      cell: (a) => money(a.item.kind === "deduction" ? -a.amount : a.amount, locale),
      align: "right",
      mono: true,
      sortValue: (a) => a.amount,
    },
    { id: "month", header: t("lines.run"), cell: (a) => monthName(a.month, locale), sortValue: (a) => a.month },
    {
      id: "state",
      header: t("lines.state"),
      cell: (a) => <StatusBadge tone={a.state === "open" ? "warning" : "success"}>{t(`lines.states.${a.state}`)}</StatusBadge>,
    },
    { id: "by", header: t("lines.by"), cell: (a) => a.createdBy },
    {
      id: "remove",
      header: "",
      cell: (a) =>
        editor &&
        a.state === "open" && (
          <IconButton
            label={t("lines.remove", { item: a.item.name, name: a.name })}
            size="xs"
            onClick={() =>
              void ctx.call(`/api/v1/adjustments/${a.id}`, { method: "DELETE" }).then(
                () => done({ text: t("lines.removed") }),
                (err: Error) => setNote({ text: err.message, tone: "danger" }),
              )
            }
          >
            <Trash2 className="size-3.5" />
          </IconButton>
        ),
    },
  ];
  return (
    <>
      <PageHeader
        title={t("lines.title")}
        description={t("lines.description")}
        actions={
          editor && (
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              {t("lines.add")}
            </Button>
          )
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="mb-2">
        <SegmentedControl
          label={t("lines.show")}
          value={state}
          onChange={setState}
          options={[
            { value: "open", label: t("lines.states.open") },
            { value: "applied", label: t("lines.states.applied") },
            { value: "all", label: t("lines.states.all") },
          ]}
        />
      </div>
      {data === null ? (
        <Callout tone="danger" title={t("loadFailed")} />
      ) : (
        <DataTable
          label={t("lines.title")}
          columns={columns}
          rows={data?.adjustments ?? []}
          getRowId={(a) => a.id}
          loading={data === undefined}
          empty={
            <EmptyState icon={<ListPlus />} title={t("lines.none")}>
              {t("lines.noneDetail")}
            </EmptyState>
          }
        />
      )}
      {adding && <AddDialog ctx={ctx} open={adding} onOpenChange={setAdding} onDone={done} />}
    </>
  );
}
