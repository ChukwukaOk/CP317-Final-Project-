"use strict";

/* =====================================================================
   DATABASE (SQLite)
   Replaces the Sprint 1 localStorage layer. Every traveler and staff
   member now reads and writes the same data on the server.
   ===================================================================== */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");   // built into Node 22.13+, no install needed
const { seatLabels, rowOf, sampleTakenSeats, SEAT_FEE, todayISO } = require("./public/shared.js");

// Fictional demo flights. day = days from today, so the sample schedule is
// always in the future no matter when the demo is run (Sprint 3 fix: fixed
// dates went stale and the bookable flights turned into departed ones).
// booked = seats already sold in the sample data.
const SEED_FLIGHTS = [
  { id: "AC101", origin: "YYZ", destination: "YVR", day: 2, depart: "08:00", arrive: "10:15", price: 289, capacity: 150, booked: 142 },
  { id: "WS311", origin: "YYZ", destination: "YVR", day: 2, depart: "17:40", arrive: "19:58", price: 312, capacity: 180, booked: 96 },
  { id: "AC205", origin: "YYZ", destination: "YUL", day: 2, depart: "13:30", arrive: "14:45", price: 159, capacity: 120, booked: 120 },
  { id: "AC150", origin: "YUL", destination: "YYZ", day: 2, depart: "09:00", arrive: "10:20", price: 149, capacity: 120, booked: 55 },
  { id: "PD233", origin: "YYZ", destination: "YOW", day: 2, depart: "18:15", arrive: "19:20", price: 129, capacity: 76, booked: 70 },
  { id: "AC118", origin: "YVR", destination: "YYZ", day: 3, depart: "07:15", arrive: "14:50", price: 305, capacity: 150, booked: 80 },
  { id: "AC103", origin: "YYZ", destination: "YVR", day: 3, depart: "12:00", arrive: "14:20", price: 274, capacity: 150, booked: 61 },
  { id: "PD440", origin: "YOW", destination: "YHZ", day: 7, depart: "09:05", arrive: "11:55", price: 214, capacity: 76, booked: 30 },
  { id: "AC322", origin: "YYZ", destination: "YYC", day: 7, depart: "11:00", arrive: "13:05", price: 268, capacity: 160, booked: 159 },
  { id: "AC610", origin: "YYZ", destination: "YHZ", day: 8, depart: "10:00", arrive: "13:00", price: 219, capacity: 120, booked: 38 },
  { id: "AC604", origin: "YHZ", destination: "YYZ", day: 9, depart: "12:10", arrive: "13:55", price: 198, capacity: 120, booked: 44 },
  { id: "WS702", origin: "YVR", destination: "YYC", day: 9, depart: "10:00", arrive: "12:30", price: 145, capacity: 140, booked: 140 },
  { id: "AC889", origin: "YYC", destination: "YYZ", day: 22, depart: "23:30", arrive: "05:10", price: 239, capacity: 160, booked: 72 },
  { id: "AC207", origin: "YYZ", destination: "YUL", day: 35, depart: "06:45", arrive: "08:00", price: 189, capacity: 120, booked: 64 },
  { id: "PD247", origin: "YYZ", destination: "YOW", day: 35, depart: "07:30", arrive: "08:35", price: 119, capacity: 76, booked: 22 },
  { id: "WS620", origin: "YYC", destination: "YVR", day: 35, depart: "15:20", arrive: "15:55", price: 139, capacity: 140, booked: 60 }
];

const SEED_USERS = [
  { name: "Test Traveler", email: "traveler@test.com", password: "test123", role: "traveler" },
  { name: "Test Staff", email: "staff@test.com", password: "staff123", role: "staff" }
];

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    email      TEXT NOT NULL UNIQUE,
    role       TEXT NOT NULL CHECK (role IN ('traveler', 'staff')),
    salt       TEXT NOT NULL,
    hash       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS flights (
    id          TEXT PRIMARY KEY,
    origin      TEXT NOT NULL,
    destination TEXT NOT NULL,
    date        TEXT NOT NULL,
    depart      TEXT NOT NULL,
    arrive      TEXT NOT NULL,
    price       REAL NOT NULL CHECK (price > 0),
    capacity    INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 300),
    CHECK (origin <> destination)
  );
  CREATE TABLE IF NOT EXISTS bookings (
    ref          TEXT PRIMARY KEY,
    flight_id    TEXT NOT NULL REFERENCES flights(id),
    user_id      INTEGER NOT NULL REFERENCES users(id),
    status       TEXT NOT NULL CHECK (status IN ('Confirmed', 'Cancelled')),
    fare         REAL NOT NULL,
    fees         REAL NOT NULL,
    total        REAL NOT NULL,
    created_at   TEXT NOT NULL,
    cancelled_at TEXT
  );
  CREATE TABLE IF NOT EXISTS passengers (
    booking_ref TEXT NOT NULL REFERENCES bookings(ref) ON DELETE CASCADE,
    seat        TEXT NOT NULL,
    name        TEXT NOT NULL,
    PRIMARY KEY (booking_ref, seat)
  );
  -- One row per sold seat. The primary key makes it impossible for two
  -- bookings to hold the same seat on the same flight, even if two requests
  -- arrive at the same moment. booking_ref is NULL for sample-data seats.
  CREATE TABLE IF NOT EXISTS taken_seats (
    flight_id   TEXT NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
    seat        TEXT NOT NULL,
    booking_ref TEXT REFERENCES bookings(ref) ON DELETE CASCADE,
    PRIMARY KEY (flight_id, seat)
  );
  CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
  CREATE INDEX IF NOT EXISTS idx_bookings_flight ON bookings(flight_id);
`;

/* ---------- Passwords (AUTH-1) ----------
   scrypt is a deliberately slow hash, so a stolen database can't be
   cracked quickly. Each password gets its own random salt. */
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
function newSalt() { return crypto.randomBytes(16).toString("hex"); }
function passwordMatches(password, salt, hash) {
  const a = Buffer.from(hashPassword(password, salt), "hex"), b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Used when the email doesn't exist, so a wrong email takes as long as a
// wrong password and the response time doesn't reveal which accounts exist.
const DUMMY = { salt: newSalt(), hash: hashPassword("not-a-real-password", "x") };

function openDatabase(file = process.env.SKYLINE_DB || path.join(__dirname, "data", "skyline.db")) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);

  // Runs fn as one all-or-nothing database transaction: if any step fails,
  // every change it made is rolled back.
  const transaction = fn => (...args) => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = fn(...args); db.exec("COMMIT"); return result; }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  };

  const q = {
    flights:        db.prepare("SELECT * FROM flights ORDER BY date, depart"),
    flight:         db.prepare("SELECT * FROM flights WHERE id = ?"),
    takenFor:       db.prepare("SELECT seat FROM taken_seats WHERE flight_id = ?"),
    allTaken:       db.prepare("SELECT flight_id, seat FROM taken_seats"),
    insertFlight:   db.prepare("INSERT INTO flights (id, origin, destination, date, depart, arrive, price, capacity) VALUES (@id, @origin, @destination, @date, @depart, @arrive, @price, @capacity)"),
    updateFlight:   db.prepare("UPDATE flights SET origin=@origin, destination=@destination, date=@date, depart=@depart, arrive=@arrive, price=@price, capacity=@capacity WHERE id=@id"),
    takeSeat:       db.prepare("INSERT INTO taken_seats (flight_id, seat, booking_ref) VALUES (?, ?, ?)"),
    moveSeat:       db.prepare("UPDATE taken_seats SET seat = ? WHERE flight_id = ? AND seat = ?"),
    movePassenger:  db.prepare("UPDATE passengers SET seat = ? WHERE seat = ? AND booking_ref IN (SELECT ref FROM bookings WHERE flight_id = ? AND status = 'Confirmed')"),
    releaseSeats:   db.prepare("DELETE FROM taken_seats WHERE booking_ref = ?"),

    userByEmail:    db.prepare("SELECT * FROM users WHERE email = ?"),
    userById:       db.prepare("SELECT id, name, email, role FROM users WHERE id = ?"),
    users:          db.prepare("SELECT id, name, email, role FROM users ORDER BY role DESC, name"),
    insertUser:     db.prepare("INSERT INTO users (name, email, role, salt, hash) VALUES (?, ?, ?, ?, ?)"),

    insertSession:  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"),
    session:        db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?"),
    deleteSession:  db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
    purgeSessions:  db.prepare("DELETE FROM sessions WHERE expires_at < ?"),

    bookingsAll:    db.prepare("SELECT b.*, u.email FROM bookings b JOIN users u ON u.id = b.user_id ORDER BY b.created_at"),
    bookingsFor:    db.prepare("SELECT b.*, u.email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.user_id = ? ORDER BY b.created_at"),
    booking:        db.prepare("SELECT b.*, u.email FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.ref = ?"),
    refExists:      db.prepare("SELECT 1 FROM bookings WHERE ref = ?"),
    insertBooking:  db.prepare("INSERT INTO bookings (ref, flight_id, user_id, status, fare, fees, total, created_at) VALUES (?, ?, ?, 'Confirmed', ?, ?, ?, ?)"),
    insertPax:      db.prepare("INSERT INTO passengers (booking_ref, seat, name) VALUES (?, ?, ?)"),
    paxFor:         db.prepare("SELECT seat, name FROM passengers WHERE booking_ref = ?"),
    allPax:         db.prepare("SELECT booking_ref, seat, name FROM passengers"),
    cancelBooking:  db.prepare("UPDATE bookings SET status = 'Cancelled', cancelled_at = ? WHERE ref = ? AND status = 'Confirmed'")
  };

  /* ---------- Flights ---------- */
  function shapeFlight(row, taken) {
    return { ...row, taken, booked: taken.length };
  }
  function listFlights() {
    const taken = {};
    for (const t of q.allTaken.all()) (taken[t.flight_id] = taken[t.flight_id] || []).push(t.seat);
    return q.flights.all().map(f => shapeFlight(f, taken[f.id] || []));
  }
  function getFlight(id) {
    const row = q.flight.get(id);
    return row ? shapeFlight(row, q.takenFor.all(id).map(t => t.seat)) : null;
  }
  const addFlight = transaction(f => { q.insertFlight.run(f); });

  // Capacity lowered: move any sold seat that no longer exists into a free
  // seat, and update the passenger record that owns it, in one transaction.
  const updateFlight = transaction((id, changes) => {
    const f = getFlight(id);
    if (!f) return false;
    q.updateFlight.run({ ...changes, id });
    if (changes.capacity < f.capacity) {
      const valid = new Set(seatLabels(changes.capacity));
      const keep = f.taken.filter(s => valid.has(s));
      const moving = f.taken.filter(s => !valid.has(s));
      const free = [...valid].filter(s => !keep.includes(s));
      moving.forEach((s, i) => {
        q.moveSeat.run(free[i], id, s);
        q.movePassenger.run(free[i], s, id);
      });
    }
    return true;
  });

  function addDays(iso, n) {
    const d = new Date(iso + "T12:00");
    d.setDate(d.getDate() + n);
    return d.toLocaleDateString("en-CA");
  }
  function seedFlights() {
    const today = todayISO();
    for (const f of SEED_FLIGHTS) {
      const { booked, day, ...row } = f;
      q.insertFlight.run({ ...row, date: addDays(today, day) });
      for (const seat of sampleTakenSeats(f.id, f.capacity, booked)) q.takeSeat.run(f.id, seat, null);
    }
  }
  // Staff "reset demo data": flights back to the sample schedule, bookings removed, accounts kept.
  const resetDemoData = transaction(() => {
    db.exec("DELETE FROM passengers; DELETE FROM taken_seats; DELETE FROM bookings; DELETE FROM flights;");
    seedFlights();
  });

  /* ---------- Users and sessions ---------- */
  function createUser(name, email, password, role = "traveler") {
    const salt = newSalt();
    const info = q.insertUser.run(name, email, role, salt, hashPassword(password, salt));
    return q.userById.get(info.lastInsertRowid);
  }
  function checkLogin(email, password) {
    const u = q.userByEmail.get(email);
    const ok = passwordMatches(password, u ? u.salt : DUMMY.salt, u ? u.hash : DUMMY.hash);
    return u && ok ? q.userById.get(u.id) : null;
  }
  const tokenHash = token => crypto.createHash("sha256").update(token).digest("hex");
  function createSession(userId, ttlMs) {
    const token = crypto.randomBytes(32).toString("hex");
    q.purgeSessions.run(Date.now());
    q.insertSession.run(tokenHash(token), userId, Date.now() + ttlMs);
    return token;
  }
  function userForSession(token) {
    if (!token) return null;
    const s = q.session.get(tokenHash(token));
    if (!s || s.expires_at < Date.now()) return null;
    return q.userById.get(s.user_id) || null;
  }
  function endSession(token) { if (token) q.deleteSession.run(tokenHash(token)); }

  /* ---------- Bookings (BOOK-1, BOOK-2, BOOK-3, UI-2) ---------- */
  function shapeBookings(rows) {
    const pax = {};
    for (const p of q.allPax.all()) (pax[p.booking_ref] = pax[p.booking_ref] || []).push({ seat: p.seat, name: p.name });
    return rows.map(b => ({
      ref: b.ref, flightId: b.flight_id, email: b.email, status: b.status,
      fare: b.fare, fees: b.fees, total: b.total, createdAt: b.created_at, cancelledAt: b.cancelled_at,
      passengers: (pax[b.ref] || []).sort((a, c) => rowOf(a.seat) - rowOf(c.seat) || a.seat.localeCompare(c.seat))
    }));
  }
  function bookingsVisibleTo(user) {
    return shapeBookings(user.role === "staff" ? q.bookingsAll.all() : q.bookingsFor.all(user.id));
  }
  function getBooking(ref) { const b = q.booking.get(ref); return b ? shapeBookings([b])[0] : null; }
  function newRef() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let ref;
    do { ref = Array.from(crypto.randomBytes(6), n => chars[n % chars.length]).join(""); } while (q.refExists.get(ref));
    return ref;
  }

  // The availability check and the seat inserts run in one transaction. If a
  // seat was sold in the meantime, the taken_seats primary key rejects the
  // insert, the whole booking is rolled back and nothing is half-saved.
  const createBooking = transaction((flight, passengers, user) => {
    const ref = newRef();
    const fare = passengers.length * flight.price;
    const fees = passengers.filter(p => rowOf(p.seat) <= 3).length * SEAT_FEE;
    q.insertBooking.run(ref, flight.id, user.id, fare, fees, fare + fees, new Date().toISOString());
    for (const p of passengers) {
      q.takeSeat.run(flight.id, p.seat, ref);
      q.insertPax.run(ref, p.seat, p.name);
    }
    return ref;
  });

  // Only a Confirmed booking can move to Cancelled, so cancelling twice
  // never releases the seats twice.
  const cancelBooking = transaction(ref => {
    const changed = q.cancelBooking.run(new Date().toISOString(), ref).changes;
    if (changed) q.releaseSeats.run(ref);
    return changed === 1;
  });

  /* ---------- Reports (REP-1, REP-2) ----------
     Sprint 2 built the staff reports in the browser from every booking.
     The database now does the joining and adding up, and the browser only
     receives the finished report. */
  const r = {
    manifest: db.prepare(`
      SELECT p.seat, p.name, b.ref, u.email
      FROM passengers p
      JOIN bookings b ON b.ref = p.booking_ref
      JOIN users u    ON u.id = b.user_id
      WHERE b.flight_id = ? AND b.status = 'Confirmed'`),
    routes: db.prepare(`
      WITH f AS (
        SELECT f.origin, f.destination, f.capacity, f.price,
               (SELECT COUNT(*) FROM taken_seats t WHERE t.flight_id = f.id) AS sold
        FROM flights f
        WHERE (:from IS NULL OR f.date >= :from) AND (:to IS NULL OR f.date <= :to)
      )
      SELECT origin, destination, COUNT(*) AS flights, SUM(sold) AS seats,
             SUM(capacity) AS capacity, SUM(sold * price) AS revenue
      FROM f
      GROUP BY origin, destination
      ORDER BY seats DESC, origin, destination`)
  };
  function passengerList(flightId) {
    const flight = getFlight(flightId);
    if (!flight) return null;
    const passengers = r.manifest.all(flightId).map(p => ({ ...p }))
      .sort((a, c) => rowOf(a.seat) - rowOf(c.seat) || a.seat.localeCompare(c.seat));
    return { flight, passengers, sampleSeats: flight.booked - passengers.length };
  }
  function routeReport(from, to) {
    const routes = r.routes.all({ from: from || null, to: to || null }).map(x => ({ ...x }));
    const sum = k => routes.reduce((n, x) => n + x[k], 0);
    const capacity = sum("capacity"), seats = sum("seats");
    return {
      from: from || null, to: to || null, routes,
      totals: { flights: sum("flights"), seats, capacity, revenue: sum("revenue"), filled: capacity ? Math.round(seats / capacity * 100) : 0 }
    };
  }

  /* ---------- First run ---------- */
  if (!db.prepare("SELECT 1 FROM flights LIMIT 1").get() && !db.prepare("SELECT 1 FROM bookings LIMIT 1").get()) {
    transaction(seedFlights)();
  }
  for (const u of SEED_USERS) if (!q.userByEmail.get(u.email)) createUser(u.name, u.email, u.password, u.role);

  return {
    db, listFlights, getFlight, addFlight, updateFlight, resetDemoData,
    createUser, checkLogin, createSession, userForSession, endSession, users: () => q.users.all(),
    userExists: email => !!q.userByEmail.get(email),
    bookingsVisibleTo, getBooking, createBooking, cancelBooking,
    passengerList, routeReport
  };
}

module.exports = { openDatabase };
