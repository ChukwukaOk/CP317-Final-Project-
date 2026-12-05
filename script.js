"use strict";

/* =====================================================================
   DATA LAYER (Sprint 2)
   Sprint 1 kept everything in this browser's localStorage. Data now lives
   in the SkyLine server's database and is read through the /api routes.
   The pages still call Flights, Bookings and Auth exactly as before: those
   objects read from a local copy (cache) that Store.load() refreshes from
   the server before each page is drawn, and every change goes to the
   server first.
   ===================================================================== */

const { SEAT_FEE, MAX_SEATS, AIRPORTS, seatLabels, rowOf, todayISO, departed, seatsLeft } = window.Shared;

const POPULAR = [
  { code: "YVR", bg: "linear-gradient(160deg,#6A4BF0,#3A1E9E)" },
  { code: "YUL", bg: "linear-gradient(160deg,#D0479E,#6A2290)" },
  { code: "YYC", bg: "linear-gradient(160deg,#2F7BE0,#1F2A8C)" },
  { code: "YHZ", bg: "linear-gradient(160deg,#7B4DE8,#4A2A9E)" },
  { code: "YOW", bg: "linear-gradient(160deg,#B23FC9,#4E1E86)" }
];

const OFFLINE = "Can’t reach the SkyLine server. Make sure it’s running (npm start) and open http://localhost:3000.";

// Calls the server and always resolves to { status, data } so pages can
// show the server's own error message.
async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method, credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    return { status: 0, data: { error: OFFLINE } };
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (res.status === 401 && url !== "/api/login") cache.me = null;   // session expired
  return { status: res.status, data };
}

const cache = { me: null, flights: [], bookings: [], users: [] };

const Store = {
  async load() {
    const me = await api("GET", "/api/me");
    if (me.status === 0) throw new Error(OFFLINE);
    cache.me = me.data.user || null;
    if (!cache.me) { cache.flights = []; cache.bookings = []; cache.users = []; return; }
    const [flights, bookings, users] = await Promise.all([
      api("GET", "/api/flights"),
      api("GET", "/api/bookings"),
      cache.me.role === "staff" ? api("GET", "/api/users") : Promise.resolve({ data: { users: [] } })
    ]);
    cache.flights = flights.data.flights || [];
    cache.bookings = bookings.data.bookings || [];
    cache.users = users.data.users || [];
  }
};

const Flights = {
  all() { return cache.flights; },
  find(id) { return cache.flights.find(f => f.id === id) || null; },
  upcoming() { return sortFlights(this.all().filter(f => !departed(f))); },
  search(origin, destination, date) {
    return sortFlights(this.all().filter(f => f.origin === origin && f.destination === destination && f.date === date));
  },
  route(origin, destination) {
    return sortFlights(this.all().filter(f => f.origin === origin && f.destination === destination && !departed(f)));
  },
  async add(f) { return api("POST", "/api/flights", f); },
  async update(id, changes) { return api("PUT", `/api/flights/${encodeURIComponent(id)}`, changes); },
  async reset() { return api("POST", "/api/admin/reset"); }
};

/* ---------- Bookings (BOOK-1, BOOK-2, BOOK-3) ---------- */
const Bookings = {
  // The server only sends a traveler their own bookings (staff get all).
  all() { return cache.bookings; },
  find(ref) { return cache.bookings.find(b => b.ref === ref) || null; },
  forUser(email) { return this.all().filter(b => b.email === email); },
  confirmedForFlight(id) { return this.all().filter(b => b.flightId === id && b.status === "Confirmed"); },
  // The server re-checks seat availability and saves the booking in one
  // database transaction.
  async create(flightId, passengers) {
    const r = await api("POST", "/api/bookings", { flightId, passengers });
    return r.status === 201 ? { booking: r.data.booking } : { error: r.data.error || "The booking couldn’t be saved. Try again.", clash: r.data.clash };
  },
  async cancel(ref) {
    const r = await api("POST", `/api/bookings/${encodeURIComponent(ref)}/cancel`);
    return r.status === 200 ? r.data : { error: r.data.error || "The booking couldn’t be cancelled. Try again." };
  }
};

/* ---------- Auth (AUTH-1) ----------
   Passwords are hashed and checked on the server. The browser only holds
   an HttpOnly session cookie, which page scripts can't read. */
const Auth = {
  users() { return cache.users; },
  current() { return cache.me; },
  async signIn(email, password) {
    const r = await api("POST", "/api/login", { email, password });
    if (r.status === 200) { cache.me = r.data.user; return { user: r.data.user }; }
    return { error: r.data.error || "Incorrect email or password." };
  },
  async register(name, email, password) {
    const r = await api("POST", "/api/register", { name, email, password });
    if (r.status === 201) { cache.me = r.data.user; return { user: r.data.user }; }
    return { errors: r.data.errors || [{ message: r.data.error || "The account couldn’t be created. Try again." }] };
  },
  async signOut() { await api("POST", "/api/logout"); cache.me = null; }
};

/* =====================================================================
   LOGIC HELPERS
   ===================================================================== */
function toMin(t) { const [h, m] = t.split(":").map(Number); return h * 60 + m; }
function sortFlights(list) { return [...list].sort((a, b) => (a.date + a.depart).localeCompare(b.date + b.depart)); }
function city(code) { return AIRPORTS[code].city; }
function durationMin(f) {
  const dep = toMin(f.depart) - AIRPORTS[f.origin].offset * 60, arr = toMin(f.arrive) - AIRPORTS[f.destination].offset * 60;
  return ((arr - dep) % 1440 + 1440) % 1440;
}
function arrivesNextDay(f) {
  return toMin(f.depart) + durationMin(f) + (AIRPORTS[f.destination].offset - AIRPORTS[f.origin].offset) * 60 >= 1440;
}
function fmtDuration(m) { return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; }
function fmtDate(iso) { return new Date(iso + "T00:00").toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", year: "numeric" }); }
function fmtShort(iso) { return new Date(iso + "T00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }); }
const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function validateSearch(origin, destination, date) {
  if (!origin) return { field: "s-origin", message: "Choose a departure airport." };
  if (!destination) return { field: "s-dest", message: "Choose a destination airport." };
  if (!date) return { field: "s-date", message: "Choose a departure date." };
  if (origin === destination) return { field: "s-dest", message: "Departure and destination airports must be different." };
  if (date < todayISO()) return { field: "s-date", message: "Departure date can’t be in the past. Choose today or a later date." };
  return null;
}

// Same rules the server applies (shared.js), checked here first so the
// form can point at the field to fix without a round trip.
function validateFlight(d, existing) { return Shared.validateFlight(d, existing, !existing && !!Flights.find(d.id)); }

/* =====================================================================
   INTERFACE
   ===================================================================== */
const $ = id => document.getElementById(id);
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

function fieldBox(id) { return $(id).closest(".field"); }
function showErrors(box, errors) {
  box.innerHTML = errors.length === 1 ? esc(errors[0].message) : `<ul>${errors.map(e => `<li>${esc(e.message)}</li>`).join("")}</ul>`;
  box.hidden = false;
  errors.forEach(e => { if (!e.field) return; $(e.field).setAttribute("aria-invalid", "true"); fieldBox(e.field)?.classList.add("is-invalid"); });
  if (errors[0].field) $(errors[0].field).focus();
}
function clearErrors(box, scope) {
  box.hidden = true;
  scope.querySelectorAll("[aria-invalid]").forEach(el => el.removeAttribute("aria-invalid"));
  scope.querySelectorAll(".is-invalid").forEach(el => el.classList.remove("is-invalid"));
}

function askConfirm({ title, body, yes = "Confirm", no = "Go back", danger = false }) {
  const d = $("confirmDialog");
  $("confirmTitle").textContent = title;
  $("confirmBody").innerHTML = body;
  $("confirmYes").textContent = yes;
  $("confirmYes").className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
  $("confirmNo").textContent = no;
  return new Promise(resolve => {
    const done = v => { d.close(); $("confirmYes").onclick = $("confirmNo").onclick = null; d.onclose = null; resolve(v); };
    $("confirmYes").onclick = () => done(true);
    $("confirmNo").onclick = () => done(false);
    d.onclose = () => resolve(false);
    d.showModal();
    $("confirmNo").focus();
  });
}

/* ---------- Routing ---------- */
const VIEWS = ["login", "register", "flights", "explore", "details", "seats", "trips", "booking", "admin"];
const ADMIN_TABS = ["flights", "bookings", "reports", "users"];
const PUBLIC = ["login", "register"];
let pendingHash = null;

function showView(view, navKey, title) {
  VIEWS.forEach(v => { $("view-" + v).hidden = v !== view; });
  document.querySelectorAll("[data-nav]").forEach(a => {
    if (a.dataset.nav === navKey) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.title = `${title} – SkyLine`;
  const user = Auth.current();
  $("menuName").textContent = user ? user.name : "";
  $("menuEmail").textContent = user ? user.email : "";
  $("menuAdmin").hidden = !user || user.role !== "staff";
}
function setHash(name) { history.replaceState(null, "", "#" + name); }
function go(name) { if (location.hash === "#" + name) route(); else location.hash = name; }

// Every page checks access here, including pages opened by typing the
// address. The server checks again on every API call.
let routeSeq = 0;
async function route() {
  closeMenu();
  const seq = ++routeSeq;
  try { await Store.load(); }
  catch (e) { showOffline(); return; }
  if (seq !== routeSeq) return;   // a newer navigation started while loading
  draw();
}
function showOffline() {
  VIEWS.forEach(v => { $("view-" + v).hidden = v !== "login"; });
  $("si-error").textContent = OFFLINE;
  $("si-error").hidden = false;
}
function draw() {
  let name = location.hash.slice(1);
  const user = Auth.current();

  if (!user) {
    if (!PUBLIC.includes(name)) { if (name) pendingHash = name; setHash("login"); name = "login"; }
    showView(name, null, name === "login" ? "Sign in" : "Create account");
    window.scrollTo(0, 0);
    return;
  }
  if (!name || PUBLIC.includes(name)) { setHash(user.role === "staff" ? "admin-flights" : "flights"); return draw(); }

  window.scrollTo(0, 0);
  if (name.startsWith("admin-")) {
    const tab = name.slice(6);
    if (user.role !== "staff") { toast("Only airline staff can open SkyLine Admin."); setHash("flights"); return draw(); }
    if (!ADMIN_TABS.includes(tab)) { setHash("admin-flights"); return draw(); }
    showView("admin", null, "SkyLine Admin");
    return renderAdmin(tab);
  }
  if (name === "flights" || name === "deals") {
    showView("flights", name, name === "deals" ? "Deals" : "Flights");
    renderHome();
    if (name === "deals") $("popular").scrollIntoView({ behavior: "smooth" });
    return;
  }
  if (name === "explore") { showView("explore", "explore", "Explore"); return renderExplore(); }
  if (name === "trips") { showView("trips", "trips", "My bookings"); return renderTrips(); }
  if (name.startsWith("flight-") || name.startsWith("seats-")) {
    const isSeats = name.startsWith("seats-");
    const f = Flights.find(name.slice(isSeats ? 6 : 7));
    if (!f) { toast("That flight doesn’t exist."); setHash("flights"); return draw(); }
    if (isSeats) {
      if (departed(f)) { toast("This flight has already departed."); setHash("flight-" + f.id); return draw(); }
      if (seatsLeft(f) === 0) { toast("This flight is fully booked."); setHash("flight-" + f.id); return draw(); }
      showView("seats", "flights", "Choose your seats");
      return renderSeats(f);
    }
    showView("details", "flights", `${f.id} details`);
    return renderDetails(f);
  }
  if (name.startsWith("booking-")) {
    const b = Bookings.find(name.slice(8));
    // A traveler can only open their own reservation, even with a typed reference.
    if (!b || b.email !== user.email) { toast("You can only view your own bookings."); setHash("trips"); return draw(); }
    showView("booking", "trips", `Booking ${b.ref}`);
    return renderBooking(b);
  }
  setHash("flights");
  draw();
}

/* ---------- Header menu ---------- */
function closeMenu() { $("userMenu").hidden = true; $("userBtn").setAttribute("aria-expanded", "false"); }
$("userBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!Auth.current()) return go("login");
  const open = $("userMenu").hidden;
  $("userMenu").hidden = !open;
  $("userBtn").setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) closeMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
$("navSearch").addEventListener("click", () => setTimeout(() => $("s-origin")?.focus(), 50));

/* ---------- Sign in / register / sign out ---------- */
$("signinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget, box = $("si-error");
  clearErrors(box, form);
  const email = $("si-email").value.trim().toLowerCase(), password = $("si-password").value;
  if (!email) return showErrors(box, [{ field: "si-email", message: "Enter your email." }]);
  if (!password) return showErrors(box, [{ field: "si-password", message: "Enter your password." }]);
  const btn = form.querySelector("[type=submit]");
  btn.disabled = true;
  const { user, error } = await Auth.signIn(email, password);
  btn.disabled = false;
  if (!user) {
    $("si-password").value = "";
    return showErrors(box, [{ field: "si-password", message: error }]);
  }
  form.reset();
  const next = pendingHash && !(pendingHash.startsWith("admin-") && user.role !== "staff") ? pendingHash : (user.role === "staff" ? "admin-flights" : "flights");
  pendingHash = null;
  go(next);
});

$("registerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget, box = $("rg-error");
  clearErrors(box, form);
  const name = $("rg-name").value.trim(), email = $("rg-email").value.trim().toLowerCase();
  const password = $("rg-password").value, confirm = $("rg-confirm").value;
  const errors = [];
  if (!name) errors.push({ field: "rg-name", message: "Enter your full name." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push({ field: "rg-email", message: "Enter a valid email, like name@example.com." });
  if (password.length < 6) errors.push({ field: "rg-password", message: "Password must be at least 6 characters." });
  else if (password !== confirm) errors.push({ field: "rg-confirm", message: "Passwords don’t match." });
  if (errors.length) return showErrors(box, errors);
  const btn = form.querySelector("[type=submit]");
  btn.disabled = true;
  // The server re-checks everything, including whether the email is taken.
  const res = await Auth.register(name, email, password);
  btn.disabled = false;
  if (!res.user) return showErrors(box, res.errors);
  const user = res.user;
  form.reset();
  toast(`Account created. Welcome, ${user.name}.`);
  go("flights");
});

$("signOut").addEventListener("click", async () => {
  await Auth.signOut();
  lastSearch = null; seatState = null;
  $("searchForm").reset();
  go("login");
  toast("Signed out.");
});

/* ---------- Home: search + popular (UI-1) ---------- */
let lastSearch = null;

function flightCard(f, showDate) {
  const left = seatsLeft(f), full = left === 0;
  const seatPill = full ? '<span class="pill pill-bad">Fully booked</span>'
    : `<span class="pill ${left <= 10 ? "pill-warn" : "pill-ok"}">${plural(left, "seat", "seats")} left</span>`;
  return `<article class="flight-card glass${full ? " is-full" : ""}">
    <div>
      <div class="fc-times">
        <span class="fc-time">${f.depart}</span>
        <span class="fc-leg"><span>${fmtDuration(durationMin(f))}</span><span class="fc-line"></span><span>Nonstop</span></span>
        <span class="fc-time">${f.arrive}${arrivesNextDay(f) ? "<sup>+1</sup>" : ""}</span>
      </div>
      <p class="fc-meta">${showDate ? esc(fmtShort(f.date)) + " · " : ""}${f.origin} → ${f.destination} · Flight ${esc(f.id)}</p>
    </div>
    <div class="fc-side">
      ${seatPill}
      <div class="fc-price"><span class="muted small">per traveler</span><strong>${money.format(f.price)}</strong></div>
      <a class="btn ${full ? "btn-ghost" : "btn-primary"} btn-sm" href="#flight-${esc(f.id)}">${full ? "View" : "Select"}<span class="visually-hidden"> flight ${esc(f.id)}</span></a>
    </div>
  </article>`;
}

function renderHome() {
  const upcoming = Flights.upcoming();
  $("popularRow").innerHTML = POPULAR.map(p => {
    const options = upcoming.filter(f => f.origin === "YYZ" && f.destination === p.code);
    const cheapest = options.length ? Math.min(...options.map(f => f.price)) : null;
    return `<button type="button" class="dest-card" style="background:${p.bg}" data-dest="${p.code}">
      <span class="dest-code" aria-hidden="true">${p.code}</span>
      <span class="dest-city">${city(p.code)}</span>
      <span class="dest-sub">From Toronto, nonstop</span>
      <span class="dest-price">${cheapest ? `from <strong>${money.format(cheapest)}</strong>` : "No flights scheduled"}</span>
    </button>`;
  }).join("");
  renderResults(false);
}

function renderResults(scroll) {
  const section = $("results");
  if (!lastSearch) { section.hidden = true; return; }
  const { origin, destination, date } = lastSearch;
  const list = date ? Flights.search(origin, destination, date) : Flights.route(origin, destination);
  section.hidden = false;
  $("resultsTitle").textContent = `${city(origin)} → ${city(destination)}`;
  $("resultsSub").textContent = date ? fmtDate(date) : "All upcoming dates";
  if (!list.length) {
    $("resultsList").innerHTML = `<div class="empty glass">
      <h3>No flights found</h3>
      <p>${date ? `There are no flights from ${esc(city(origin))} to ${esc(city(destination))} on ${esc(fmtDate(date))}.` : "There are no upcoming flights on this route."}</p>
      ${date ? '<button type="button" class="btn btn-ghost btn-sm" id="allDates">See all dates on this route</button>' : ""}
    </div>`;
    $("resultsStatus").textContent = "No flights found.";
    $("allDates")?.addEventListener("click", () => { lastSearch = { origin, destination, date: null }; renderResults(false); });
  } else {
    $("resultsList").innerHTML = list.map(f => flightCard(f, !date)).join("");
    $("resultsStatus").textContent = `${plural(list.length, "flight", "flights")} found.`;
  }
  if (scroll) section.scrollIntoView({ behavior: "smooth", block: "start" });
}

$("searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const box = $("s-error");
  clearErrors(box, e.currentTarget);
  const origin = $("s-origin").value, destination = $("s-dest").value, date = $("s-date").value;
  const err = validateSearch(origin, destination, date);
  if (err) return showErrors(box, [err]);
  lastSearch = { origin, destination, date };
  renderResults(true);
});
$("swap").addEventListener("click", () => { [$("s-origin").value, $("s-dest").value] = [$("s-dest").value, $("s-origin").value]; });
$("clearResults").addEventListener("click", () => { lastSearch = null; $("searchForm").reset(); renderResults(false); $("s-origin").focus(); });
$("popularRow").addEventListener("click", (e) => {
  const card = e.target.closest("[data-dest]");
  if (!card) return;
  $("s-origin").value = "YYZ"; $("s-dest").value = card.dataset.dest; $("s-date").value = "";
  lastSearch = { origin: "YYZ", destination: card.dataset.dest, date: null };
  renderResults(true);
});

/* ---------- Explore ---------- */
function renderExplore() {
  const list = Flights.upcoming();
  $("exploreSub").textContent = `${plural(list.length, "upcoming departure", "upcoming departures")} across ${Object.keys(AIRPORTS).length} airports.`;
  const groups = {};
  list.forEach(f => { (groups[f.date] = groups[f.date] || []).push(f); });
  $("exploreList").innerHTML = Object.keys(groups).length
    ? Object.entries(groups).map(([date, fs]) => `<div class="date-group"><h3>${esc(fmtDate(date))}</h3>${fs.map(f => flightCard(f, false)).join("")}</div>`).join("")
    : '<div class="empty glass"><h3>No upcoming flights</h3><p>Staff haven’t scheduled any flights yet.</p></div>';
}

/* ---------- Flight details (FLT-2) ---------- */
function journeyHTML(f) {
  const o = AIRPORTS[f.origin], d = AIRPORTS[f.destination];
  return `<section class="journey" aria-label="Schedule">
    <div class="stop"><p class="stop-label">Departs</p><p class="stop-time">${f.depart}</p><p class="stop-city">${esc(o.city)} (${f.origin})</p><p class="stop-tz">${o.tzName}</p></div>
    <div class="leg"><p>${fmtDuration(durationMin(f))}</p><span class="fc-line" aria-hidden="true"></span><p>Nonstop</p></div>
    <div class="stop"><p class="stop-label">Arrives</p><p class="stop-time">${f.arrive}</p><p class="stop-city">${esc(d.city)} (${f.destination})</p><p class="stop-tz">${d.tzName}${arrivesNextDay(f) ? ", next day" : ""}</p></div>
  </section>`;
}

function renderDetails(f) {
  const left = seatsLeft(f), full = left === 0, gone = departed(f);
  const status = gone ? '<span class="pill pill-neutral">Departed</span>' : full ? '<span class="pill pill-bad">Fully booked</span>' : `<span class="pill ${left <= 10 ? "pill-warn" : "pill-ok"}">${plural(left, "seat", "seats")} left</span>`;
  $("view-details").innerHTML = `
    <a class="back" href="${lastSearch ? "#flights" : "#explore"}">‹ Back to flights</a>
    <article class="details glass">
      <div>
        <div class="details-top"><span class="pill pill-neutral">Flight ${esc(f.id)}</span>${status}</div>
        <h1 style="margin-top:.9rem">${esc(city(f.origin))} → ${esc(city(f.destination))}</h1>
        <p class="muted" style="margin-top:.4rem;font-size:1.1rem">${esc(fmtDate(f.date))}</p>
      </div>
      ${journeyHTML(f)}
      <dl class="facts">
        <div><dt>Price per traveler</dt><dd>${money.format(f.price)}</dd></div>
        <div><dt>Seats available</dt><dd>${left} of ${f.capacity}</dd></div>
        <div><dt>Flight time</dt><dd>${fmtDuration(durationMin(f))}</dd></div>
        <div><dt>Extra legroom</dt><dd>+${money.format(SEAT_FEE)}</dd></div>
      </dl>
      <div class="cta-row">
        <p class="muted">${gone ? "This flight has already departed." : full ? "This flight is fully booked. Choose another flight on this route." : "Free cancellation any time before departure."}</p>
        ${gone || full ? `<button type="button" class="btn btn-primary" disabled>${gone ? "Departed" : "Fully booked"}</button>` : `<a class="btn btn-primary" href="#seats-${esc(f.id)}">Choose seats</a>`}
      </div>
    </article>`;
}

/* ---------- Seat selection + booking (BOOK-1) ---------- */
let seatState = null;

function renderSeats(f) {
  const user = Auth.current();
  if (!seatState || seatState.flightId !== f.id) seatState = { flightId: f.id, seats: [], names: {} };
  // Drop any selection that someone else has taken since.
  seatState.seats = seatState.seats.filter(s => !f.taken.includes(s));
  const max = Math.min(MAX_SEATS, seatsLeft(f));
  const labels = seatLabels(f.capacity), rows = Math.ceil(f.capacity / 6);
  const taken = new Set(f.taken);

  let grid = '<div class="seat-row head" aria-hidden="true"><span>A</span><span>B</span><span>C</span><span></span><span>D</span><span>E</span><span>F</span></div>';
  for (let r = 1; r <= rows; r++) {
    const cells = [];
    "ABCDEF".split("").forEach((letter, i) => {
      if (i === 3) cells.push(`<span class="row-no" aria-hidden="true">${r}</span>`);
      const seat = `${r}${letter}`;
      if (!labels.includes(seat)) { cells.push("<span></span>"); return; }
      const xl = r <= 3, isTaken = taken.has(seat);
      const desc = `Seat ${seat}${xl ? ", extra legroom" : ""}, ${isTaken ? "taken" : "available"}`;
      cells.push(isTaken
        ? `<button type="button" class="seat${xl ? " xl" : ""}" disabled aria-label="${desc}">×</button>`
        : `<button type="button" class="seat${xl ? " xl" : ""}" data-seat="${seat}" aria-pressed="${seatState.seats.includes(seat)}" aria-label="${desc}">${letter}</button>`);
    });
    grid += `<div class="seat-row">${cells.join("")}</div>`;
  }

  $("view-seats").innerHTML = `
    <a class="back" href="#flight-${esc(f.id)}">‹ Back to flight details</a>
    <div>
      <h1>Choose your seats</h1>
      <p class="muted" style="margin-top:.4rem;font-size:1.05rem">${f.origin} → ${f.destination} · ${esc(fmtShort(f.date))} · ${f.depart}–${f.arrive} · Flight ${esc(f.id)}</p>
    </div>
    <div class="seats-layout">
      <div class="plane" role="group" aria-label="Seat map, front of aircraft at the top">
        <p class="front">Front of aircraft</p><span class="front-bar"></span>
        <div id="seatGrid">${grid}</div>
      </div>
      <div class="side">
        <div class="panel glass">
          <h2>Seat key</h2>
          <ul class="key">
            <li><span class="swatch"></span>Available</li>
            <li><span class="swatch xl"></span>Extra legroom (rows 1–3), +${money.format(SEAT_FEE)}</li>
            <li><span class="swatch sel"></span>Your selection</li>
            <li><span class="swatch taken"></span>Taken</li>
          </ul>
        </div>
        <div class="panel glass">
          <div class="panel-head"><h2>Your seats</h2><span class="muted small" id="seatCount"></span></div>
          <p class="muted" id="seatHint">Tap a seat on the plane to pick it. You can choose up to ${max}.</p>
          <div id="paxFields" style="display:flex;flex-direction:column;gap:.6rem"></div>
          <dl class="totals" id="seatTotals"></dl>
          <p class="fine">Free cancellation any time before departure. No payment is taken in this prototype.</p>
          <div class="form-error" id="seatError" role="alert" hidden></div>
        </div>
        <button type="button" class="btn btn-primary btn-block" id="reviewBooking">Review booking</button>
      </div>
    </div>`;

  const update = () => {
    const n = seatState.seats.length;
    $("seatCount").textContent = `${n} of ${max} selected`;
    $("seatHint").hidden = n > 0;
    seatState.seats.sort((a, b) => rowOf(a) - rowOf(b) || a.localeCompare(b));
    $("paxFields").innerHTML = seatState.seats.map((s, i) => {
      if (seatState.names[s] === undefined) seatState.names[s] = i === 0 && !Object.values(seatState.names).includes(user.name) ? user.name : "";
      return `<div class="field"><label for="pax-${s}">Passenger, seat ${s}</label><input id="pax-${s}" data-pax="${s}" type="text" autocomplete="off" value="${esc(seatState.names[s])}" placeholder="Full name as on ID"></div>`;
    }).join("");
    const fees = seatState.seats.filter(s => rowOf(s) <= 3).length * SEAT_FEE, fare = n * f.price;
    $("seatTotals").innerHTML = `
      <div><dt>Fare (${n} × ${money.format(f.price)})</dt><dd>${money.format(fare)}</dd></div>
      <div><dt>Seat fees</dt><dd>${money.format(fees)}</dd></div>
      <div class="total"><dt>Total</dt><dd>${money.format(fare + fees)}</dd></div>`;
    $("reviewBooking").disabled = n === 0;
  };

  $("seatGrid").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-seat]");
    if (!btn) return;
    const seat = btn.dataset.seat, i = seatState.seats.indexOf(seat);
    if (i >= 0) { seatState.seats.splice(i, 1); delete seatState.names[seat]; btn.setAttribute("aria-pressed", "false"); }
    else {
      if (seatState.seats.length >= max) return toast(`You can choose up to ${max} seats. Tap a selected seat to remove it.`);
      seatState.seats.push(seat); btn.setAttribute("aria-pressed", "true");
    }
    $("seatError").hidden = true;
    update();
  });
  $("paxFields").addEventListener("input", (e) => {
    if (e.target.dataset.pax) { seatState.names[e.target.dataset.pax] = e.target.value; e.target.closest(".field").classList.remove("is-invalid"); $("seatError").hidden = true; }
  });
  $("reviewBooking").addEventListener("click", () => reviewAndBook(f));
  update();
}

async function reviewAndBook(f) {
  const box = $("seatError");
  clearErrors(box, $("view-seats"));
  const missing = seatState.seats.filter(s => !String(seatState.names[s] || "").trim());
  if (missing.length) return showErrors(box, missing.map(s => ({ field: "pax-" + s, message: `Enter the passenger name for seat ${s}.` })));

  const passengers = seatState.seats.map(s => ({ seat: s, name: seatState.names[s].trim() }));
  const fees = passengers.filter(p => rowOf(p.seat) <= 3).length * SEAT_FEE, total = passengers.length * f.price + fees;
  const ok = await askConfirm({
    title: "Review your booking",
    body: `<p><strong>${esc(city(f.origin))} → ${esc(city(f.destination))}</strong>, flight ${esc(f.id)}<br>${esc(fmtDate(f.date))}, ${f.depart}–${f.arrive}</p>
      <p>${passengers.map(p => `Seat <strong>${p.seat}</strong>: ${esc(p.name)}`).join("<br>")}</p>
      <p>Total <strong>${money.format(total)}</strong>${fees ? ` (includes ${money.format(fees)} in seat fees)` : ""}. Free cancellation any time before departure.</p>`,
    yes: "Confirm booking"
  });
  if (!ok) return;

  $("reviewBooking").disabled = true;
  const result = await Bookings.create(f.id, passengers);
  if (result.error) {
    if (result.clash) { seatState.seats = seatState.seats.filter(s => s !== result.clash); delete seatState.names[result.clash]; }
    try { await Store.load(); } catch (e) { /* keep the old copy */ }
    const fresh = Flights.find(f.id);
    if (fresh && seatsLeft(fresh) > 0 && !departed(fresh)) renderSeats(fresh);
    return showErrors($("seatError"), [{ message: result.error }]);
  }
  seatState = null;
  justBooked = result.booking.ref;
  go("booking-" + result.booking.ref);
}

/* ---------- My bookings (UI-2) + cancel (BOOK-2) ---------- */
let tripTab = "upcoming";
let justBooked = null;

function bookingGroup(b, f) { return b.status === "Cancelled" ? "cancelled" : (!f || departed(f)) ? "past" : "upcoming"; }
function statusPill(b, f) {
  const g = bookingGroup(b, f);
  return g === "cancelled" ? '<span class="pill pill-bad">Cancelled</span>' : g === "past" ? '<span class="pill pill-neutral">Completed</span>' : '<span class="pill pill-ok">Confirmed</span>';
}

function renderTrips() {
  const user = Auth.current();
  const items = Bookings.forUser(user.email).map(b => ({ b, f: Flights.find(b.flightId) }));
  const groups = { upcoming: [], past: [], cancelled: [] };
  items.forEach(it => groups[bookingGroup(it.b, it.f)].push(it));
  const key = it => it.f ? it.f.date + it.f.depart : "";
  groups.upcoming.sort((a, c) => key(a).localeCompare(key(c)));
  groups.past.sort((a, c) => key(c).localeCompare(key(a)));
  groups.cancelled.sort((a, c) => (c.b.cancelledAt || "").localeCompare(a.b.cancelledAt || ""));
  for (const g in groups) $("count-" + g).textContent = groups[g].length ? `(${groups[g].length})` : "";
  document.querySelectorAll("[data-tab]").forEach(t => t.setAttribute("aria-selected", String(t.dataset.tab === tripTab)));

  const list = groups[tripTab];
  $("tripList").innerHTML = list.length ? list.map(({ b, f }) => `
    <article class="trip-card glass">
      <div>
        ${statusPill(b, f)}
        <h3>${f ? `${esc(city(f.origin))} → ${esc(city(f.destination))}` : "Flight removed"}</h3>
        <p class="trip-meta">${f ? `${esc(fmtShort(f.date))} · ${f.depart}–${f.arrive} · ` : ""}Ref ${b.ref} · ${b.passengers.length === 1 ? "Seat" : "Seats"} ${b.passengers.map(p => p.seat).join(", ")}</p>
      </div>
      <div class="trip-actions">
        ${tripTab === "upcoming" ? `<button type="button" class="btn btn-ghost" data-cancel="${b.ref}">Cancel</button>` : ""}
        <a class="btn btn-primary" href="#booking-${b.ref}">View details</a>
      </div>
    </article>`).join("")
    : `<div class="empty glass">
        <h3>${tripTab === "upcoming" ? "No upcoming trips" : tripTab === "past" ? "No past trips yet" : "No cancelled bookings"}</h3>
        <p>${tripTab === "upcoming" ? "Find a flight, pick your seats and your booking will show up here." : "Bookings move here automatically."}</p>
        ${tripTab === "upcoming" ? '<a class="btn btn-primary" href="#flights">Search flights</a>' : ""}
      </div>`;
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab]");
  if (t) { tripTab = t.dataset.tab; renderTrips(); }
});
$("tripList").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-cancel]");
  if (btn) cancelFlow(btn.dataset.cancel, renderTrips);
});

async function cancelFlow(ref, after) {
  const b = Bookings.find(ref), f = b && Flights.find(b.flightId);
  if (!b) return;
  const ok = await askConfirm({
    title: `Cancel booking ${ref}?`,
    body: `<p>${f ? `${esc(city(f.origin))} → ${esc(city(f.destination))}, ${esc(fmtShort(f.date))}. ` : ""}${plural(b.passengers.length, "seat", "seats")} (${b.passengers.map(p => p.seat).join(", ")}) will be released for other travelers.</p><p>This can’t be undone.</p>`,
    yes: "Cancel booking", no: "Keep booking", danger: true
  });
  if (!ok) return;
  const res = await Bookings.cancel(ref);
  if (res.error) return toast(res.error);
  try { await Store.load(); } catch (e) { return toast(OFFLINE); }
  toast(res.already ? `Booking ${ref} was already cancelled.` : `Booking ${ref} cancelled.`);
  after();
}

/* ---------- Reservation details (BOOK-3) ---------- */
function renderBooking(b) {
  const f = Flights.find(b.flightId), group = bookingGroup(b, f);
  const fresh = justBooked === b.ref;
  justBooked = null;
  $("view-booking").innerHTML = `
    <a class="back" href="#trips">‹ My bookings</a>
    ${fresh ? `<div class="success" role="status">Booking confirmed. Your confirmation number is ${b.ref}.</div>` : ""}
    <article class="details glass">
      <div>
        <div class="details-top">${statusPill(b, f)}<span class="ref">Confirmation<strong>${b.ref}</strong></span></div>
        <h1 style="margin-top:.9rem">${f ? `${esc(city(f.origin))} → ${esc(city(f.destination))}` : "Flight removed"}</h1>
        ${f ? `<p class="muted" style="margin-top:.4rem;font-size:1.1rem">${esc(fmtDate(f.date))} · Flight ${esc(f.id)}</p>` : ""}
      </div>
      ${f ? journeyHTML(f) : ""}
      <div class="table-card" style="padding:0">
        <table class="table">
          <thead><tr><th scope="col">Seat</th><th scope="col">Passenger</th><th scope="col">Cabin</th></tr></thead>
          <tbody>${b.passengers.map(p => `<tr><th scope="row">${p.seat}</th><td>${esc(p.name)}</td><td>${rowOf(p.seat) <= 3 ? "Extra legroom" : "Standard"}</td></tr>`).join("")}</tbody>
        </table>
      </div>
      <dl class="totals" style="max-width:24rem">
        <div><dt>Fare</dt><dd>${money.format(b.fare)}</dd></div>
        <div><dt>Seat fees</dt><dd>${money.format(b.fees)}</dd></div>
        <div class="total"><dt>Total</dt><dd>${money.format(b.total)}</dd></div>
      </dl>
      <div class="cta-row">
        <p class="muted">${group === "upcoming" ? "Free cancellation any time before departure." : group === "cancelled" ? "This booking was cancelled and its seats were released." : "This flight has departed."}</p>
        ${group === "upcoming" ? `<button type="button" class="btn btn-danger" id="cancelThis">Cancel booking</button>` : ""}
      </div>
    </article>`;
  $("cancelThis")?.addEventListener("click", () => cancelFlow(b.ref, () => renderBooking(Bookings.find(b.ref))));
}

/* ---------- SkyLine Admin ---------- */
let highlightId = null, editingId = null;

function renderAdmin(tab) {
  ADMIN_TABS.forEach(t => { $("admin-" + t).hidden = t !== tab; });
  document.querySelectorAll("[data-admin]").forEach(a => {
    if (a.dataset.admin === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  ({ flights: renderAdminFlights, bookings: renderPassengers, reports: renderReports, users: renderUsers })[tab]();
}

/* Flights (FLT-1) */
function renderAdminFlights() {
  const all = sortFlights(Flights.all());
  const up = all.filter(f => !departed(f)).length;
  $("adminFlightsSub").textContent = `${plural(all.length, "flight", "flights")}, ${up} upcoming. Changes show to travelers right away.`;
  $("adminFlightRows").innerHTML = all.map(f => {
    const left = seatsLeft(f), status = departed(f) ? '<span class="pill pill-neutral">Departed</span>' : left === 0 ? '<span class="pill pill-bad">Full</span>' : '<span class="pill pill-ok">Scheduled</span>';
    return `<tr${f.id === highlightId ? ' class="is-new"' : ""}>
      <th scope="row">${esc(f.id)}</th>
      <td>${f.origin} → ${f.destination}</td>
      <td>${esc(fmtShort(f.date))}, ${f.depart}</td>
      <td class="num">${money.format(f.price)}</td>
      <td class="num">${left} / ${f.capacity}</td>
      <td>${status}</td>
      <td><button type="button" class="btn btn-ghost btn-sm" data-edit="${esc(f.id)}">Edit<span class="visually-hidden"> ${esc(f.id)}</span></button></td>
    </tr>`;
  }).join("");
}

function openFlightDialog(id) {
  const form = $("flightForm");
  form.reset();
  clearErrors($("f-errors"), form);
  editingId = id || null;
  const f = id ? Flights.find(id) : null;
  $("f-date").min = todayISO();
  $("f-id").readOnly = !!f;
  $("flightDialogTitle").textContent = f ? `Edit ${f.id}` : "Add flight";
  $("flightSubmit").textContent = f ? "Save changes" : "Add flight";
  $("f-booked").hidden = !f;
  if (f) {
    $("f-id").value = f.id; $("f-origin").value = f.origin; $("f-dest").value = f.destination;
    $("f-date").value = f.date; $("f-depart").value = f.depart; $("f-arrive").value = f.arrive;
    $("f-price").value = f.price; $("f-capacity").value = f.capacity;
    $("f-booked").textContent = `${plural(f.booked, "seat", "seats")} already sold. Capacity can’t go below this, and the flight number stays fixed so existing bookings stay linked.`;
  }
  $("flightDialog").showModal();
  (f ? $("f-origin") : $("f-id")).focus();
}

$("addFlight").addEventListener("click", () => openFlightDialog(null));
$("adminFlightRows").addEventListener("click", (e) => { const b = e.target.closest("[data-edit]"); if (b) openFlightDialog(b.dataset.edit); });
$("flightCancel").addEventListener("click", () => $("flightDialog").close());

$("flightForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const box = $("f-errors");
  clearErrors(box, e.currentTarget);
  const d = {
    id: $("f-id").value.trim().toUpperCase(), origin: $("f-origin").value, destination: $("f-dest").value,
    date: $("f-date").value, depart: $("f-depart").value, arrive: $("f-arrive").value,
    price: $("f-price").value.trim(), capacity: $("f-capacity").value.trim()
  };
  const existing = editingId ? Flights.find(editingId) : null;
  const errors = validateFlight(d, existing);
  if (errors.length) return showErrors(box, errors);
  const clean = { ...d, price: Number(d.price), capacity: Number(d.capacity) };
  const btn = $("flightSubmit");
  btn.disabled = true;
  const r = existing ? await Flights.update(existing.id, clean) : await Flights.add(clean);
  btn.disabled = false;
  // The server validates again; show its errors in the same place.
  if (r.status !== 200 && r.status !== 201) return showErrors(box, r.data.errors || [{ message: r.data.error || "The flight couldn’t be saved. Try again." }]);
  try { await Store.load(); } catch (e) { return toast(OFFLINE); }
  toast(existing ? `${existing.id} updated.` : `${clean.id} added.`);
  highlightId = existing ? existing.id : clean.id;
  $("flightDialog").close();
  renderAdminFlights();
});

$("resetData").addEventListener("click", async () => {
  const ok = await askConfirm({
    title: "Reset demo data?",
    body: "<p>All flights go back to the original sample schedule and every booking is removed. Accounts are kept.</p>",
    yes: "Reset data", no: "Keep data", danger: true
  });
  if (!ok) return;
  const r = await Flights.reset();
  if (r.status !== 200) return toast(r.data.error || "The demo data couldn’t be reset.");
  try { await Store.load(); } catch (e) { return toast(OFFLINE); }
  highlightId = null; lastSearch = null; seatState = null;
  renderAdminFlights();
  toast("Demo data restored.");
});

/* Passenger lists (REP-1)
   Sprint 3: the list now comes from the server's report route, where the
   database joins passengers, bookings and accounts for one flight. */
let paxSeq = 0;
async function renderPassengers() {
  const sel = $("paxFlight");
  const flights = sortFlights(Flights.all());
  const current = sel.value;
  sel.innerHTML = flights.map(f => `<option value="${esc(f.id)}">${esc(f.id)} · ${f.origin} → ${f.destination} · ${esc(fmtShort(f.date))}</option>`).join("");
  const withBookings = flights.find(f => Bookings.confirmedForFlight(f.id).length);
  sel.value = current && flights.some(f => f.id === current) ? current : (withBookings || flights[0] || {}).id || "";
  const exp = $("paxExport");
  if (!sel.value) { $("paxSummary").innerHTML = ""; $("paxTable").innerHTML = ""; exp.hidden = true; return; }

  const seq = ++paxSeq;
  const r = await api("GET", `/api/reports/passengers/${encodeURIComponent(sel.value)}`);
  if (seq !== paxSeq) return;   // staff picked another flight while this loaded
  if (r.status !== 200) { $("paxTable").innerHTML = `<div class="empty glass"><h3>Couldn’t load passengers</h3><p>${esc(r.data.error || OFFLINE)}</p></div>`; return; }
  const { flight: f, passengers: rows, sampleSeats: sample } = r.data;
  exp.href = `/api/reports/passengers/${encodeURIComponent(f.id)}/csv`;
  exp.hidden = !rows.length;
  $("paxSummary").innerHTML = `
    <div class="stat glass"><p>Confirmed passengers</p><strong>${rows.length}</strong></div>
    <div class="stat glass"><p>Seats sold in total</p><strong>${f.booked} / ${f.capacity}</strong></div>
    <div class="stat glass"><p>Seats left</p><strong>${seatsLeft(f)}</strong></div>`;
  $("paxTable").innerHTML = (rows.length ? `<div class="table-card glass"><table class="table">
      <thead><tr><th scope="col">Seat</th><th scope="col">Passenger</th><th scope="col">Confirmation</th><th scope="col">Booked by</th></tr></thead>
      <tbody>${rows.map(p => `<tr><th scope="row">${esc(p.seat)}</th><td>${esc(p.name)}</td><td>${esc(p.ref)}</td><td>${esc(p.email)}</td></tr>`).join("")}</tbody>
    </table></div>` : `<div class="empty glass"><h3>No passengers booked through the app yet</h3><p>Book a seat on ${esc(f.id)} as a traveler and the passenger appears here.</p></div>`)
    + (sample > 0 ? `<p class="fine" style="margin-top:.75rem">${plural(sample, "seat was", "seats were")} sold in the sample data, which has no passenger records.</p>` : "");
}
$("paxFlight").addEventListener("change", renderPassengers);

/* Reports (REP-2)
   Sprint 3: totals and the route ranking are added up by the database
   (GET /api/reports/routes); the date filter is applied on the server. */
let reportSeq = 0;
async function renderReports() {
  const from = $("rp-from").value, to = $("rp-to").value;
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const query = qs.toString() ? "?" + qs : "";
  $("reportFilterText").textContent = from || to
    ? `Flights departing ${from ? fmtShort(from) : "any time"} to ${to ? fmtShort(to) : "any time"}. Counts include every seat not cancelled.`
    : "All flights. Counts include every seat not cancelled.";

  const seq = ++reportSeq;
  const r = await api("GET", "/api/reports/routes" + query);
  if (seq !== reportSeq) return;
  const exp = $("rpExport");
  if (r.status !== 200) {
    exp.hidden = true;
    $("reportBody").innerHTML = `<div class="empty glass"><h3>Couldn’t load the report</h3><p>${esc(r.data.error || OFFLINE)}</p></div>`;
    return;
  }
  const { routes, totals } = r.data;
  exp.href = "/api/reports/routes/csv" + query;
  exp.hidden = !routes.length;
  if (!routes.length) {
    $("reportBody").innerHTML = '<div class="empty glass"><h3>No flights in this date range</h3><p>Choose a wider range or show all dates.</p></div>';
    return;
  }
  const ranked = routes.slice(0, 8);
  const top = ranked[0].seats || 1;
  $("reportBody").innerHTML = `
    <div class="stat-grid">
      <div class="stat glass"><p>Seats booked</p><strong>${totals.seats.toLocaleString("en-CA")}</strong></div>
      <div class="stat glass"><p>Fare revenue</p><strong>${money.format(totals.revenue)}</strong></div>
      <div class="stat glass"><p>Seats filled</p><strong>${totals.filled}%</strong></div>
    </div>
    <div class="chart-card glass">
      <h2 style="font-size:1.2rem;letter-spacing:0">Most booked routes</h2>
      <div class="chart" role="list">
        ${ranked.map(x => `<div class="bar-col" role="listitem" aria-label="${x.origin} to ${x.destination}: ${x.seats} seats">
          <span class="bar-val" aria-hidden="true">${x.seats}</span>
          <div class="bar" style="height:${Math.max(3, x.seats / top * 80)}%"></div>
          <span class="bar-label" aria-hidden="true">${x.origin}–${x.destination}</span>
        </div>`).join("")}
      </div>
      <p class="fine" style="margin-top:.75rem">Ranked by seats booked on each route in the selected dates. No passenger names are shown.</p>
    </div>`;
}
$("rp-from").addEventListener("change", renderReports);
$("rp-to").addEventListener("change", renderReports);
$("rp-clear").addEventListener("click", () => { $("rp-from").value = ""; $("rp-to").value = ""; renderReports(); });

/* Users */
function renderUsers() {
  const bookings = Bookings.all();
  $("userRows").innerHTML = Auth.users().map(u => `<tr>
    <th scope="row">${esc(u.name)}</th><td>${esc(u.email)}</td>
    <td><span class="pill ${u.role === "staff" ? "pill-warn" : "pill-neutral"}">${u.role === "staff" ? "Staff" : "Traveler"}</span></td>
    <td class="num">${bookings.filter(b => b.email === u.email && b.status === "Confirmed").length}</td>
  </tr>`).join("");
}

/* ---------- Start ---------- */
(async function init() {
  for (const [code, a] of Object.entries(AIRPORTS)) {
    for (const id of ["s-origin", "s-dest", "f-origin", "f-dest"]) $(id).add(new Option(`${a.city} (${code})`, code));
  }
  $("s-date").min = todayISO();
  window.addEventListener("hashchange", route);
  route();
})();
