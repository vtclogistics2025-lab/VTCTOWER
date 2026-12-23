// TV mode: one table at a time, as large as the screen allows, turning by itself. Long lists turn page by page.
import { TV_SECONDS, TARGET, WATCH } from "./config.js";
import { indiaTime } from "./figures.js";

// `card` picks one table of a page that has several, and `above` keeps the tables before it on screen too.
// `pages` limits how much of a long list is shown.
const SLIDES = [
  { name: "channels" },
  { name: "months", params: { rows: "channel" }, card: 1, above: true },
  { name: "months", params: { rows: "category" }, card: 1 },
  { name: "report" },
  { name: "report", card: 1 },
  { name: "report", card: 2 },
  { name: "accounts" },
  { name: "categories", pages: 2 },
  { name: "reasons" },
  { name: "open", pages: 2 },
];
const REASONS_SHOWN = 8; // styles.css hides the reason columns after these
const LARGEST = 1.8; // rem
const SMALLEST = 1; // below this a list is split into pages instead
const NARROWEST = 0.6; // for tables that are too wide

const root = document.documentElement;
const app = document.getElementById("app");
let show; // draws a page: show(name, params)
let refresh; // loads new figures, called once a round
let on = false;
let slide = 0;
let part = 0;
let parts = [];
let showPart = () => {}; // set by layout() for the table on screen
let timer = null;
let clock = null;
let bar = null;
let wakeLock = null;

export function setup(options) {
  ({ show, refresh } = options);
}
// Remembered for this tab, so a reload for a new version stays in TV mode. Opening the panel with ?tv starts it too.
if (new URLSearchParams(location.search).has("tv")) sessionStorage.setItem("tv", "1");
export const wanted = () => sessionStorage.getItem("tv") === "1";

export function start(startPage) {
  if (on) return;
  on = true;
  sessionStorage.setItem("tv", "1");
  root.classList.add("tv");
  fullScreen();
  keepAwake();
  bar = document.createElement("div");
  bar.className = "tvbar";
  bar.innerHTML = `<i></i><span class="keys"><b class="good">● ${TARGET}% and above</b><b class="watch">● ${WATCH} to ${TARGET}%</b><b class="bad">● Below ${WATCH}%</b></span>
    <button class="quiet">Exit TV mode</button><span class="place"></span><time></time>`;
  bar.querySelector("button").addEventListener("click", stop);
  document.body.appendChild(bar);
  const tell = () => {
    bar.querySelector("time").textContent = indiaTime(new Date(), { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  tell();
  clock = setInterval(tell, 5000);
  open(Math.max(0, SLIDES.findIndex((s) => s.name === startPage)));
}

export function stop() {
  if (!on) return;
  on = false;
  sessionStorage.removeItem("tv");
  clearTimeout(timer);
  clearInterval(clock);
  bar.remove();
  root.classList.remove("tv");
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  root.style.fontSize = "";
  if (isFull()) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
  if (new URLSearchParams(location.search).has("tv")) history.replaceState(null, "", location.pathname + location.hash);
  show(SLIDES[slide].name, SLIDES[slide].params);
}

async function open(index) {
  slide = (index + SLIDES.length) % SLIDES.length;
  part = 0;
  wait(); // set first, so a page that fails to load is still followed by the next one
  await show(SLIDES[slide].name, SLIDES[slide].params);
}
function wait() {
  clearTimeout(timer);
  timer = setTimeout(next, TV_SECONDS * 1000);
  const line = bar.querySelector("i");
  line.style.animation = "none";
  void line.offsetWidth; // restarts the animation
  line.style.animation = `tvtime ${TV_SECONDS}s linear forwards`;
}
async function next() {
  if (part + 1 < parts.length) {
    part++;
    showPart();
    return wait();
  }
  if (slide === SLIDES.length - 1) await refresh();
  if (on) open(slide + 1);
}

// Called after a page is drawn: keeps one table and fits it to the screen.
export function layout() {
  if (!on) return;
  root.style.fontSize = `${Math.min(innerHeight * 0.0225, innerWidth * 0.0127)}px`; // Full HD and 4K look the same
  parts = [];
  bar.querySelector(".place").textContent = `${slide + 1} / ${SLIDES.length}`;
  const cards = [...app.querySelectorAll(".card")].filter((c) => c.querySelector("table"));
  const at = SLIDES[slide].card ?? 0;
  const card = cards[at];
  if (!card) return;
  cards.forEach((c, i) => { c.hidden = SLIDES[slide].above ? i > at : i !== at; });
  card.classList.add("slide");
  const box = card.querySelector(".scroll");
  const table = card.querySelector("table");
  const rows = [...table.tBodies[0].rows].filter((r) => !r.classList.contains("total"));
  for (const r of rows) r.hidden = false;
  table.style.height = "";

  if (!card.querySelector(".count")) card.querySelector(".row").insertAdjacentHTML("beforeend", '<span class="count sub"></span>');
  let size = LARGEST;
  const apply = () => { table.style.fontSize = `${size}rem`; };
  const tall = () => table.offsetHeight > box.clientHeight;
  const wide = () => table.offsetWidth > box.clientWidth;
  apply();
  while ((tall() || wide()) && size > SMALLEST) { size -= 0.04; apply(); }
  while (wide() && size > NARROWEST) { size -= 0.04; apply(); }

  if (tall()) {
    const tallest = Math.max(...rows.map((r) => r.offsetHeight));
    const fixed = table.offsetHeight - rows.reduce((n, r) => n + r.offsetHeight, 0);
    const fit = Math.max(1, Math.floor((box.clientHeight - fixed) / tallest));
    // Even parts, unless only the start of the list is shown.
    const count = Math.ceil(rows.length / fit);
    const most = SLIDES[slide].pages ?? 9;
    const each = count > most ? fit : Math.ceil(rows.length / count);
    for (let i = 0; i < rows.length && parts.length < most; i += each) parts.push(rows.slice(i, i + each));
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

  function showCount() {
    const notes = [];
    if (parts[part].length < rows.length) {
      const from = rows.indexOf(parts[part][0]) + 1;
      notes.push(`Rows ${from} to ${from + parts[part].length - 1} of ${rows.length}`);
    }
    if (table.classList.contains("tight") && table.tHead.rows[0].cells.length > REASONS_SHOWN + 2) notes.push(`${REASONS_SHOWN} biggest reasons`);
    card.querySelector(".count").textContent = notes.join(" · ");
  }
  showPart = () => {
    const now = new Set(parts[part]);
    for (const r of rows) r.hidden = !now.has(r);
    table.style.height = `${box.clientHeight}px`;
    showCount();
  };
  showPart();
}

const isFull = () => Boolean(document.fullscreenElement ?? document.webkitFullscreenElement);
function fullScreen() {
  // Refused after a reload, until someone clicks. Older browsers return nothing instead of a promise.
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
document.addEventListener("click", (e) => {
  if (on && !isFull() && !e.target.closest("button")) fullScreen();
});
document.addEventListener("keydown", (e) => {
  if (!on) return;
  if (e.key === "Escape") stop();
  if (e.key === "ArrowRight") next();
  if (e.key === "ArrowLeft") open(slide - 1);
});
let pointer = null;
document.addEventListener("mousemove", () => {
  if (!on) return;
  root.classList.add("awake");
  clearTimeout(pointer);
  pointer = setTimeout(() => root.classList.remove("awake"), 4000);
});
