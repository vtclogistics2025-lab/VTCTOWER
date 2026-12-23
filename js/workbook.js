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
};

const COLUMNS = {
  customer: ["customer name"],
  branch: ["branch name"],
  po_number: ["po number"],
  po_date: ["po date"],
  expiry_date: ["po expiry date"],
  appointment_date: ["appoimant date", "appointment date"],
  category: ["category name"],
  category_alt: ["category"],
  brand: ["new master category"],
  sku: ["sub brand form"],
  pcode: ["pcode"],
  article_number: ["article number"],
  description: ["article description"],
  po_qty: ["po qty"],
  supplied_qty: ["qty supplied"],
  rate: ["rlp"],
  reason: ["remarks"],
};

const key = (v) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const text = (v) => {
  const s = String(v ?? "").trim();
  return s === "" || s === "0" || s.startsWith("#") ? null : s;
};
// "Skin care" and "Skin Care" are the same category in the workbook.
const label = (v) => (text(v)?.toLowerCase() === "skin care" ? "Skin Care" : text(v));

function isoDate(v) {
  if (typeof v === "number" && v > 0) {
    return new Date(Math.round((Math.floor(v) - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(String(v ?? "").trim());
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

export function readWorkbook(XLSX, bytes) {
  const book = XLSX.read(bytes, { sheets: ["PO"], cellHTML: false, cellText: false });
  const sheet = book.Sheets.PO;
  if (!sheet) throw new Error('This file has no sheet named "PO".');
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });

  const headerAt = rows.slice(0, 20).findIndex((r) => {
    const names = r.map(key);
    return names.includes("customer name") && names.includes("po qty");
  });
  if (headerAt < 0) throw new Error('Could not find the heading row in the "PO" sheet.');
  const names = rows[headerAt].map(key);
  const at = {};
  for (const [field, options] of Object.entries(COLUMNS)) {
    at[field] = names.findIndex((n) => options.includes(n));
    if (at[field] < 0 && field !== "category_alt") {
      throw new Error(`The "PO" sheet has no "${options.at(-1)}" column.`);
    }
  }

  const lines = [];
  const problems = [];
  const seen = new Set();
  const months = {};
  rows.slice(headerAt + 1).forEach((r, i) => {
    const row = headerAt + 2 + i;
    const get = (f) => (at[f] < 0 ? null : r[at[f]]);
    const po_number = text(get("po_number"));
    const customer = text(get("customer"));
    if (!po_number && !customer) return;

    const po_qty = Number(get("po_qty") ?? NaN);
    const supplied_qty = Number(get("supplied_qty") ?? NaN);
    const article_number = text(get("article_number"));
    if (!po_number || !customer || !article_number) {
      return problems.push(`Row ${row}: customer, PO number or article number is missing`);
    }
    if (!Number.isInteger(po_qty) || !Number.isInteger(supplied_qty) || po_qty < 0 || supplied_qty < 0) {
      return problems.push(`Row ${row}: PO Qty or Qty Supplied is not a whole number`);
    }
    const id = `${po_number}|${article_number}`;
    if (seen.has(id)) return problems.push(`Row ${row}: PO ${po_number} repeats article ${article_number}`);
    seen.add(id);

    const rawReason = text(get("reason"));
    if (!rawReason) return problems.push(`Row ${row}: Remarks is empty`);
    const appointment_date = isoDate(get("appointment_date"));
    if (appointment_date) months[appointment_date.slice(0, 7)] = (months[appointment_date.slice(0, 7)] ?? 0) + 1;
    lines.push({
      customer,
      branch: text(get("branch")),
      po_number,
      po_date: isoDate(get("po_date")),
      expiry_date: isoDate(get("expiry_date")),
      appointment_date,
      category: label(get("category")) ?? label(get("category_alt")),
      brand: label(get("brand")),
      sku: text(get("sku")),
      pcode: text(get("pcode")),
      article_number,
      description: text(get("description")),
      po_qty,
      supplied_qty,
      rate: Number.isFinite(Number(get("rate"))) ? Number(get("rate")) : null,
      reason: REASONS[key(rawReason)] ?? rawReason,
    });
  });

  const month = Object.entries(months).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { lines, problems, month, customers: [...new Set(lines.map((l) => l.customer))] };
}
