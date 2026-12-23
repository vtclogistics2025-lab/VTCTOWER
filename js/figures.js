// The arithmetic behind the pages. SAMBC % and CFR % are both units supplied / PO units on closed PO lines.
import { TARGET, WATCH } from "./config.js?v=dev";

export const percent = (t) => (t && t.po ? (t.supplied / t.po) * 100 : null);
export const status = (p) =>
  p == null ? null : p >= TARGET ? "good" : p >= WATCH ? "watch" : "bad";
export const STATUS_TEXT = { good: "ON TARGET", watch: "WATCH", bad: `BELOW ${WATCH}%` };

export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
export const threeMonths = (month) => [-2, -1, 0].map((n) => shiftMonth(month, n));

export function matching(facts, filters) {
  return facts.filter((f) => Object.entries(filters).every(([k, v]) => !v || f[k] === v));
}
export function total(facts) {
  return facts.reduce((t, f) => ({ po: t.po + f.po, supplied: t.supplied + f.supplied }), { po: 0, supplied: 0 });
}

// One row per distinct value of `by`, with totals for each month shown.
export function table(facts, by, months) {
  const rows = new Map();
  for (const f of facts) {
    if (!months.includes(f.month)) continue;
    const id = by.map((k) => f[k]).join("|");
    if (!rows.has(id)) rows.set(id, { ...Object.fromEntries(by.map((k) => [k, f[k]])), months: {} });
    const m = (rows.get(id).months[f.month] ??= { po: 0, supplied: 0 });
    m.po += f.po;
    m.supplied += f.supplied;
  }
  const last = months.at(-1);
  return [...rows.values()].map((r) => ({
    ...r,
    pct: months.map((m) => percent(r.months[m])),
    short: r.months[last] ? r.months[last].po - r.months[last].supplied : 0,
  }));
}

// Points of SAMBC lost to each reason: units short for the reason / all PO units. The rows add up to 100 - SAMBC %.
export function lossByReason(facts, months) {
  const totals = Object.fromEntries(months.map((m) => [m, total(facts.filter((f) => f.month === m))]));
  const rows = table(facts, ["reason"], months)
    .map((r) => ({
      reason: r.reason === "Supply Done" ? "Short on supplied lines" : r.reason,
      short: r.short,
      pct: months.map((m) =>
        totals[m].po ? (((r.months[m]?.po ?? 0) - (r.months[m]?.supplied ?? 0)) / totals[m].po) * 100 : null),
    }))
    .sort((a, b) => b.short - a.short);
  return { rows, all: months.map((m) => (totals[m].po ? 100 - percent(totals[m]) : null)) };
}

export const trend = (pct) => {
  const [before, now] = pct.slice(-2);
  return before == null || now == null ? null : now - before;
};

// A PO can be delivered until the end of its expiry date, India time.
export function hoursLeft(expiry, now = new Date()) {
  return expiry ? (new Date(`${expiry}T23:59:59+05:30`) - now) / 3600000 : null;
}
