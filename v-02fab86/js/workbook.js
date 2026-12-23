// Turns the monthly MR + E-com workbook into rows for the database. No page code here, so it can be tested in Node.

const REASONS = {
  "supply done": "Supply Done",
  "open po": "Open PO",
  "allocation issue": "Allocation Issue",
  "ao exclusive": "AO Exclusivity",
  "ao exclusivity": "AO Exclusivity",
  "conversion delay": "Conversion Delay",
  "dimnad spike": "Demand Spike",
  "demand spike": "Demand Spike",
  discountinue: "Discontinued SKU",
  discontinued: "Discontinued SKU",
  "discontinued sku": "Discontinued SKU",
  "forecast issue": "Forecasting Issue",
  "forecasting issue": "Forecasting Issue",
  "in active sku": "Inactive SKU",
  "inactive sku": "Inactive SKU",
  "in transit delay": "In-Transit Delay",
  "in-transit delay": "In-Transit Delay",
  "margin issue": "Margin Issue",
  "not showing in order pad": "SKU Not Available in Order Pad",
  oos: "Out of Stock at P&G",
  "store not received": "Stock Not Received at Store",
  "customer not received": "Stock Not Received at Store",
  "dimand spike": "Demand Spike",
};

// The first five are needed for the figures. The rest may be missing from a month's file.
const NEEDED = ["customer", "po_number", "po_qty", "supplied_qty", "reason"];
const COLUMNS = {
  customer: ["customer name", "customer"],
  po_number: ["po number", "po no", "po no."],
  po_qty: ["po qty", "po quantity"],
  supplied_qty: ["qty supplied", "supplied qty", "supply qty"],
  reason: ["remarks", "final remarks"],
  final_reason: ["final remarks"],
  branch: ["branch name"],
  po_line: ["polinenumber", "po line number"],
  po_date: ["po date"],
  expiry_date: ["po expiry date", "expiry date"],
  appointment_date: ["appoimant date", "appointment date"],
  category: ["category name"],
  category_alt: ["category"],
  brand: ["new master category"],
  sku: ["sub brand form"],
  pcode: ["pcode"],
  article_number: ["article number"],
  description: ["article description"],
  rate: ["rlp"],
};

// Used to suggest a name and channel for a customer the panel has not seen before.
const CUSTOMER_HINTS = [
  [/blink/i, "Blinkit", "Q-Com"],
  [/zepto|kiranakart/i, "Zepto", "Q-Com"],
  [/swiggy|instamart|scootsy/i, "Swiggy Instamart", "Q-Com"],
  [/big ?basket/i, "Big Basket B2B", "E-Com"],
  [/innovative/i, "Innovative Retail", "Q-Com"],
  [/brain ?bees|first ?cry/i, "First Cry", "Q-Com"],
  [/1 ?mg/i, "1mg", "E-Com"],
  [/city ?mall|cmunity/i, "Citymall", "E-Com"],
  [/nykaa/i, "Nykaa B2B", "E-Com"],
  [/flipkart/i, "Flipkart Supermart", "Q-Com"],
  [/amazon/i, "Amazon", "E-Com"],
  [/apollo/i, "Apollo", "MR"],
  [/reliance/i, "Reliance Retail", "MR"],
  [/hypermax|carrefour/i, "Hypermax (Carrefour)", "MR"],
  [/vishal|air ?plaza/i, "Vishal", "MR"],
  [/lulu/i, "Lulu Hypermarket", "MR"],
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const key = (v) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const text = (v) => {
  const s = String(v ?? "").replace(/[\u0000-\u001f\s]+/g, " ").trim();
  return s === "0" || s.startsWith("#") ? "" : s;
};
// The workbook writes these categories in two ways ("Skin care", "Skin Care").
const CATEGORIES = { "skin care": "Skin Care", "oral care": "Oral Care" };
const label = (v) => CATEGORIES[key(v)] ?? text(v);

// Returns null for anything that isn't a real date between 2000 and 2099, because the database would refuse it.
function isoDate(v) {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(v ?? "").trim());
  const time = typeof v === "number" ? (Math.floor(v) - 25569) * 86400000
    : m ? Date.UTC(m[3], m[2] - 1, m[1]) : NaN;
  if (!(time >= Date.UTC(2000, 0, 1) && time < Date.UTC(2100, 0, 1))) return null;
  const date = new Date(time);
  return m && date.getUTCDate() !== Number(m[1]) ? null : date.toISOString().slice(0, 10);
}
function wholeNumber(v) {
  const n = typeof v === "string" ? Number(v.replace(/,/g, "").trim() || NaN) : Number(v ?? NaN);
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.round(n) : null;
}

// "MR+ECOM Oct  .2026.xlsx" -> 2026-10. Without a year in the name, the year of the dates is used.
export function monthFromName(name, dataMonth) {
  const m = /(?:^|[^a-z])(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[^a-z0-9]*(20\d\d|\d\d(?!\d))?/i.exec(name);
  if (!m) return null;
  const year = m[2] ? (m[2].length === 2 ? `20${m[2]}` : m[2]) : dataMonth?.slice(0, 4);
  return year ? `${year}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0")}` : null;
}

function findTable(XLSX, bytes) {
  const names = XLSX.read(bytes, { bookSheets: true }).SheetNames;
  const rank = (n) => (key(n) === "po" ? 0 : /\bpo\b/i.test(n) ? 1 : 2);
  for (const name of [...names].sort((a, b) => rank(a) - rank(b))) {
    const sheet = XLSX.read(bytes, { sheets: [name], dense: true, cellHTML: false, cellText: false }).Sheets[name];
    const cells = sheet?.["!data"];
    if (!cells?.length || !sheet["!ref"]) continue;
    // Formatting can stretch a sheet to a million empty rows. Stop at the last row that has a value.
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    range.e.r = cells.length - 1; // also covers rows added below a range that Excel left out of date
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, range });
    const headerAt = rows.slice(0, 20).findIndex((r) => {
      const heads = r.map(key);
      return [COLUMNS.customer, COLUMNS.po_qty].every((options) => options.some((o) => heads.includes(o)));
    });
    if (headerAt >= 0) return { rows, headerAt, firstRow: range.s.r + 1 };
  }
  throw new Error("No sheet with the headings Customer Name and PO Qty was found.");
}

// Reads one month's file. A bad row never stops the file: it is repaired or left out, and listed in `notes`.
export function readWorkbook(XLSX, bytes, fileName = "") {
  const { rows, headerAt, firstRow } = findTable(XLSX, bytes);
  const modified = XLSX.read(bytes, { bookProps: true }).Props?.ModifiedDate;
  const heads = rows[headerAt].map(key);
  const at = {};
  for (const [field, options] of Object.entries(COLUMNS)) {
    at[field] = options.map((o) => heads.indexOf(o)).find((i) => i >= 0) ?? -1;
    if (at[field] < 0 && NEEDED.includes(field)) throw new Error(`The PO sheet has no "${options[0]}" column.`);
  }
  const data = rows.slice(headerAt + 1);
  const get = (r, field) => (at[field] < 0 ? null : r[at[field]]);

  const customerOfPo = new Map();
  for (const r of data) {
    const po = text(get(r, "po_number"));
    const customer = text(get(r, "customer"));
    if (po && customer) customerOfPo.set(po, customer);
  }

  const lines = [];
  const notes = [];
  const seen = new Map();
  const reasonNames = new Map();
  const months = {};
  data.forEach((r, i) => {
    const row = firstRow + headerAt + 1 + i;
    const skipped = (why) => notes.push({ row, skipped: true, text: why });
    const fixed = (what) => notes.push({ row, skipped: false, text: what });

    let po_number = text(get(r, "po_number"));
    let customer = text(get(r, "customer"));
    const article_number = text(get(r, "article_number"));
    const pcode = text(get(r, "pcode"));
    const sku = text(get(r, "sku"));
    const po_qty = wholeNumber(get(r, "po_qty"));
    if (!po_number && !customer && !article_number && !sku) {
      if (po_qty) skipped(`Left out: only a quantity (${po_qty}), so it looks like a total`);
      return;
    }
    if (po_qty == null) return skipped("Left out: PO Qty is missing or not a number");
    if (!customer) {
      customer = customerOfPo.get(po_number) ?? "";
      if (!customer) return skipped(`Left out: no customer name (${po_qty} units)`);
      fixed(`Customer was empty, taken from the same PO: ${customer}`);
    }
    if (!po_number) {
      po_number = "No PO number";
      fixed(`PO number is empty, counted for ${customer} (${po_qty} units)`);
    }
    if (!article_number && at.article_number >= 0) fixed(`Article number is empty, counted as ${sku || pcode || "unknown product"}`);

    let supplied_qty = wholeNumber(get(r, "supplied_qty"));
    if (supplied_qty == null) {
      supplied_qty = 0;
      fixed("Qty Supplied is empty or not a number, counted as 0");
    }
    const rawReason = text(get(r, "reason"));
    // Remarks is the finer list. Where it holds a one-off text such as "Fire issue", Final Remarks says which reason it belongs to.
    let reason = REASONS[key(rawReason)] ?? REASONS[key(get(r, "final_reason"))];
    if (!reason && rawReason) {
      if (!reasonNames.has(key(rawReason))) reasonNames.set(key(rawReason), rawReason);
      reason = reasonNames.get(key(rawReason));
    }
    if (!reason) {
      reason = supplied_qty >= po_qty ? "Supply Done" : "Reason not given";
      fixed(`Remarks is empty, counted as "${reason}"`);
    }

    // Copies are counted, because the workbook's own totals count them too.
    const copy = [customer, po_number, article_number, pcode, sku, key(get(r, "po_line")), po_qty, supplied_qty, reason].join("|");
    if (seen.has(copy)) fixed(`Same as row ${seen.get(copy)} (PO ${po_number}, ${po_qty} units). Counted, as in Excel. Delete it there if it is a mistake`);
    else seen.set(copy, row);

    const appointment_date = isoDate(get(r, "appointment_date"));
    if (appointment_date) months[appointment_date.slice(0, 7)] = (months[appointment_date.slice(0, 7)] ?? 0) + 1;
    const rate = Number(get(r, "rate") ?? NaN);
    lines.push({
      customer, branch: text(get(r, "branch")), po_number,
      po_date: isoDate(get(r, "po_date")), expiry_date: isoDate(get(r, "expiry_date")), appointment_date,
      category: label(get(r, "category")) || label(get(r, "category_alt")), brand: label(get(r, "brand")),
      sku, pcode, article_number, description: text(get(r, "description")),
      po_qty, supplied_qty, rate: Number.isFinite(rate) && Math.abs(rate) < 1e9 ? Math.round(rate * 100) / 100 : null, reason,
    });
  });
  if (!lines.length) throw new Error("The PO sheet has headings but no PO lines.");

  const dataMonth = Object.entries(months).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const nameMonth = monthFromName(fileName, dataMonth);
  return {
    lines, notes, dataMonth, month: nameMonth ?? dataMonth,
    savedInExcel: modified ? new Date(modified).toISOString() : null,
    customers: [...new Set(lines.map((l) => l.customer))],
  };
}

// Finds a customer the panel already knows (ignoring capitals and punctuation), or suggests a name and channel.
export function matchCustomer(name, known) {
  const plain = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
  const same = known.find((c) => plain(c.name) === plain(name));
  if (same) return { ...same, known: true };
  const hint = CUSTOMER_HINTS.find(([pattern]) => pattern.test(name));
  if (!hint) return { name, display_name: name, channel: "MR", known: false, unsure: true };
  const saved = known.find((c) => c.display_name === hint[1]);
  return { name, display_name: hint[1], channel: saved?.channel ?? hint[2], known: false, unsure: false };
}

// Lists every customer, PO, product and reason once, and turns each line into six numbers.
// `customers` maps a name in the file to its {name, display_name, channel}.
export function pack(lines, customers) {
  const list = () => {
    const at = new Map();
    const values = [];
    return { values, add(id, value) {
      if (!at.has(id)) { at.set(id, values.length); values.push(value); }
      return at.get(id);
    } };
  };
  const c = list(), p = list(), o = list(), r = list();
  const latest = (a, b) => (!a || (b && b > a) ? b : a);
  const packed = lines.map((l) => {
    const who = customers.get(l.customer);
    const customer = c.add(who.name, [who.name, who.display_name, who.channel]);
    const product = p.add(
      JSON.stringify([l.article_number, l.pcode, l.sku, l.category, l.brand]),
      [l.article_number, l.pcode, l.sku, l.category, l.brand, l.description]);
    const po = o.add(`${customer}|${l.po_number}`, [l.po_number, customer, l.branch, l.po_date, l.expiry_date, l.appointment_date]);
    const saved = o.values[po];
    saved[4] = latest(saved[4], l.expiry_date);
    saved[5] = latest(saved[5], l.appointment_date);
    return [po, product, r.add(l.reason, l.reason), l.po_qty, l.supplied_qty, l.rate];
  });
  return { customers: c.values, reasons: r.values, products: p.values, pos: o.values, lines: packed };
}
