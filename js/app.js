import { SUPABASE_URL, SUPABASE_KEY, TARGET, WATCH } from "./config.js";
import * as fig from "./figures.js";
import * as tv from "./tv.js";
import { matchCustomer, pack } from "./workbook.js";

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");

// Browsers keep the site's files for 10 minutes. publish.sh puts each version in its own folder,
// and this moves an open page to the newest one.
const VERSION = /\/v-([0-9a-f]+)\//.exec(import.meta.url)?.[1];
async function useNewestVersion() {
  if (!VERSION) return; // running from source
  try {
    const { version } = await (await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })).json();
    if (version !== VERSION && new URLSearchParams(location.search).get("v") !== version) {
      location.replace(`${location.pathname}?v=${version}${location.hash}`);
    }
  } catch (e) {
    console.error(e); // offline: keep working with this version
  }
}

const PAGES = {
  channels: { title: "Channel wise MR & E-com SAMBC %", nav: "Channels", draw: channelsPage },
  months: { title: "All months side by side", nav: "All months", draw: monthsPage },
  report: { title: "Month report", nav: "Month report", draw: reportPage },
  accounts: { title: "Account wise SAMBC %", nav: "Accounts", draw: accountsPage },
  categories: { title: "Category wise fill rate (CFR %)", nav: "Categories", draw: categoriesPage },
  skus: { title: "SKU list & P&G allocation", nav: "SKUs", draw: skusPage },
  reasons: { title: "RCA of SAMBC", nav: "Loss reasons", draw: reasonsPage },
  open: { title: "Open POs by expiry", nav: "Open POs", draw: openPage },
};
const ADMIN_PAGES = {
  upload: { title: "Upload workbook", nav: "Upload", draw: uploadPage },
  team: { title: "Team sign-ins", nav: "Team", draw: teamPage },
};

let role = null;
let facts = []; // the three months on screen
let factsByMonth = new Map();
let openPos = [];
let uploads = [];

// ---------- small helpers ----------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// 1384162 -> 13,84,162. Written out, because older browsers don't group digits the Indian way.
const num = (n) => String(Math.round(n)).replace(/(\d)(?=(\d\d)+\d$)/g, "$1,");
const pct = (p) => (p == null ? '<span class="none">–</span>' : `${p.toFixed(1)}%`);
const monthName = (m) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  return `${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }).slice(0, 3)}-${m.slice(2, 4)}`;
};
const day = (d) => (d ? d.split("-").reverse().join("/") : "–");
const monthsLoaded = () => [...new Set(uploads.map((u) => u.month.slice(0, 7)))].sort();
const uploadFor = (month) => uploads.find((u) => u.month.startsWith(month));
const distinct = (rows, k) => [...new Set(rows.map((r) => r[k]))].sort();

function trendCell(points, lowerIsBetter = false) {
  if (points == null) return '<span class="none">–</span>';
  const p = Math.abs(points) < 0.05 ? 0 : points;
  const better = lowerIsBetter ? p < 0 : p > 0;
  const mark = p === 0 ? "" : p > 0 ? " ▲" : " ▼";
  return `<span class="${p === 0 ? "none" : better ? "good" : "bad"}">${p > 0 ? "+" : ""}${p.toFixed(1)}${mark}</span>`;
}
const statusCell = (p) => {
  const s = fig.status(p);
  return s ? `<span class="tag ${s}">${fig.STATUS_TEXT[s]}</span>` : '<span class="none">–</span>';
};
const kpi = (label, value, note = "", cls = "") =>
  `<div class="kpi"><div class="label">${esc(label)}</div><div class="value ${cls}">${value}</div><div class="note">${note}</div></div>`;

function route() {
  const [name, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const all = role === "admin" ? { ...PAGES, ...ADMIN_PAGES } : PAGES;
  const params = Object.fromEntries(new URLSearchParams(query));
  return { name: all[name] ? name : "channels", page: all[name] ?? PAGES.channels, params };
}
function link(name, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  return `#/${name}${q ? `?${q}` : ""}`;
}
function picker(label, param, options, value) {
  return `<label>${esc(label)} <select data-param="${param}"><option value="">All</option>${options
    .map((o) => `<option ${o === value ? "selected" : ""}>${esc(o)}</option>`)
    .join("")}</select></label>`;
}
const monthPicker = (month) =>
  `<label>Month <select data-param="month">${monthsLoaded()
    .map((m) => `<option value="${m}" ${m === month ? "selected" : ""}>${monthName(m)}</option>`)
    .join("")}</select></label>`;
const monthHeads = (months) => months.map((m) => `<th class="n">${monthName(m)}</th>`).join("");
const pctCells = (values) => values.map((p) => `<td class="n">${pct(p)}</td>`).join("");
const row = (href, first, rest) => `<tr data-go="${esc(href)}"><td><a href="${esc(href)}">${esc(first)}</a></td>${rest}</tr>`;
const emptyRow = (cols, text) => `<tr><td colspan="${cols}" class="empty">${text}</td></tr>`;
const short = (t) => t.po - t.supplied;

// ---------- pages ----------

function channelsPage({ month }) {
  const months = fig.threeMonths(month);
  const rows = fig.table(facts, ["channel"], months).sort((a, b) => (a.pct[2] ?? 101) - (b.pct[2] ?? 101));
  const all = months.map((m) => fig.percent(fig.total(fig.matching(facts, { month: m }))));
  const now = all[2];
  const change = fig.trend(all);
  const best = rows.filter((r) => r.pct[2] != null).at(-1);
  const gap = now == null ? null : TARGET - now;
  return `
    <div class="kpis">
      ${kpi(`Overall ${monthName(month)} SAMBC`, pct(now), gap == null ? "" : gap > 0 ? `${gap.toFixed(1)} pts below ${TARGET}%` : "On target", fig.status(now) ?? "")}
      ${kpi(`MoM growth (vs ${monthName(months[1])})`, change == null ? "–" : `${change > 0 ? "+" : ""}${change.toFixed(1)} pts`, change == null ? `${monthName(months[1])} is not uploaded` : change > 0 ? "▲ Improving" : change < 0 ? "▼ Falling" : "No change")}
      ${kpi("Top performing channel", esc(best?.channel ?? "–"), best ? `${pct(best.pct[2])} (${monthName(month)})` : "", "accent")}
    </div>
    <div class="card">
      <div class="row"><h2>Channel wise MR – E-com SAMBC %</h2><div class="filters">${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>Channel</th>${monthHeads(months)}<th class="n">Trend</th><th>Status</th></tr></thead><tbody>
        ${rows.map((r) => row(link("accounts", { month, channel: r.channel }), r.channel, `${pctCells(r.pct)}<td class="n">${trendCell(fig.trend(r.pct))}</td><td>${statusCell(r.pct[2])}</td>`)).join("")}
        <tr class="total"><td>Grand total</td>${pctCells(all)}<td class="n">${trendCell(change)}</td><td>${statusCell(now)}</td></tr>
      </tbody></table></div>
    </div>
    <div class="card"><div class="row"><h2>Summary</h2></div><ul class="summary">${summary(month).map((s) => `<li>${s}</li>`).join("")}</ul></div>`;
}

function summary(month) {
  const here = fig.matching(facts, { month });
  const lines = [];
  const t = fig.total(here);
  lines.push(`${num(t.supplied)} of ${num(t.po)} PO units were supplied in ${monthName(month)}, so ${num(short(t))} units were short.`);
  const worst = (by) => fig.table(here, [by], [month]).sort((a, b) => b.short - a.short)[0];
  const customer = worst("customer");
  const brand = worst("brand");
  if (customer?.short > 0) lines.push(`${esc(customer.customer)} has the biggest gap: ${num(customer.short)} units short at ${pct(customer.pct[0])}.`);
  if (brand?.short > 0) lines.push(`${esc(brand.brand)} is the brand losing the most: ${num(brand.short)} units short at ${pct(brand.pct[0])}.`);
  const reason = fig.lossByReason(here, [month]).rows[0];
  if (reason?.short > 0) lines.push(`The main reason is ${esc(reason.reason)}, which costs ${reason.pct[0].toFixed(1)} points of SAMBC.`);
  return lines;
}

function accountsPage({ month, channel }) {
  const months = fig.threeMonths(month);
  const scope = fig.matching(facts, { channel });
  const rows = fig.table(scope, ["customer"], months).sort((a, b) => (a.pct[2] ?? 101) - (b.pct[2] ?? 101));
  const live = rows.filter((r) => r.pct[2] != null);
  const good = live.filter((r) => r.pct[2] >= TARGET);
  const gap = [...live].sort((a, b) => b.short - a.short)[0];
  const all = months.map((m) => fig.percent(fig.total(fig.matching(scope, { month: m }))));
  return `
    <div class="kpis">
      ${kpi(`Customers below ${WATCH}%`, `${live.filter((r) => r.pct[2] < WATCH).length} of ${live.length}`, "", "bad")}
      ${kpi(`Customers at ${TARGET}%+`, good.length, esc(good.map((r) => r.customer).join(" · ")))}
      ${kpi("Biggest gap", esc(gap?.short > 0 ? gap.customer : "–"), gap?.short > 0 ? `${num(gap.short)} units short` : "", "accent")}
    </div>
    <div class="card">
      <div class="row"><h2>Lowest SAMBC first</h2><div class="filters">${picker("Channel", "channel", distinct(facts, "channel"), channel)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>Customer</th>${monthHeads(months)}<th class="n">Trend</th><th>Status</th></tr></thead><tbody>
        ${rows.map((r) => row(link("reasons", { month, customer: r.customer }), r.customer, `${pctCells(r.pct)}<td class="n">${trendCell(fig.trend(r.pct))}</td><td>${statusCell(r.pct[2])}</td>`)).join("") || emptyRow(6, "No customers for this filter.")}
        <tr class="total"><td>Total</td>${pctCells(all)}<td class="n">${trendCell(fig.trend(all))}</td><td>${statusCell(all[2])}</td></tr>
      </tbody></table></div>
    </div>`;
}

function categoriesPage({ month, category, customer }) {
  const months = fig.threeMonths(month);
  const scope = fig.matching(facts, { category, customer });
  const rows = fig.table(scope, ["category", "brand"], months).sort((a, b) => b.short - a.short);
  const live = rows.filter((r) => r.pct[2] != null);
  const all = months.map((m) => fig.percent(fig.total(fig.matching(scope, { month: m }))));
  const most = Math.max(1, ...rows.map((r) => r.short));
  return `
    <div class="kpis">
      ${kpi("Overall CFR", pct(all[2]), fig.STATUS_TEXT[fig.status(all[2])] ?? "", fig.status(all[2]) ?? "")}
      ${kpi(`Sub-brands below ${WATCH}%`, `${live.filter((r) => r.pct[2] < WATCH).length} of ${live.length}`, "", "bad")}
      ${kpi("Biggest gap", esc(rows[0]?.short > 0 ? rows[0].brand : "–"), rows[0]?.short > 0 ? `${num(rows[0].short)} units short` : "", "accent")}
    </div>
    <div class="card">
      <div class="row"><h2>Most units short first</h2><div class="filters">${picker("Category", "category", distinct(facts, "category"), category)}${picker("Account", "customer", distinct(facts, "customer"), customer)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>Brand (7 UP)</th><th>Category</th>${monthHeads(months)}<th class="n">Trend</th><th>Status</th><th class="n">Units short</th><th></th></tr></thead><tbody>
        ${rows.map((r) => row(link("skus", { month, category: r.category, brand: r.brand, customer }), r.brand, `<td>${esc(r.category)}</td>${pctCells(r.pct)}<td class="n">${trendCell(fig.trend(r.pct))}</td><td>${statusCell(r.pct[2])}</td><td class="n">${num(r.short)}</td><td class="barcell"><div class="bar" style="width:${(Math.max(0, r.short) / most) * 100}%"></div></td>`)).join("") || emptyRow(9, "No sub-brands for this filter.")}
      </tbody></table></div>
    </div>`;
}

const choice = (label, param, options, value) =>
  `<label>${esc(label)} <select data-param="${param}">${Object.entries(options)
    .map(([k, text]) => `<option value="${k}" ${k === value ? "selected" : ""}>${esc(text)}</option>`)
    .join("")}</select></label>`;
const ROWS = { channel: "Channels", customer: "Accounts", category: "Categories", brand: "Brands", reason: "Loss reasons" };
const rupees = (n) => num(Math.round(n));

function monthsPage({ rows, measure, channel, customer, category }) {
  const field = ROWS[rows] ? rows : "customer";
  const reasons = field === "reason";
  // A percentage of one reason's own lines would mean nothing, so reasons show amounts, or points lost.
  const wanted = fig.MEASURES[measure] ? measure : "sambc";
  const months = monthsLoaded();
  const scope = fig.matching(facts, { channel, customer, category });
  const byMonth = fig.groups(scope, "month");
  const lossPoints = reasons && fig.MEASURES[wanted].percent;
  const m = lossPoints ? { label: "SAMBC points lost", points: true } : fig.MEASURES[wanted];
  const cell = (facts, month) => {
    if (!byMonth.has(month)) return null;
    if (lossPoints) {
      const t = fig.total(facts);
      return (short(t) / fig.total(byMonth.get(month)).po) * 100;
    }
    return facts.length ? m.of(facts) : null;
  };
  const list = [...fig.groups(scope, field)].map(([name, facts]) => {
    const own = fig.groups(facts, "month");
    return { name, values: months.map((x) => cell(own.get(x) ?? [], x)) };
  }).filter((x) => !reasons || x.values.some((v) => Math.abs(v ?? 0) > 0.0001));
  const last = (x) => x.values.at(-1) ?? (m.percent ? 999 : -1);
  list.sort((a, b) => (m.percent ? last(a) - last(b) : last(b) - last(a)) || a.name.localeCompare(b.name));
  const all = months.map((x) => cell(byMonth.get(x) ?? [], x));
  const show = (v) => (v == null ? pct(null) : m.percent ? `<span class="${fig.status(v)}">${v.toFixed(1)}%</span>` : m.points ? v.toFixed(2) : rupees(v));
  const change = (v) => {
    const t = fig.trend(v);
    if (m.percent || m.points) return trendCell(t, m.points);
    return t == null || !v.at(-2) ? pct(null) : `${t > 0 ? "+" : ""}${((t / v.at(-2)) * 100).toFixed(0)}%`;
  };
  const overview = months.map((x) => {
    const facts = byMonth.get(x) ?? [];
    const t = fig.total(facts);
    return `<tr><td><a href="${link("report", { month: x })}">${monthName(x)}</a></td><td class="n">${num(t.po)}</td><td class="n">${num(t.supplied)}</td><td class="n">${num(short(t))}</td><td class="n ${fig.status(fig.percent(t)) ?? ""}">${pct(fig.percent(t))}</td><td class="n">${rupees(t.po_value)}</td><td class="n">${rupees(t.supply_value)}</td><td class="n">${pct(fig.valuePercent(t))}</td><td class="n">${pct(fig.percent(fig.total(fig.recon(facts))))}</td></tr>`;
  }).join("");
  const filters = `${picker("Channel", "channel", distinct(facts, "channel"), channel)}${picker("Account", "customer", distinct(fig.matching(facts, { channel }), "customer"), customer)}${picker("Category", "category", distinct(facts, "category"), category)}`;
  return `
    <div class="card">
      <div class="row"><h2>Every month</h2><div class="filters">${filters}</div></div>
      <div class="scroll"><table><thead><tr><th>Month</th><th class="n">PO units</th><th class="n">Supplied</th><th class="n">Short</th><th class="n">SAMBC %</th><th class="n">PO value ₹</th><th class="n">Supply value ₹</th><th class="n">Value %</th><th class="n">With Recon %</th></tr></thead><tbody>${overview}</tbody></table></div>
    </div>
    <div class="card">
      <div class="row"><h2>${ROWS[field]} · ${esc(m.label)}</h2><div class="filters">${choice("Show", "rows", ROWS, field)}${choice("Figure", "measure", Object.fromEntries(Object.entries(fig.MEASURES).map(([k, x]) => [k, reasons && k === "sambc" ? "SAMBC points lost" : x.label]).filter(([k]) => !reasons || k === "sambc" || !fig.MEASURES[k].percent)), wanted)}</div></div>
      <div class="scroll"><table><thead><tr><th>${ROWS[field]}</th>${monthHeads(months)}<th class="n">Change</th></tr></thead><tbody>
        ${list.map((x) => `<tr><td>${esc(reasons && x.name === "Supply Done" ? "Short on supplied lines" : x.name)}</td>${x.values.map((v) => `<td class="n">${show(v)}</td>`).join("")}<td class="n">${change(x.values)}</td></tr>`).join("")}
        <tr class="total"><td>Total</td>${all.map((v) => `<td class="n">${show(v)}</td>`).join("")}<td class="n">${change(all)}</td></tr>
      </tbody></table></div>
      <p class="sub">Change compares the last two months uploaded.</p>
    </div>`;
}

async function reportPage({ month, channel, unit }) {
  const { data: weeks, error } = await db.rpc("month_weeks", { p_month: `${month}-01` });
  if (error) throw error;
  const scope = fig.matching(facts, { month, channel });
  const customers = [...fig.groups(scope, "customer")].sort((a, b) => a[0].localeCompare(b[0]));
  const summaryRow = (name, f, cls = "") => {
    const t = fig.total(f);
    const p = fig.percent(t);
    return `<tr class="${cls}"><td>${esc(name)}</td><td class="n">${num(t.po)}</td><td class="n">${num(t.supplied)}</td><td class="n">${num(short(t))}</td><td class="n ${fig.status(p) ?? ""}">${pct(p)}</td><td class="n">${rupees(t.po_value)}</td><td class="n">${rupees(t.supply_value)}</td><td class="n">${pct(fig.valuePercent(t))}</td><td class="n">${pct(fig.percent(fig.total(fig.recon(f))))}</td></tr>`;
  };

  const lost = (f) => short(fig.total(f));
  const reasons = [...fig.groups(scope, "reason")].map(([name, f]) => [name, lost(f)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const asPercent = unit !== "units";
  const reasonRow = (name, f, cls = "") => {
    const po = fig.total(f).po;
    const by = fig.groups(f, "reason");
    const cell = (n) => (n ? (asPercent ? `${((n / po) * 100).toFixed(1)}%` : num(n)) : '<span class="none">–</span>');
    return `<tr class="${cls}"><td>${esc(name)}</td><td class="n"><strong>${cell(lost(f))}</strong></td>${reasons.map((x) => `<td class="n">${cell(lost(by.get(x) ?? []))}</td>`).join("")}</tr>`;
  };

  const inScope = fig.matching(weeks, { channel });
  const lastDay = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  const heads = { 1: "1–7", 2: "8–14", 3: "15–21", 4: `22–${lastDay}`, 0: "No date" };
  const shown = [1, 2, 3, 4, 0].filter((w) => inScope.some((x) => x.week === w));
  const weekRow = (name, f, cls = "") => `<tr class="${cls}"><td>${esc(name)}</td>${shown.map((w) => {
    const p = fig.percent(fig.total(f.filter((x) => x.week === w)));
    return `<td class="n ${fig.status(p) ?? ""}">${pct(p)}</td>`;
  }).join("")}</tr>`;
  const none = (cols) => emptyRow(cols, "No closed PO lines for this filter.");
  return `
    <div class="card">
      <div class="row"><h2>Account summary · ${monthName(month)}</h2><div class="filters">${picker("Channel", "channel", distinct(facts, "channel"), channel)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>Customer</th><th class="n">PO units</th><th class="n">Supplied</th><th class="n">Short</th><th class="n">SAMBC %</th><th class="n">PO value ₹</th><th class="n">Supply value ₹</th><th class="n">Value %</th><th class="n">With Recon %</th></tr></thead><tbody>
        ${customers.map(([name, f]) => summaryRow(name, f)).join("") || none(9)}${summaryRow("Grand total", scope, "total")}
      </tbody></table></div>
      <p class="sub">With Recon % counts only Supply Done, Out of Stock and Forecasting Issue lines, as in the workbook's summary sheet.</p>
    </div>
    <div class="card">
      <div class="row"><h2>Loss reasons by account</h2><div class="filters">${choice("Show", "unit", { percent: "% of PO units", units: "Units short" }, asPercent ? "percent" : "units")}</div></div>
      <div class="scroll"><table class="tight"><thead><tr><th>Customer</th><th class="n">Total</th>${reasons.map((x) => `<th class="n wrap">${esc(x === "Supply Done" ? "Short on supplied lines" : x)}</th>`).join("")}</tr></thead><tbody>
        ${customers.map(([name, f]) => reasonRow(name, f)).join("")}${reasonRow("Grand total", scope, "total")}
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="row"><h2>SAMBC % by week of appointment</h2></div>
      <div class="scroll"><table><thead><tr><th>Customer</th>${shown.map((w) => `<th class="n">${heads[w]}</th>`).join("")}</tr></thead><tbody>
        ${[...fig.groups(inScope, "customer")].sort((a, b) => a[0].localeCompare(b[0])).map(([name, f]) => weekRow(name, f)).join("")}${weekRow("Grand total", inScope, "total")}
      </tbody></table></div>
    </div>`;
}

async function skusPage({ month, category, brand, customer }) {
  const { data, error } = await db.rpc("month_skus", {
    p_month: `${month}-01`, p_category: category ?? null, p_brand: brand ?? null, p_customer: customer ?? null,
  });
  if (error) throw error;
  const t = fig.total(data);
  const allocation = data.reduce((n, s) => n + s.allocation_short, 0);
  const affected = data.filter((s) => s.allocation_short > 0).length;
  const brands = distinct(fig.matching(facts, { category }), "brand");
  const shown = data.slice(0, 300);
  return `
    <div class="kpis">
      ${kpi("Fill rate", pct(fig.percent(t)), `${num(t.supplied)} of ${num(t.po)} units`, fig.status(fig.percent(t)) ?? "")}
      ${kpi("SKUs with a P&G allocation issue", `${affected} of ${data.length}`, "")}
      ${kpi("Units lost to allocation", num(allocation), short(t) > 0 ? `of ${num(short(t))} units short` : "", "accent")}
    </div>
    <div class="card">
      <div class="row"><h2>Most units short first</h2><div class="filters">${picker("Category", "category", distinct(facts, "category"), category)}${picker("Brand", "brand", brands, brand)}${picker("Account", "customer", distinct(facts, "customer"), customer)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>SKU</th><th>Brand</th><th>PCode</th><th class="n">PO units</th><th class="n">Supplied</th><th class="n">Short</th><th class="n">Fill %</th><th>P&amp;G allocation</th></tr></thead><tbody>
        ${shown.map((s) => `<tr><td>${esc(s.sku)}</td><td>${esc(s.brand)}</td><td>${esc(s.pcode ?? "–")}</td><td class="n">${num(s.po)}</td><td class="n">${num(s.supplied)}</td><td class="n">${num(s.short)}</td><td class="n ${fig.status(fig.percent(s)) ?? ""}">${pct(fig.percent(s))}</td><td>${s.allocation_short > 0 ? `<span class="tag bad">ISSUE · ${num(s.allocation_short)} short</span>` : '<span class="none">No issue</span>'}</td></tr>`).join("") || emptyRow(8, "No SKUs for this filter.")}
      </tbody></table></div>
      ${data.length > shown.length ? `<p class="sub">Showing the ${shown.length} SKUs with the most units short, out of ${data.length}. Pick a brand to see the rest.</p>` : ""}
    </div>`;
}

function reasonsPage({ month, customer }) {
  const months = fig.threeMonths(month);
  const { rows, all } = fig.lossByReason(fig.matching(facts, { customer }), months);
  const lossRows = rows.filter((r) => r.pct.some((p) => p > 0));
  return `
    <div class="card">
      <div class="row"><h2>SAMBC points lost, by reason${customer ? ` · ${esc(customer)}` : ""}</h2><div class="filters">${picker("Account", "customer", distinct(facts, "customer"), customer)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>Reason of SAMBC loss</th>${monthHeads(months)}<th class="n">Trend</th><th class="n">Units short</th></tr></thead><tbody>
        ${lossRows.map((r) => `<tr><td>${esc(r.reason)}</td>${pctCells(r.pct)}<td class="n">${trendCell(fig.trend(r.pct), true)}</td><td class="n">${num(r.short)}</td></tr>`).join("") || emptyRow(6, "Nothing was short.")}
        <tr class="total"><td>Total SAMBC loss</td>${pctCells(all)}<td class="n">${trendCell(fig.trend(all), true)}</td><td class="n">${num(rows.reduce((n, r) => n + r.short, 0))}</td></tr>
      </tbody></table></div>
      <p class="sub">Each figure is units short for that reason as a share of all PO units, so the rows add up to 100% minus SAMBC %.</p>
    </div>`;
}

function timeLeft(hours) {
  if (hours == null) return '<span class="none">No expiry date</span>';
  if (hours <= 0) return `<span class="tag bad">EXPIRED ${Math.max(1, Math.ceil(-hours / 24))} d ago</span>`;
  if (hours < 48) return `<span class="tag watch">${Math.floor(hours)} h left</span>`;
  return `${Math.floor(hours / 24)} days left`;
}

function openPage({ month, channel }) {
  const rows = openPos.filter((p) => !channel || p.channel === channel).map((p) => ({ ...p, hours: fig.hoursLeft(p.expiry_date) }));
  const alive = rows.filter((p) => p.hours > 0).sort((a, b) => a.hours - b.hours);
  const expired = rows.filter((p) => !(p.hours > 0)).sort((a, b) => b.hours - a.hours);
  return `
    <div class="kpis">
      ${kpi("Expiring in 48 hours", alive.filter((p) => p.hours < 48).length, "", "watch")}
      ${kpi("Already expired", `${expired.length} of ${rows.length}`, "", "bad")}
      ${kpi("Open PO value", `₹${num(Math.round(rows.reduce((n, p) => n + Number(p.value ?? 0), 0)))}`, `${num(rows.reduce((n, p) => n + p.units, 0))} units`)}
    </div>
    <div class="card">
      <div class="row"><h2>Least time left first</h2><div class="filters">${picker("Channel", "channel", distinct(openPos, "channel"), channel)}${monthPicker(month)}</div></div>
      <div class="scroll"><table><thead><tr><th>PO number</th><th>Customer</th><th>Branch</th><th>PO date</th><th>Expiry</th><th>Time left</th><th class="n">Lines</th><th class="n">Units</th><th class="n">Value ₹</th></tr></thead><tbody>
        ${[...alive, ...expired].map((p) => `<tr><td>${esc(p.po_number)}</td><td>${esc(p.customer)}</td><td>${esc(p.branch ?? "–")}</td><td>${day(p.po_date)}</td><td>${day(p.expiry_date)}</td><td>${timeLeft(p.hours)}</td><td class="n">${num(p.lines)}</td><td class="n">${num(p.units)}</td><td class="n">${num(p.value ?? 0)}</td></tr>`).join("") || emptyRow(9, "No open POs.")}
      </tbody></table></div>
    </div>`;
}

// ---------- admin pages ----------

async function uploadPage() {
  const [customers, notes, size] = await Promise.all([
    db.from("customers").select("name,display_name,channel").order("display_name"),
    db.from("uploads").select("id,notes").order("uploaded_at", { ascending: false }).limit(24),
    db.rpc("storage_used"),
  ]);
  for (const { error } of [customers, notes, size]) if (error) throw error;
  const notesOf = new Map(notes.data.map((n) => [n.id, n.notes]));
  const shown = new Map(customers.data.map((c) => [c.display_name, c.channel]));
  const current = new Set(monthsLoaded().map((m) => uploadFor(m).id));
  return `
    <div class="card">
      <div class="row"><h2>Upload monthly workbooks</h2></div>
      <form id="upload">
        <label class="pick">Choose one or more Excel files. Each file is one month. <input type="file" name="files" accept=".xlsx,.xlsb,.xlsm" multiple></label>
        <div id="preview"></div>
        <p class="message" role="status"></p>
      </form>
    </div>
    <div class="card">
      <div class="row"><h2>Upload record</h2><span class="sub">Database size: ${(size.data / 1048576).toFixed(0)} MB</span></div>
      <div class="scroll"><table><thead><tr><th>Month</th><th>File</th><th class="n">PO lines</th><th class="n">PO units</th><th class="n">Supplied</th><th>Uploaded</th><th>Row notes</th></tr></thead><tbody>
        ${uploads.slice(0, 100).map((u) => `<tr><td>${monthName(u.month.slice(0, 7))}${current.has(u.id) ? "" : ' <span class="none">replaced</span>'}</td><td>${esc(u.file_name)}</td><td class="n">${num(u.line_count)}</td><td class="n">${num(u.po_units)}</td><td class="n">${num(u.supplied_units)}</td><td>${stamp(u.uploaded_at)}</td><td>${notesOf.get(u.id)?.length ? noteList(notesOf.get(u.id)) : '<span class="none">–</span>'}</td></tr>`).join("") || emptyRow(7, "Nothing uploaded yet.")}
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="row"><h2>Customers and channels</h2></div>
      <div class="scroll"><table><thead><tr><th>Customer</th><th>Channel</th></tr></thead><tbody>
        ${[...shown].map(([name, channel]) => `<tr><td>${esc(name)}</td><td><select data-channel="${esc(name)}" aria-label="Channel of ${esc(name)}">${channelOptions(channel)}</select></td></tr>`).join("")}
      </tbody></table></div>
      <p class="message" id="channel-message" role="status"></p>
    </div>`;
}

const CHANNELS = ["MR", "Q-Com", "E-Com"];
const channelOptions = (now) => CHANNELS.map((c) => `<option ${c === now ? "selected" : ""}>${c}</option>`).join("");
const stamp = (t) => fig.indiaTime(t, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
function noteList(notes) {
  const out = notes.filter((n) => n.skipped).length;
  const kept = notes.length - out;
  const title = [out && `${num(out)} left out`, kept && `${num(kept)} counted with a note`].filter(Boolean).join(", ");
  return `<details><summary>${title}</summary><ul class="summary">${notes.slice(0, 200).map((n) => `<li>Row ${n.row}: ${esc(n.text)}</li>`).join("")}</ul>${notes.length > 200 ? `<p class="sub">and ${num(notes.length - 200)} more</p>` : ""}</details>`;
}

function readInBackground(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./reader.js", import.meta.url));
    const done = (act, value) => { worker.terminate(); act(value); };
    worker.onmessage = ({ data }) => (data.error ? done(reject, new Error(data.error)) : done(resolve, data.book));
    worker.onerror = () => done(reject, new Error("This file could not be read."));
    worker.postMessage(file);
  });
}

// A few MB can take a while, and a stalled connection gives no error. Saving replaces the whole month
// in one step, so sending it a second time is safe.
async function saveMonth(item, onRetry) {
  const body = {
    p_month: `${item.month}-01`,
    p_file_name: item.file.name,
    p_notes: item.book.notes,
    p_data: pack(item.book.lines, item.customers),
  };
  const stalled = (e) => /abort|timed? ?out|fetch/i.test(e?.message ?? "") && !/statement/i.test(e.message);
  const send = (seconds) => db.rpc("save_month", body).abortSignal(AbortSignal.timeout(seconds * 1000));
  let { error } = await send(60);
  if (stalled(error)) {
    onRetry();
    ({ error } = await send(120));
  }
  if (error) throw new Error(stalled(error) ? "The save did not finish. Check the connection and save again." : error.message);
}

function wireUpload() {
  const form = document.getElementById("upload");
  const preview = document.getElementById("preview");
  const message = form.querySelector(".message");
  const say = (text, ok = false) => { message.textContent = text; message.classList.toggle("ok", ok); };
  let items = [];
  let busy = false;

  const clash = (item) => items.some((o) => o !== item && o.book && !o.saved && o.month === item.month);
  function itemCard(item, i) {
    const head = `<strong>${esc(item.file.name)}</strong>`;
    if (item.error) return `<div class="file">${head}<p class="message">${esc(item.error)}</p></div>`;
    if (!item.book) return `<div class="file">${head}<p class="sub">Reading…</p></div>`;
    const { lines, notes, dataMonth, savedInExcel } = item.book;
    const closed = lines.filter((l) => l.reason !== "Open PO");
    const t = closed.reduce((a, l) => ({ po: a.po + l.po_qty, supplied: a.supplied + l.supplied_qty }), { po: 0, supplied: 0 });
    const before = uploadFor(item.month || "none");
    const fresh = [...item.customers.values()].filter((c) => !c.known);
    // Two copies of a month often share a name, so say how recent this one is and whether it brings anything new.
    const dates = lines.map((l) => l.appointment_date).filter((d) => d?.startsWith(item.month)).sort();
    const all = lines.reduce((a, l) => ({ po: a.po + l.po_qty, supplied: a.supplied + l.supplied_qty }), { po: 0, supplied: 0 });
    const same = before && !item.status && before.line_count === lines.length && Number(before.po_units) === all.po && Number(before.supplied_units) === all.supplied;
    const older = before && !same && !item.status && lines.length < before.line_count;
    const about = [savedInExcel && `Last saved in Excel ${stamp(savedInExcel)}`, dates.length && `appointments from ${day(dates[0])} to ${day(dates.at(-1))}`].filter(Boolean).join(", ");
    return `<div class="file">
      <div class="row">${head}<label>Month <input type="month" data-month="${i}" value="${item.month ?? ""}" ${item.saved || busy ? "disabled" : ""}></label></div>
      <p>${num(lines.length)} PO lines. SAMBC ${pct(fig.percent(t))}: ${num(t.supplied)} of ${num(t.po)} units supplied, plus ${num(lines.length - closed.length)} open PO lines.</p>
      ${about ? `<p class="sub">${about}.</p>` : ""}
      ${item.saved ? '<p class="good">Saved</p>' : `
        ${same ? `<p class="message">This has the same lines and totals as the ${monthName(item.month)} already saved. If you expected new figures, this is an old copy of the file.</p>` : ""}
        ${older ? `<p class="watch">This has fewer lines than the ${monthName(item.month)} already saved (${num(before.line_count)}). Check that it is the latest file.</p>` : ""}
        ${!item.month ? '<p class="message">Choose the month for this file.</p>' : clash(item) ? `<p class="message">Two files are set to ${monthName(item.month)}. Change the month of one of them.</p>` : ""}
        ${item.month && dataMonth && dataMonth !== item.month ? `<p class="watch">Most appointment dates in this file are in ${monthName(dataMonth)}. Check the month.</p>` : ""}
        ${before && !item.status ? `<p class="sub">Replaces ${monthName(item.month)} from ${stamp(before.uploaded_at)} (${num(before.line_count)} lines).</p>` : ""}
        ${fresh.map((c) => `<label class="${c.unsure ? "watch" : ""}">New customer "${esc(c.name)}"${c.unsure ? ", please check the channel" : ` counted as ${esc(c.display_name)}`} <select data-item="${i}" data-customer="${esc(c.name)}">${channelOptions(c.channel)}</select></label>`).join("")}
        ${item.status ? `<p class="${item.failed ? "message" : "sub"}">${esc(item.status)}</p>` : ""}`}
      ${notes.length ? noteList(notes) : ""}
    </div>`;
  }
  function show() {
    const waiting = items.filter((x) => x.book && !x.saved);
    const ok = waiting.length && waiting.every((x) => x.month && !clash(x)) && items.every((x) => x.book || x.error);
    preview.innerHTML = items.map(itemCard).join("") +
      (waiting.length ? `<button ${ok && !busy ? "" : "disabled"}>Save ${waiting.length === 1 ? "this month" : `${waiting.length} months`}</button>` : "");
    for (const input of preview.querySelectorAll("[data-month]")) {
      input.addEventListener("change", () => { items[input.dataset.month].month = input.value || null; show(); });
    }
    for (const select of preview.querySelectorAll("[data-customer]")) {
      select.addEventListener("change", () => {
        for (const c of items[select.dataset.item].customers.values()) {
          if (c.name === select.dataset.customer) Object.assign(c, { channel: select.value, unsure: false });
        }
      });
    }
  }

  form.files.addEventListener("change", async () => {
    const mine = (items = [...form.files.files].map((file) => ({ file })));
    say("");
    show();
    const { data: known, error } = await db.from("customers").select("name,display_name,channel");
    if (error) return say(error.message);
    for (const item of mine) {
      try {
        item.book = await readInBackground(item.file);
        item.month = item.book.month;
        item.customers = new Map(item.book.customers.map((name) => [name, matchCustomer(name, known)]));
      } catch (e) {
        item.error = e.message;
      }
      if (items !== mine) return; // other files were chosen meanwhile
      show();
    }
    items.sort((a, b) => (a.month ?? "").localeCompare(b.month ?? ""));
    show();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    form.files.disabled = true;
    say("");
    const waiting = items.filter((x) => x.book && !x.saved);
    for (const item of waiting) {
      item.failed = false;
      item.status = "Saving…";
      show();
      try {
        await saveMonth(item, () => { item.status = "The connection stalled. Trying again…"; show(); });
        item.saved = true;
      } catch (e) {
        item.failed = true;
        item.status = `Not saved: ${e.message}`;
      }
    }
    busy = false;
    form.files.disabled = false;
    show();
    try {
      await loadData();
    } catch (e) {
      return say(e.message);
    }
    const failed = waiting.filter((x) => x.failed).length;
    if (failed) return say(`${failed} of ${waiting.length} months were not saved. Press Save to try them again.`);
    if (route().name === "upload") location.hash = link("channels", { month: waiting.at(-1).month });
  });

  for (const select of document.querySelectorAll("[data-channel]")) {
    select.addEventListener("change", async () => {
      const { error } = await db.from("customers").update({ channel: select.value }).eq("display_name", select.dataset.channel);
      const note = document.getElementById("channel-message");
      note.classList.toggle("ok", !error);
      note.textContent = error ? error.message : `${select.dataset.channel} is now counted in ${select.value}, in every month.`;
      if (!error) forgetFigures();
    });
  }
}

async function teamPage() {
  const { data, error } = await db.from("members").select("*").order("created_at");
  if (error) throw error;
  return `
    <div class="card">
      <div class="row"><h2>People who can sign in</h2></div>
      <div class="scroll"><table><thead><tr><th>Email</th><th>Role</th><th></th></tr></thead><tbody>
        ${data.map((m) => `<tr><td>${esc(m.email)}</td><td>${m.role === "admin" ? "Admin" : "Viewer"}</td><td class="n"><button class="quiet" data-remove="${m.user_id}">Remove</button></td></tr>`).join("")}
      </tbody></table></div>
      <p class="message" id="team-message" role="status"></p>
    </div>
    <div class="card">
      <div class="row"><h2>Add a person or a TV</h2></div>
      <form class="stack" id="add-member">
        <label>Email <input type="email" name="email" required autocomplete="off"></label>
        <label>Password (8 characters or more) <input type="password" name="password" minlength="8" required autocomplete="new-password"></label>
        <label>Role <select name="role"><option value="viewer">Viewer: sees the pages</option><option value="admin">Admin: can also upload and manage the team</option></select></label>
        <button>Add</button>
        <p class="message" role="status"></p>
      </form>
    </div>`;
}

async function callTeam(body) {
  const { error } = await db.functions.invoke("team", { body });
  if (!error) return null;
  return (await error.context?.json?.().catch(() => null))?.error ?? "Could not reach the server. Try again.";
}

function wireTeam() {
  const form = document.getElementById("add-member");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    const problem = await callTeam({ action: "add", email: form.email.value, password: form.password.value, role: form.role.value });
    if (!problem) return render();
    button.disabled = false;
    form.querySelector(".message").textContent = problem;
  });
  for (const button of document.querySelectorAll("[data-remove]")) {
    button.addEventListener("click", async () => {
      if (button.textContent === "Remove") {
        button.textContent = "Tap again to remove";
        return;
      }
      button.disabled = true;
      const problem = await callTeam({ action: "remove", user_id: button.dataset.remove });
      if (!problem) return render();
      button.disabled = false;
      button.textContent = "Remove";
      document.getElementById("team-message").textContent = problem;
    });
  }
}

// ---------- shell ----------

function ticker(month) {
  if (month !== monthsLoaded().at(-1)) return "";
  const soon = openPos.filter((p) => { const h = fig.hoursLeft(p.expiry_date); return h > 0 && h < 48; });
  if (!soon.length) return "";
  const units = soon.reduce((n, p) => n + p.units, 0);
  return `<div class="ticker">${soon.length} open PO${soon.length > 1 ? "s expire" : " expires"} within 48 hours (${num(units)} units). <a href="${link("open", { month })}">See them</a></div>`;
}

let drawing = 0;
async function render() {
  const mine = ++drawing;
  const { name, page, params } = route();
  const loaded = monthsLoaded();
  const isData = name in PAGES;
  if (isData && loaded.length) {
    if (!loaded.includes(params.month)) params.month = loaded.at(-1);
    try {
      const months = name === "months" ? loaded : fig.threeMonths(params.month).filter((m) => loaded.includes(m));
      const [now] = await Promise.all([openPosOf(params.month), ...months.map(factsOf)]);
      if (mine !== drawing) return;
      openPos = now;
      facts = months.flatMap((m) => factsByMonth.get(m) ?? []);
    } catch (e) {
      return showError(e);
    }
  }
  let body;
  try {
    body = isData && !loaded.length
      ? `<div class="card empty">No workbook has been uploaded yet. ${role === "admin" ? `<a class="accent" href="#/upload">Upload the first one</a>` : "Ask an admin to upload one."}</div>`
      : await page.draw(params);
  } catch (e) {
    return showError(e);
  }
  if (mine !== drawing) return; // a newer page was opened while this one loaded

  const tabs = role === "admin" ? { ...PAGES, ...ADMIN_PAGES } : PAGES;
  const upload = isData && params.month ? uploadFor(params.month) : null;
  document.title = `${page.nav} · VTC Control Tower`;
  tv.keepFocus(() => {
    app.innerHTML = `
    <header class="top"><div><h1>${esc(page.title)}</h1><div class="sub">VTC CONTROL TOWER</div></div>
      ${upload ? `<div><span class="live">● LIVE OPERATION STATUS | ${monthName(params.month).toUpperCase()}</span><div class="sub">Updated ${fig.indiaTime(upload.uploaded_at, { day: "2-digit", month: "2-digit", year: "numeric" })}</div></div>` : ""}</header>
    <nav aria-label="Pages">${Object.entries(tabs).map(([k, p]) => `<a href="${link(k, k in PAGES ? { month: params.month } : {})}" ${k === name ? 'aria-current="page"' : ""}>${p.nav}</a>`).join("")}<span class="gap"></span><button class="quiet" id="tv">TV mode</button><button class="quiet" id="signout">Sign out</button></nav>
    ${isData && params.month ? ticker(params.month) : ""}
    <main>${body}</main>
    ${upload ? `<footer>SAMBC % and CFR % are units supplied ÷ PO units, without open POs. Source: ${esc(upload.file_name)}.</footer>` : ""}`;
  });

  document.getElementById("tv").addEventListener("click", () => { tv.start(); tv.fullScreen(); });
  document.getElementById("signout").addEventListener("click", () => db.auth.signOut());
  for (const select of app.querySelectorAll("select[data-param]")) {
    select.addEventListener("change", () => {
      const next = { ...params, [select.dataset.param]: select.value };
      if (select.dataset.param === "category") delete next.brand;
      if (select.dataset.param === "channel" && name === "months") delete next.customer;
      location.hash = link(name, next);
    });
  }
  for (const tr of app.querySelectorAll("tr[data-go]")) {
    tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = tr.dataset.go; });
  }
  if (name === "upload") wireUpload();
  if (name === "team") wireTeam();
  tv.layout();
}

function showError(e) {
  console.error(e);
  app.innerHTML = `<div class="signin"><p class="message">Could not load the figures: ${esc(e.message)}</p><button id="retry">Try again</button></div>`;
  document.getElementById("retry").addEventListener("click", start);
}

tv.setup({
  draw: () => render(),
  async refresh() {
    await useNewestVersion();
    await loadData().then(render).catch(console.error); // keep showing the last figures if the network drops
  },
});

function signInPage(setup = location.hash === "#/setup") {
  document.title = "Sign in · VTC Control Tower";
  app.innerHTML = `
    <div class="signin"><div><h1>VTC Control Tower</h1><div class="sub">${setup ? "Create the first admin" : "MR & E-com fill rate"}</div></div>
      <form class="stack">
        ${setup ? '<label>Setup code <input name="code" required autocomplete="off"></label>' : ""}
        <label>Email <input type="email" name="email" required autocomplete="username"></label>
        <label>Password${setup ? " (8 characters or more)" : ""} <input type="password" name="password" required ${setup ? 'minlength="8" autocomplete="new-password"' : 'autocomplete="current-password"'}></label>
        <button>${setup ? "Create admin and sign in" : "Sign in"}</button>
        <p class="message" role="status"></p>
      </form></div>`;
  const form = app.querySelector("form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    const say = (text) => { form.querySelector(".message").textContent = text; button.disabled = false; };
    button.disabled = true;
    const email = form.email.value.trim();
    const password = form.password.value;
    if (setup) {
      const problem = await callTeam({ action: "setup", code: form.code.value, email, password });
      if (problem) return say(problem);
      history.replaceState(null, "", "#/upload");
    }
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error) say(error.message === "Invalid login credentials" ? "Wrong email or password." : error.message);
  });
}

async function factsOf(month) {
  if (factsByMonth.has(month)) return;
  const { data, error } = await db.rpc("month_facts", { p_month: `${month}-01` });
  if (error) throw error;
  factsByMonth.set(month, data);
}
async function openPosOf(month) {
  if (openPos.month === month) return openPos;
  const { data, error } = await db.rpc("month_open_pos", { p_month: `${month}-01` });
  if (error) throw error;
  return Object.assign(data, { month });
}
function forgetFigures() {
  factsByMonth = new Map();
  openPos = [];
}
async function loadData() {
  const { data, error } = await db.from("uploads")
    .select("id,month,file_name,line_count,po_units,supplied_units,uploaded_at")
    .order("uploaded_at", { ascending: false }).limit(1000);
  if (error) throw error;
  uploads = data;
  forgetFigures();
}

async function start() {
  window.loadStep = "checking the sign-in"; // shown by index.html if loading stops here
  const { data: { session } } = await db.auth.getSession();
  if (!session) return signInPage();
  window.loadStep = "loading the figures";
  try {
    const { data, error } = await db.from("members").select("role").eq("user_id", session.user.id).maybeSingle();
    if (error) throw error;
    if (!data) {
      app.innerHTML = '<div class="signin"><p class="message">This sign-in has no access to the panel. Ask an admin to add you.</p><button id="out">Sign out</button></div>';
      document.getElementById("out").addEventListener("click", () => db.auth.signOut());
      return;
    }
    role = data.role;
    await loadData();
    await render();
    if (tv.wanted()) tv.start();
  } catch (e) {
    showError(e);
  }
}

window.addEventListener("hashchange", async () => {
  if (role) return render();
  const { data: { session } } = await db.auth.getSession();
  if (!session) signInPage();
});
db.auth.onAuthStateChange((event) => {
  // Supabase asks that its own calls are not made inside this callback.
  if (event === "SIGNED_OUT") { role = null; facts = []; uploads = []; forgetFigures(); tv.stop(); setTimeout(signInPage, 0, false); }
  if (event === "SIGNED_IN" && !role) setTimeout(start, 0);
});
useNewestVersion();
start().catch(showError);
