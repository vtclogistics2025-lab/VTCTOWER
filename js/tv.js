// TV view: the panel with large text, one table at a time, sized to the screen. Nothing moves by itself:
// the menu changes the page, and Next and Previous go through the tables and rows of a page.
import { TARGET, WATCH } from "./config.js";
import { indiaTime } from "./figures.js";

const REFRESH_MINUTES = 10;
const REASONS_SHOWN = 8; // styles.css hides the reason columns after these
const LARGEST = 1.8; // rem
const SMALLEST = 1; // below this a list is split into parts instead
const NARROWEST = 0.6; // for tables that are too wide

const root = document.documentElement;
const app = document.getElementById("app");
let draw; // draws the page in the address
let refresh; // loads new figures and draws them
let on = false;
let page = ""; // the page on screen
let table = 0; // which of its tables
let tables = 0;
let part = 0; // which rows of that table
let parts = [];
let showPart = () => {}; // set by layout() for the table on screen
let clock = null;
let refreshing = null;
let bar = null;
let wakeLock = null;

export function setup(options) {
  ({ draw, refresh } = options);
}
// Remembered for this tab, so a reload for a new version stays in the TV view. Opening the panel with ?tv starts it too.
if (new URLSearchParams(location.search).has("tv")) sessionStorage.setItem("tv", "1");
export const wanted = () => sessionStorage.getItem("tv") === "1";

export function start() {
  if (on) return;
  on = true;
  sessionStorage.setItem("tv", "1");
  root.classList.add("tv");
  keepAwake();
  bar = document.createElement("div");
  bar.className = "tvbar";
  bar.innerHTML = `<span class="keys"><b class="good">● ${TARGET}% and above</b><b class="watch">● ${WATCH} to ${TARGET}%</b><b class="bad">● Below ${WATCH}%</b></span>
    <time></time><button class="quiet" data-tv="exit">Normal view</button><span class="place"></span><button data-tv="back">◀ Previous</button><button data-tv="next">Next ▶</button>`;
  bar.querySelector("[data-tv=exit]").addEventListener("click", stop);
  bar.querySelector("[data-tv=back]").addEventListener("click", () => move(-1));
  bar.querySelector("[data-tv=next]").addEventListener("click", () => move(1));
  document.body.appendChild(bar);
  const tell = () => {
    bar.querySelector("time").textContent = indiaTime(new Date(), { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  tell();
  clock = setInterval(tell, 5000);
  refreshing = setInterval(refresh, REFRESH_MINUTES * 60000);
  page = "";
  layout();
}

export function stop() {
  if (!on) return;
  on = false;
  sessionStorage.removeItem("tv");
  clearInterval(clock);
  clearInterval(refreshing);
  bar.parentNode.removeChild(bar);
  root.classList.remove("tv");
  root.style.fontSize = "";
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  if (isFull()) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
  if (new URLSearchParams(location.search).has("tv")) history.replaceState(null, "", location.pathname + location.hash);
  draw();
}

function move(step) {
  if (part + step >= 0 && part + step < parts.length) {
    part += step;
    return showPart();
  }
  if (table + step < 0 || table + step >= tables) return;
  table += step;
  part = 0;
  layout();
}

// Called after a page is drawn: keeps one table and fits it to the screen.
export function layout() {
  if (!on) return;
  root.style.fontSize = `${Math.min(innerHeight * 0.0225, innerWidth * 0.0127)}px`; // Full HD and 4K look the same
  const name = location.hash.replace(/^#\/?/, "").split("?")[0];
  if (name !== page) {
    page = name;
    table = 0;
    part = 0;
  }
  parts = [];
  // The overview at the top of "All months" is short, so it stays above the table below it.
  const all = [...app.querySelectorAll(".card")].filter((c) => c.querySelector("table"));
  const cards = page === "months" ? all.slice(1) : all;
  tables = cards.length;
  table = Math.min(table, Math.max(0, tables - 1));
  const card = cards[table];
  showPlace();
  if (!card) return;
  for (const c of cards) {
    c.hidden = c !== card;
    c.classList.toggle("slide", c === card);
  }
  const box = card.querySelector(".scroll");
  const grid = card.querySelector("table");
  const rows = [...grid.tBodies[0].rows].filter((r) => !r.classList.contains("total"));
  for (const r of rows) r.hidden = false;
  grid.style.height = "";

  if (grid.classList.contains("tight") && grid.tHead.rows[0].cells.length > REASONS_SHOWN + 2 && !card.querySelector(".count")) {
    card.querySelector("h2").insertAdjacentHTML("beforeend", ` <span class="count sub">${REASONS_SHOWN} biggest reasons</span>`);
  }
  let size = LARGEST;
  const apply = () => { grid.style.fontSize = `${size}rem`; };
  const tall = () => grid.offsetHeight > box.clientHeight;
  const wide = () => grid.offsetWidth > box.clientWidth;
  apply();
  while ((tall() || wide()) && size > SMALLEST) { size -= 0.04; apply(); }
  while (wide() && size > NARROWEST) { size -= 0.04; apply(); }

  if (tall()) {
    const tallest = Math.max(...rows.map((r) => r.offsetHeight));
    const fixed = grid.offsetHeight - rows.reduce((n, r) => n + r.offsetHeight, 0);
    const fit = Math.max(1, Math.floor((box.clientHeight - fixed) / tallest));
    const count = Math.ceil(rows.length / fit);
    const each = Math.ceil(rows.length / count);
    for (let i = 0; i < rows.length; i += each) parts.push(rows.slice(i, i + each));
    // Each part has fewer rows, so the text can grow again. Every part gets the same size.
    const fits = () => parts.every((p) => {
      for (const r of rows) r.hidden = !p.includes(r);
      return !tall() && !wide();
    });
    while (size < LARGEST && fits()) { size += 0.04; apply(); }
    while (size > NARROWEST && !fits()) { size -= 0.04; apply(); }
  } else {
    parts = [rows];
  }
  part = Math.min(part, parts.length - 1);
  showPart = () => {
    const now = new Set(parts[part]);
    for (const r of rows) r.hidden = !now.has(r);
    grid.style.height = `${box.clientHeight}px`;
    showPlace(rows);
  };
  showPart();
}

function showPlace(rows = []) {
  const more = tables > 1 || parts.length > 1;
  const place = [];
  if (tables > 1) place.push(`Table ${table + 1} of ${tables}`);
  if (parts.length > 1) {
    const from = rows.indexOf(parts[part][0]) + 1;
    place.push(`Rows ${from} to ${from + parts[part].length - 1} of ${rows.length}`);
  }
  bar.querySelector(".place").textContent = place.join(" · ");
  const back = bar.querySelector("[data-tv=back]");
  const next = bar.querySelector("[data-tv=next]");
  back.hidden = next.hidden = !more;
  back.disabled = table === 0 && part === 0;
  next.disabled = table >= tables - 1 && part >= parts.length - 1;
}

const isFull = () => Boolean(document.fullscreenElement ?? document.webkitFullscreenElement);
export function fullScreen() {
  // Older browsers return nothing instead of a promise.
  (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root)?.catch(() => {});
}
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {
    // not allowed on this device: its own sleep setting applies
  }
}

// Older browsers have no gap in flex rows, so styles.css adds margins for them.
const probe = document.createElement("div");
probe.style.cssText = "display:flex;flex-direction:column;row-gap:1px;position:absolute";
probe.innerHTML = "<i></i><i></i>";
document.body.appendChild(probe);
if (probe.scrollHeight !== 1) root.classList.add("nogap");
document.body.removeChild(probe);

let resizing = null;
window.addEventListener("resize", () => {
  clearTimeout(resizing);
  resizing = setTimeout(layout, 200);
});
document.addEventListener("visibilitychange", () => { if (on && !document.hidden) keepAwake(); });
for (const name of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(name, () => { if (!isFull()) stop(); });

// Remotes without a pointer send arrow keys: left and right go through the menu, filters and buttons,
// up goes to the menu, down to the buttons, and OK presses. A focused filter keeps up and down for its own list.
document.addEventListener("keydown", (e) => {
  if (!on) return;
  if (e.key === "Escape") return stop();
  const now = document.activeElement;
  const stops = [...document.querySelectorAll("nav a, .filters select, .tvbar button")].filter((x) => x.offsetWidth && !x.disabled);
  const at = stops.indexOf(now);
  const code = e.keyCode; // old TV browsers name the keys differently
  let to = null;
  if (code === 37) to = stops[at < 0 ? 0 : Math.max(0, at - 1)];
  if (code === 39) to = stops[at < 0 ? 0 : Math.min(stops.length - 1, at + 1)];
  if (now.tagName !== "SELECT") {
    if (code === 38) to = app.querySelector("nav a[aria-current]");
    if (code === 40) to = [...bar.querySelectorAll("button")].reverse().find((x) => x.offsetWidth && !x.disabled);
  }
  if (!to) return;
  e.preventDefault();
  to.focus();
});
// Drawing a page replaces the menu, so the remote's place in it is put back.
export function keepFocus(drawPage) {
  const now = document.activeElement;
  const inMenu = on && app.contains(now) && now.tagName === "A";
  const filter = on && now.dataset ? now.dataset.param : null;
  drawPage();
  if (inMenu) app.querySelector("nav a[aria-current]")?.focus();
  if (filter) app.querySelector(`select[data-param="${filter}"]`)?.focus();
}
