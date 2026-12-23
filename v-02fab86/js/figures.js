// The arithmetic behind the pages. SAMBC % and CFR % are both units supplied / PO units on closed PO lines.
import { TARGET, WATCH } from "./config.js";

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
const FIELDS = ["po", "supplied", "po_value", "supply_value"];
export function total(facts) {
  const t = Object.fromEntries(FIELDS.map((k) => [k, 0]));
  for (const f of facts) for (const k of FIELDS) t[k] += Number(f[k] ?? 0);
  return t;
}
export const valuePercent = (t) => (t.po_value ? (t.supply_value / t.po_value) * 100 : null);

// "With Recon" in the workbook's summary counts only lines whose loss is stock or forecast, plus supplied lines.
const RECON_REASONS = ["Supply Done", "Out of Stock at P&G", "Forecasting Issue"];
export const recon = (facts) => facts.filter((f) => RECON_REASONS.includes(f.reason));

// What the All months page can show for a set of facts.
export const MEASURES = {
  sambc: { label: "SAMBC % (units)", percent: true, of: (facts) => percent(total(facts)) },
  value: { label: "SAMBC % (value)", percent: true, of: (facts) => valuePercent(total(facts)) },
  recon: { label: "With Recon %", percent: true, of: (facts) => percent(total(recon(facts))) },
  po: { label: "PO units", of: (facts) => total(facts).po },
  supplied: { label: "Units supplied", of: (facts) => total(facts).supplied },
  short: { label: "Units short", of: (facts) => { const t = total(facts); return t.po - t.supplied; } },
  po_value: { label: "PO value ₹", of: (facts) => total(facts).po_value },
  loss_value: { label: "Value lost ₹", of: (facts) => { const t = total(facts); return t.po_value - t.supply_value; } },
};
export function groups(facts, field) {
  const out = new Map();
  for (const f of facts) {
    if (!out.has(f[field])) out.set(f[field], []);
    out.get(f[field]).push(f);
  }
  return out;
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

// Indian time as text. Older browsers don't know the Asia/Kolkata zone, so the 5:30 hours are added here.
export const indiaTime = (when, options) =>
  new Date(new Date(when).getTime() + 5.5 * 3600000).toLocaleString("en-GB", { ...options, timeZone: "UTC" });
