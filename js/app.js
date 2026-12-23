import { SUPABASE_URL, SUPABASE_KEY, TV_SECONDS, TARGET, WATCH } from "./config.js";
import * as fig from "./figures.js";
import { readWorkbook } from "./workbook.js";

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");

const PAGES = {
  channels: { title: "Channel wise MR & E-com SAMBC %", nav: "Channels", draw: channelsPage },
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
let facts = [];
let openPos = [];
let uploads = [];
let tvTimer = null;

// ---------- small helpers ----------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (n) => Number(n).toLocaleString("en-IN");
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

async function skusPage({ month, category, brand, customer }) {
  const { data, error } = await db.rpc("sku_list", {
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

function uploadPage() {
  return `
    <div class="card">
      <div class="row"><h2>Upload the monthly workbook</h2></div>
      <form class="stack" id="upload">
        <label>Excel file with a "PO" sheet <input type="file" name="file" accept=".xlsx,.xlsb,.xlsm" required></label>
        <div id="preview"></div>
        <p class="message" role="status"></p>
      </form>
    </div>
    <div class="card">
      <div class="row"><h2>Upload record</h2></div>
      <div class="scroll"><table><thead><tr><th>Month</th><th>File</th><th class="n">PO lines</th><th class="n">PO units</th><th class="n">Supplied</th><th>Uploaded</th></tr></thead><tbody>
        ${uploads.map((u) => `<tr><td>${monthName(u.month.slice(0, 7))}</td><td>${esc(u.file_name)}</td><td class="n">${num(u.line_count)}</td><td class="n">${num(u.po_units)}</td><td class="n">${num(u.supplied_units)}</td><td>${new Date(u.uploaded_at).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" })}</td></tr>`).join("") || emptyRow(6, "Nothing uploaded yet.")}
      </tbody></table></div>
    </div>`;
}

function wireUpload() {
  const form = document.getElementById("upload");
  const preview = document.getElementById("preview");
  const message = form.querySelector(".message");
  const say = (text, ok = false) => { message.textContent = text; message.classList.toggle("ok", ok); };
  let parsed = null;

  form.file.addEventListener("change", async () => {
    preview.innerHTML = "";
    parsed = null;
    const file = form.file.files[0];
    if (!file) return;
    say("Reading the file…", true);
    try {
      if (!window.XLSX) await loadScript("vendor/xlsx-0.20.3.min.js");
      const book = readWorkbook(window.XLSX, await file.arrayBuffer());
      const { data: known, error } = await db.from("customers").select("name");
      if (error) throw error;
      const names = new Set(known.map((c) => c.name));
      const fresh = book.customers.filter((c) => !names.has(c));
      parsed = { ...book, fresh, fileName: file.name };
      say("");
      if (book.problems.length) {
        preview.innerHTML = `<p class="message">Fix these in Excel and choose the file again:</p><ul class="summary">${book.problems.slice(0, 15).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>${book.problems.length > 15 ? `<p class="sub">and ${book.problems.length - 15} more</p>` : ""}`;
        return;
      }
      const t = book.lines.reduce((a, l) => ({ po: a.po + l.po_qty, supplied: a.supplied + l.supplied_qty }), { po: 0, supplied: 0 });
      preview.innerHTML = `
        <p>${num(book.lines.length)} PO lines, ${num(t.po)} units ordered, ${num(t.supplied)} supplied.</p>
        <label>Save as month <input type="month" name="month" value="${book.month ?? ""}" required></label>
        ${fresh.map((c, i) => `<label>New customer "${esc(c)}": which channel? <select name="new${i}" required><option value="">Choose</option><option>MR</option><option>Q-Com</option><option>E-Com</option></select></label>`).join("")}
        <p class="sub" id="replace"></p><button>Save to database</button>`;
      const warn = () => {
        document.getElementById("replace").textContent = monthsLoaded().includes(form.month.value)
          ? `This replaces the figures already saved for ${monthName(form.month.value)}.` : "";
      };
      form.month.addEventListener("change", warn);
      warn();
    } catch (e) {
      say(e.message);
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!parsed || parsed.problems.length) return;
    const button = form.querySelector("button");
    const month = form.month.value;
    button.disabled = true;
    say("Saving…", true);
    const body = {
      p_month: `${month}-01`,
      p_file_name: parsed.fileName,
      p_customers: parsed.fresh.map((c, i) => ({ name: c, display_name: c, channel: form[`new${i}`].value })),
      p_lines: parsed.lines,
    };
    // The file is about 2 MB, and a stalled connection gives no error. Saving replaces the whole month
    // in one step, so sending it a second time is safe.
    const stalled = (e) => /abort|timed? ?out|fetch/i.test(e?.message ?? "");
    const save = (seconds) => db.rpc("replace_month", body).abortSignal(AbortSignal.timeout(seconds * 1000));
    let { error } = await save(30);
    if (stalled(error)) {
      say("The connection stalled. Trying again…", true);
      ({ error } = await save(60));
    }
    if (error) {
      button.disabled = false;
      return say(stalled(error)
        ? "The save did not finish. Check the connection and press Save again."
        : `Not saved: ${error.message}`);
    }
    await loadData();
    location.hash = link("channels", { month });
  });
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load the Excel reader. Check the connection."));
    document.head.append(s);
  });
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
    if (openPos.month !== params.month) {
      const { data, error } = await db.rpc("open_pos", { p_month: `${params.month}-01` });
      if (error) return showError(error);
      openPos = Object.assign(data, { month: params.month });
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
  app.innerHTML = `
    <header class="top"><div><h1>${esc(page.title)}</h1><div class="sub">VTC DADRI CONTROL TOWER</div></div>
      ${upload ? `<div><span class="live">● LIVE OPERATION STATUS | ${monthName(params.month).toUpperCase()}</span><div class="sub">Updated ${new Date(upload.uploaded_at).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" })}</div></div>` : ""}</header>
    <nav aria-label="Pages">${Object.entries(tabs).map(([k, p]) => `<a href="${link(k, k in PAGES ? { month: params.month } : {})}" ${k === name ? 'aria-current="page"' : ""}>${p.nav}</a>`).join("")}<span class="gap"></span><button class="quiet" id="tv">TV mode</button><button class="quiet" id="signout">Sign out</button></nav>
    ${isData && params.month ? ticker(params.month) : ""}
    <main>${body}</main>
    ${upload ? `<footer>SAMBC % and CFR % are units supplied ÷ PO units, without open POs. Source: ${esc(upload.file_name)}.</footer>` : ""}`;

  document.getElementById("tv").addEventListener("click", startTv);
  document.getElementById("signout").addEventListener("click", () => db.auth.signOut());
  for (const select of app.querySelectorAll("select[data-param]")) {
    select.addEventListener("change", () => {
      const next = { ...params, [select.dataset.param]: select.value };
      if (select.dataset.param === "category") delete next.brand;
      location.hash = link(name, next);
    });
  }
  for (const tr of app.querySelectorAll("tr[data-go]")) {
    tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = tr.dataset.go; });
  }
  if (name === "upload") wireUpload();
  if (name === "team") wireTeam();
}

function showError(e) {
  console.error(e);
  app.innerHTML = `<div class="signin"><p class="message">Could not load the figures: ${esc(e.message)}</p><button id="retry">Try again</button></div>`;
  document.getElementById("retry").addEventListener("click", start);
}

// TV mode turns the pages by itself, scrolls long lists and reloads the figures on each round.
function startTv() {
  document.body.classList.add("tv");
  document.documentElement.requestFullscreen?.().catch(() => {});
  const order = ["channels", "accounts", "categories", "reasons", "open"];
  let i = Math.max(0, order.indexOf(route().name));
  let ticks = 0;
  const go = () => { location.hash = link(order[i]); };
  go();
  tvTimer = setInterval(async () => {
    ticks++;
    const list = app.querySelector(".scroll");
    if (list && ticks > 4) list.scrollTop += (list.scrollHeight - list.clientHeight) / (TV_SECONDS - 7);
    if (ticks < TV_SECONDS) return;
    ticks = 0;
    i = (i + 1) % order.length;
    if (i === 0) await loadData().catch(console.error); // keep showing the last figures if the network drops
    go();
  }, 1000);
}
function stopTv() {
  if (!tvTimer) return;
  clearInterval(tvTimer);
  tvTimer = null;
  document.body.classList.remove("tv");
  if (document.fullscreenElement) document.exitFullscreen();
}
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) stopTv(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") stopTv(); });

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

async function loadData() {
  const [f, u] = await Promise.all([
    db.rpc("fill_facts"),
    db.from("uploads").select("*").order("uploaded_at", { ascending: false }).limit(200),
  ]);
  if (f.error) throw f.error;
  if (u.error) throw u.error;
  facts = f.data;
  uploads = u.data;
  openPos = [];
}

async function start() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) return signInPage();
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
  if (event === "SIGNED_OUT") { role = null; facts = []; uploads = []; openPos = []; stopTv(); setTimeout(signInPage, 0, false); }
  if (event === "SIGNED_IN" && !role) setTimeout(start, 0);
});
start();
