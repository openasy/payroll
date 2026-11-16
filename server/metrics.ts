// Prometheus text exposition, written by hand: a few lines, no client library needed. Nothing here carries pay.
const requests = new Map<string, number>();

export function countRequest(method: string, route: string, status: number) {
  const key = `method="${method}",route="${route}",status="${status}"`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
}

export interface Gauges {
  /** Runs by state. */
  runs: Record<string, number>;
  /** People on the latest run. */
  people: number;
  /** Expenses batches paid with a run that Expenses has not been told of yet. */
  expensesWaiting: number;
  /** 1 when the last call to the link worked (or none was made), 0 when it failed. */
  links: Record<string, number>;
  /** 1 when this year's rules in the file are not checked. */
  rulesUnchecked: number;
  counters: { calculations: Map<string, number>; decisions: Map<string, number>; exports: Map<string, number>; views: Map<string, number> };
  /** 1 when the settings file on disk could not be applied and an older version is in use. */
  fileError: boolean;
}

export function renderMetrics(version: string, g: Gauges): string {
  const counter = (name: string, help: string, label: string, m: Map<string, number>) => [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} counter`,
    ...[...m].map(([k, n]) => `${name}{${label}="${k}"} ${n}`),
  ];
  const lines = [
    "# HELP openasy_build_info Build information.",
    "# TYPE openasy_build_info gauge",
    `openasy_build_info{product="payroll",version="${version}"} 1`,
    "# HELP openasy_http_requests_total HTTP requests handled.",
    "# TYPE openasy_http_requests_total counter",
    ...[...requests].map(([labels, n]) => `openasy_http_requests_total{${labels}} ${n}`),
    "# HELP openasy_payroll_runs Pay runs, by state.",
    "# TYPE openasy_payroll_runs gauge",
    ...["draft", "submitted", "approved", "paid"].map((s) => `openasy_payroll_runs{state="${s}"} ${g.runs[s] ?? 0}`),
    "# HELP openasy_payroll_people People on the latest run.",
    "# TYPE openasy_payroll_people gauge",
    `openasy_payroll_people ${g.people}`,
    "# HELP openasy_payroll_expenses_waiting Expenses batches paid with a run that Expenses has not been told of yet.",
    "# TYPE openasy_payroll_expenses_waiting gauge",
    `openasy_payroll_expenses_waiting ${g.expensesWaiting}`,
    "# HELP openasy_payroll_rules_unchecked 1 when this year's rules in the file are not checked yet.",
    "# TYPE openasy_payroll_rules_unchecked gauge",
    `openasy_payroll_rules_unchecked ${g.rulesUnchecked}`,
    "# HELP openasy_payroll_link_up 1 when the last call to HR, Time or Expenses worked.",
    "# TYPE openasy_payroll_link_up gauge",
    ...Object.entries(g.links).map(([k, v]) => `openasy_payroll_link_up{link="${k}"} ${v}`),
    ...counter("openasy_payroll_calculations_total", "Runs calculated, by result.", "result", g.counters.calculations),
    ...counter("openasy_payroll_decisions_total", "Runs approved or sent back.", "result", g.counters.decisions),
    ...counter("openasy_payroll_exports_total", "Files taken out of runs, by kind.", "kind", g.counters.exports),
    ...counter("openasy_payroll_views_total", "Runs and payslips read, by whose.", "of", g.counters.views),
    "# HELP openasy_payroll_config_error 1 when the settings file could not be applied and its last good version is in use.",
    "# TYPE openasy_payroll_config_error gauge",
    `openasy_payroll_config_error ${g.fileError ? 1 : 0}`,
    "# HELP process_uptime_seconds Seconds since the process started.",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${process.uptime().toFixed(0)}`,
  ];
  return lines.join("\n") + "\n";
}
