import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupBeforeUpgrade } from "@openasy/auth";

// Forward-only migrations (ADR 0010): append new entries, never edit or remove old ones.
// Money is kept as whole numbers of kuruş. Columns named *_sealed, and a payslip's `sealed`, hold values encrypted with
// the install's key (seal.ts): every amount of one person's pay, their IBAN and T.C. kimlik number, and notes. What
// lists and checks need is in clear: names, work emails, departments, the codes of a payslip's checks and the run's
// totals, which are sums over everyone.
const MIGRATIONS = [
  `-- A month's pay run. state: draft (calculated, changed by calculating again), submitted (waiting for approval,
   -- frozen), approved (locked: changed only by a correction in a later run), paid. totals is a JSON of sums over
   -- everyone; problems the run's checks; sources what each linked product answered.
   CREATE TABLE runs (
     id TEXT PRIMARY KEY,
     month TEXT NOT NULL UNIQUE,
     state TEXT NOT NULL CHECK (state IN ('draft', 'submitted', 'approved', 'paid')),
     pay_date TEXT NOT NULL,
     people INTEGER NOT NULL DEFAULT 0,
     totals TEXT NOT NULL DEFAULT '{}',
     problems TEXT NOT NULL DEFAULT '[]',
     sources TEXT NOT NULL DEFAULT '{}',
     rules_year INTEGER NOT NULL,
     rules_checked INTEGER NOT NULL DEFAULT 0,
     calculated_at TEXT,
     calculated_by TEXT,
     submitted_at TEXT,
     submitted_by_id TEXT,
     submitted_by TEXT,
     approved_at TEXT,
     approved_by_id TEXT,
     approved_by TEXT,
     paid_at TEXT,
     paid_on TEXT,
     paid_by TEXT,
     created_at TEXT NOT NULL,
     created_by TEXT NOT NULL
   );
   -- One person's payslip in a run. person is HR's id for the person, or the email for people in the file. flags is
   -- a JSON list of the checks' codes. iban_index is a keyed hash of the account paid to. sealed holds the payslip,
   -- its lines and the inputs it was calculated from.
   CREATE TABLE slips (
     id TEXT PRIMARY KEY,
     run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
     person TEXT NOT NULL,
     email TEXT,
     name TEXT NOT NULL,
     employee_id TEXT,
     department TEXT,
     flags TEXT NOT NULL DEFAULT '[]',
     iban_index TEXT,
     sealed TEXT NOT NULL,
     UNIQUE (run_id, person)
   );
   CREATE INDEX slips_email ON slips (email);
   CREATE INDEX slips_person ON slips (person);
   -- A one-off line for the run of a month: a bonus, an advance taken back, or a correction of a locked month.
   CREATE TABLE adjustments (
     id TEXT PRIMARY KEY,
     person TEXT NOT NULL,
     email TEXT,
     name TEXT NOT NULL,
     item TEXT NOT NULL,
     month TEXT NOT NULL,
     corrects TEXT,
     amount_sealed TEXT NOT NULL,
     note_sealed TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX adjustments_month ON adjustments (month);
   -- Expenses' payroll batches a run pays back, and whether Expenses was told they are paid.
   CREATE TABLE expense_batches (
     run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
     batch_id TEXT NOT NULL,
     number TEXT NOT NULL,
     total INTEGER NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('included', 'marking', 'marked')),
     error TEXT,
     tries INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (run_id, batch_id)
   );
   -- What happened to a run, for its history.
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     by_id TEXT,
     by_name TEXT NOT NULL,
     action TEXT NOT NULL,
     text TEXT
   );
   CREATE INDEX events_run ON events (run_id, id);
   -- Every look at someone else's pay and every file taken out: who, when, as whom, what (KVKK md. 12).
   CREATE TABLE access_log (
     id INTEGER PRIMARY KEY,
     at TEXT NOT NULL,
     by_id TEXT,
     by_name TEXT NOT NULL,
     role TEXT NOT NULL,
     action TEXT NOT NULL,
     run_id TEXT,
     person TEXT,
     detail TEXT
   );
   CREATE INDEX access_log_at ON access_log (at);`,
];

/** Opens the product's single SQLite file in WAL mode (ADR 0011) and migrates it forward. */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number };
  if (row.v > 0 && row.v < MIGRATIONS.length) backupBeforeUpgrade(db);
  for (let v = row.v; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(v + 1, new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return db;
}
