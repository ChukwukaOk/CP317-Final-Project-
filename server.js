"use strict";

/* =====================================================================
   SKYLINE SERVER (Sprint 2)
   Serves the existing pages from /public and a JSON API under /api.
   Every API route checks who is signed in and what they're allowed to
   do, so typing an address or calling the API directly can't skip a check.
   ===================================================================== */

const fs = require("fs");
const path = require("path");

// Optional settings file: copy .env.example to .env to change the port,
// database location or hosting options. Without it the defaults are used.
const ENV_FILE = path.join(__dirname, ".env");
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const express = require("express");
const { openDatabase } = require("./db");
const { MAX_SEATS, seatLabels, departed, seatsLeft, validateFlight } = require("./public/shared.js");

const SESSION_COOKIE = "skyline_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const LOGIN_LIMIT = 5;                       // failed sign-ins allowed...
const LOGIN_WINDOW_MS = 15 * 60 * 1000;      // ...per 15 minutes

/* ---------- CSV export (REP-1, REP-2) ----------
   Every value is quoted, and a value starting with = + - @ gets a leading
   apostrophe so a spreadsheet opens it as text, not as a formula. */
function toCsv(header, rows) {
  const cell = v => {
    let t = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return `"${t.replace(/"/g, '""')}"`;
  };
  return "\uFEFF" + [header, ...rows].map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
function sendCsv(res, filename, header, rows) {
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" });
  res.send(toCsv(header, rows));
}
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00"));

function createApp(store = openDatabase()) {
  const app = express();
  app.disable("x-powered-by");
  // Deployment: when SkyLine runs behind a hosting provider's HTTPS proxy,
  // TRUST_PROXY=1 lets the server see that the original request was HTTPS,
  // so the session cookie gets the Secure flag.
  if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  app.use(express.json({ limit: "20kb" }));

  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'"
    });
    if (req.secure) res.set("Strict-Transport-Security", "max-age=15552000");
    next();
  });

  /* ---------- Sessions ---------- */
  function readCookie(req, name) {
    const header = req.headers.cookie || "";
    for (const part of header.split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === name) return decodeURIComponent(v.join("="));
    }
    return null;
  }
  function setSessionCookie(req, res, token, maxAgeMs) {
    const secure = req.secure ? "; Secure" : "";
    res.set("Set-Cookie", `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`);
  }

  app.use("/api", (req, res, next) => {
    req.token = readCookie(req, SESSION_COOKIE);
    req.user = store.userForSession(req.token);
    next();
  });
  const requireUser = (req, res, next) =>
    req.user ? next() : res.status(401).json({ error: "Please sign in to continue." });
  const requireStaff = (req, res, next) =>
    !req.user ? res.status(401).json({ error: "Please sign in to continue." })
      : req.user.role !== "staff" ? res.status(403).json({ error: "Only airline staff can do this." })
      : next();

  const str = v => (typeof v === "string" ? v.trim() : "");

  /* ---------- Accounts (AUTH-1) ---------- */
  app.post("/api/register", (req, res) => {
    const name = str(req.body.name), email = str(req.body.email).toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const errors = [];
    if (!name) errors.push({ field: "rg-name", message: "Enter your full name." });
    else if (name.length > 80) errors.push({ field: "rg-name", message: "Name must be 80 characters or fewer." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) errors.push({ field: "rg-email", message: "Enter a valid email, like name@example.com." });
    else if (store.userExists(email)) errors.push({ field: "rg-email", message: "An account with this email already exists. Sign in instead." });
    if (password.length < 6) errors.push({ field: "rg-password", message: "Password must be at least 6 characters." });
    else if (password.length > 200) errors.push({ field: "rg-password", message: "Password must be 200 characters or fewer." });
    if (errors.length) return res.status(400).json({ errors });

    // New accounts are always travelers; staff accounts can't be self-created.
    const user = store.createUser(name, email, password, "traveler");
    setSessionCookie(req, res, store.createSession(user.id, SESSION_TTL_MS), SESSION_TTL_MS);
    res.status(201).json({ user });
  });

  // Failed sign-ins are counted per email and network address, so someone
  // guessing passwords is slowed down, but they can't lock a real user out
  // from the user's own computer.
  const failures = new Map();
  function loginBlockedFor(key) {
    const f = failures.get(key);
    if (!f || Date.now() - f.first > LOGIN_WINDOW_MS) { failures.delete(key); return 0; }
    return f.count >= LOGIN_LIMIT ? Math.ceil((f.first + LOGIN_WINDOW_MS - Date.now()) / 1000) : 0;
  }
  function recordFailure(key) {
    if (failures.size > 10000) for (const [k, f] of failures) if (Date.now() - f.first > LOGIN_WINDOW_MS) failures.delete(k);
    const f = failures.get(key);
    if (f) f.count++; else failures.set(key, { count: 1, first: Date.now() });
  }

  app.post("/api/login", (req, res) => {
    const email = str(req.body.email).toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const key = `${req.ip}|${email}`;
    const wait = loginBlockedFor(key);
    if (wait) {
      res.set("Retry-After", String(wait));
      return res.status(429).json({ error: `Too many sign-in attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? "s" : ""}.` });
    }
    const user = email && password ? store.checkLogin(email, password) : null;
    // One generic message, so the response never reveals which emails have accounts.
    if (!user) { recordFailure(key); return res.status(401).json({ error: "Incorrect email or password." }); }
    failures.delete(key);
    setSessionCookie(req, res, store.createSession(user.id, SESSION_TTL_MS), SESSION_TTL_MS);
    res.json({ user });
  });

  app.post("/api/logout", (req, res) => {
    store.endSession(req.token);
    setSessionCookie(req, res, "", 0);
    res.json({ ok: true });
  });

  app.get("/api/me", (req, res) => res.json({ user: req.user }));

  // Deployment health check: a hosting provider calls this to confirm the
  // server is up and can reach the database.
  app.get("/api/health", (req, res) => {
    try { store.db.prepare("SELECT 1").get(); res.json({ ok: true }); }
    catch (e) { res.status(503).json({ ok: false }); }
  });

  /* ---------- Flights (UI-1, FLT-1, FLT-2) ---------- */
  app.get("/api/flights", requireUser, (req, res) => res.json({ flights: store.listFlights() }));

  function flightInput(body) {
    return {
      id: str(body.id).toUpperCase(), origin: str(body.origin), destination: str(body.destination),
      date: str(body.date), depart: str(body.depart), arrive: str(body.arrive),
      price: body.price === undefined ? "" : body.price, capacity: body.capacity === undefined ? "" : body.capacity
    };
  }

  app.post("/api/flights", requireStaff, (req, res) => {
    const d = flightInput(req.body);
    const errors = validateFlight(d, null, !!store.getFlight(d.id));
    if (errors.length) return res.status(400).json({ errors });
    store.addFlight({ ...d, price: Number(d.price), capacity: Number(d.capacity) });
    res.status(201).json({ flight: store.getFlight(d.id) });
  });

  app.put("/api/flights/:id", requireStaff, (req, res) => {
    const existing = store.getFlight(req.params.id);
    if (!existing) return res.status(404).json({ error: "That flight doesn’t exist." });
    // The flight number can't change, so existing bookings stay linked.
    const d = { ...flightInput(req.body), id: existing.id };
    const errors = validateFlight(d, existing, false);
    if (errors.length) return res.status(400).json({ errors });
    const { id, ...changes } = d;
    store.updateFlight(existing.id, { ...changes, price: Number(d.price), capacity: Number(d.capacity) });
    res.json({ flight: store.getFlight(existing.id) });
  });

  app.post("/api/admin/reset", requireStaff, (req, res) => { store.resetDemoData(); res.json({ ok: true }); });
  app.get("/api/users", requireStaff, (req, res) => res.json({ users: store.users() }));

  /* ---------- Bookings (BOOK-1, BOOK-2, BOOK-3, UI-2) ---------- */
  app.get("/api/bookings", requireUser, (req, res) => res.json({ bookings: store.bookingsVisibleTo(req.user) }));

  // BOOK-3: a traveler can only open their own reservation. Someone else's
  // reference gets the same "not found" as a made-up one.
  app.get("/api/bookings/:ref", requireUser, (req, res) => {
    const b = store.getBooking(req.params.ref);
    if (!b || (req.user.role !== "staff" && b.email !== req.user.email)) return res.status(404).json({ error: "Booking not found." });
    res.json({ booking: b });
  });

  app.post("/api/bookings", requireUser, (req, res) => {
    const flight = store.getFlight(str(req.body.flightId));
    if (!flight) return res.status(404).json({ error: "This flight no longer exists." });
    if (departed(flight)) return res.status(409).json({ error: "This flight has already departed." });

    const raw = Array.isArray(req.body.passengers) ? req.body.passengers : [];
    const passengers = raw.map(p => ({ seat: str(p && p.seat).toUpperCase(), name: str(p && p.name) }));
    const valid = new Set(seatLabels(flight.capacity));
    if (!passengers.length) return res.status(400).json({ error: "Pick at least one seat." });
    if (passengers.length > MAX_SEATS) return res.status(400).json({ error: `You can book up to ${MAX_SEATS} seats at a time.` });
    if (new Set(passengers.map(p => p.seat)).size !== passengers.length) return res.status(400).json({ error: "Each seat can only be chosen once." });
    const badSeat = passengers.find(p => !valid.has(p.seat));
    if (badSeat) return res.status(400).json({ error: `Seat ${badSeat.seat || "?"} doesn’t exist on this flight.` });
    const noName = passengers.find(p => !p.name || p.name.length > 80);
    if (noName) return res.status(400).json({ error: `Enter the passenger name for seat ${noName.seat} (80 characters or fewer).` });

    const clash = passengers.find(p => flight.taken.includes(p.seat));
    if (clash) return res.status(409).json({ error: `Seat ${clash.seat} was just taken. Pick another seat.`, clash: clash.seat });
    if (passengers.length > seatsLeft(flight)) return res.status(409).json({ error: "There aren’t enough seats left on this flight." });

    try {
      const ref = store.createBooking(flight, passengers, req.user);
      res.status(201).json({ booking: store.getBooking(ref) });
    } catch (e) {
      // Two people confirmed the same seat at the same moment: the database
      // kept the first booking and rejected this one as a whole.
      if ((e.errcode & 0xff) === 19) {   // SQLITE_CONSTRAINT
        const now = store.getFlight(flight.id);
        const taken = passengers.find(p => now.taken.includes(p.seat));
        return res.status(409).json({ error: `Seat ${taken ? taken.seat : ""} was just taken. Pick another seat.`.replace("  ", " "), clash: taken && taken.seat });
      }
      throw e;
    }
  });

  app.post("/api/bookings/:ref/cancel", requireUser, (req, res) => {
    const b = store.getBooking(req.params.ref);
    if (!b || b.email !== req.user.email) return res.status(404).json({ error: "Booking not found." });
    if (b.status === "Cancelled") return res.json({ already: true });
    const f = store.getFlight(b.flightId);
    if (f && departed(f)) return res.status(409).json({ error: "This flight has already departed, so it can’t be cancelled." });
    const changed = store.cancelBooking(b.ref);
    res.json(changed ? { ok: true } : { already: true });
  });

  /* ---------- Staff reports (REP-1, REP-2) ---------- */
  app.get("/api/reports/passengers/:id", requireStaff, (req, res) => {
    const list = store.passengerList(req.params.id);
    if (!list) return res.status(404).json({ error: "That flight doesn’t exist." });
    res.json(list);
  });
  app.get("/api/reports/passengers/:id/csv", requireStaff, (req, res) => {
    const list = store.passengerList(req.params.id);
    if (!list) return res.status(404).json({ error: "That flight doesn’t exist." });
    const f = list.flight;
    sendCsv(res, `${f.id}-${f.date}-passengers.csv`, ["Flight", "Date", "Seat", "Passenger", "Confirmation", "Booked by"],
      list.passengers.map(p => [f.id, f.date, p.seat, p.name, p.ref, p.email]));
  });

  function reportRange(req, res) {
    const from = str(req.query.from), to = str(req.query.to);
    if ((from && !isDay(from)) || (to && !isDay(to))) { res.status(400).json({ error: "Dates must look like 2026-12-01." }); return null; }
    if (from && to && from > to) { res.status(400).json({ error: "The start date must be on or before the end date." }); return null; }
    return [from, to];
  }
  app.get("/api/reports/routes", requireStaff, (req, res) => {
    const range = reportRange(req, res);
    if (range) res.json(store.routeReport(...range));
  });
  app.get("/api/reports/routes/csv", requireStaff, (req, res) => {
    const range = reportRange(req, res);
    if (!range) return;
    const rep = store.routeReport(...range);
    const name = `route-report-${range[0] || "all"}-to-${range[1] || "all"}.csv`;
    sendCsv(res, name, ["Route", "Flights", "Seats booked", "Capacity", "Seats filled %", "Fare revenue (CAD)"],
      rep.routes.map(x => [`${x.origin}-${x.destination}`, x.flights, x.seats, x.capacity, Math.round(x.seats / x.capacity * 100), x.revenue.toFixed(2)]));
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

  /* ---------- Pages ---------- */
  app.use(express.static(path.join(__dirname, "public"), { index: "index.html" }));

  // Unexpected errors: log them, but never send internals to the browser.
  app.use((err, req, res, next) => {
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "The request wasn’t valid JSON." });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "The request was too large." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong on the server. Try again." });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "localhost";
  createApp().listen(port, host, () => console.log(`SkyLine is running at http://localhost:${port}`));
}

module.exports = { createApp };
