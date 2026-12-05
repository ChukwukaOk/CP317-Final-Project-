"use strict";

/* Automated API tests for Sprint 2. Run with: npm test
   Each test file gets a fresh in-memory database, so the real data in
   data/skyline.db is never touched. */

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../server");
const { openDatabase } = require("../db");

let server, base, store;
// A date 40 days from now, so tests never go stale.
const LATER = (() => { const d = new Date(); d.setDate(d.getDate() + 40); return d.toLocaleDateString("en-CA"); })();

test.before(async () => {
  store = openDatabase(":memory:");
  server = createApp(store).listen(0);
  await new Promise(r => server.once("listening", r));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

// A tiny client that remembers its session cookie, like a browser tab.
function client() {
  let cookie = "";
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers };
  };
  Object.defineProperty(call, "cookie", { get: () => cookie });
  return call;
}
async function signedIn(email, password) {
  const c = client();
  const r = await c("POST", "/api/login", { email, password });
  assert.equal(r.status, 200);
  return c;
}
const traveler = () => signedIn("traveler@test.com", "test123");
const staff = () => signedIn("staff@test.com", "staff123");
async function newTraveler(email) {
  const c = client();
  assert.equal((await c("POST", "/api/register", { name: "Second Traveler", email, password: "secret1" })).status, 201);
  return c;
}
async function freeSeats(c, flightId, n) {
  const f = (await c("GET", "/api/flights")).data.flights.find(x => x.id === flightId);
  return require("../public/shared.js").seatLabels(f.capacity).filter(s => !f.taken.includes(s)).slice(0, n);
}

/* ---------- AUTH-1 ---------- */
test("AUTH-1: wrong email and wrong password get the same generic error", async () => {
  const c = client();
  const a = await c("POST", "/api/login", { email: "nobody@test.com", password: "test123" });
  const b = await c("POST", "/api/login", { email: "traveler@test.com", password: "wrong" });
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.equal(a.data.error, b.data.error);
});

test("AUTH-1: session cookie is HttpOnly and the password is never stored as typed", async () => {
  const c = client();
  const r = await c("POST", "/api/login", { email: "traveler@test.com", password: "test123" });
  assert.match(r.headers.get("set-cookie"), /HttpOnly/);
  const row = store.db.prepare("SELECT salt, hash FROM users WHERE email = ?").get("traveler@test.com");
  assert.notEqual(row.hash, "test123");
  assert.equal(row.hash.length, 128);
});

test("AUTH-1: duplicate email is rejected and new accounts are always travelers", async () => {
  const c = client();
  const dup = await c("POST", "/api/register", { name: "X", email: "traveler@test.com", password: "secret1" });
  assert.equal(dup.status, 400);
  const made = await c("POST", "/api/register", { name: "Sneaky", email: "sneaky@test.com", password: "secret1", role: "staff" });
  assert.equal(made.status, 201);
  assert.equal(made.data.user.role, "traveler");
});

test("AUTH-1: signing out ends the session on the server", async () => {
  const c = await traveler();
  assert.equal((await c("GET", "/api/flights")).status, 200);
  await c("POST", "/api/logout");
  assert.equal((await c("GET", "/api/flights")).status, 401);
});

test("Access: signed-out users and travelers can't use staff routes", async () => {
  assert.equal((await client()("GET", "/api/flights")).status, 401);
  const t = await traveler();
  assert.equal((await t("GET", "/api/users")).status, 403);
  assert.equal((await t("POST", "/api/admin/reset")).status, 403);
  assert.equal((await t("POST", "/api/flights", { id: "AC999" })).status, 403);
});

/* ---------- FLT-1 ---------- */
test("FLT-1: server rejects invalid flights even if the form is bypassed", async () => {
  const s = await staff();
  const r = await s("POST", "/api/flights", { id: "AC101", origin: "YYZ", destination: "YYZ", date: "2000-01-01", depart: "25:00", arrive: "10:00", price: -5, capacity: 0 });
  assert.equal(r.status, 400);
  const fields = r.data.errors.map(e => e.field);
  for (const f of ["f-id", "f-dest", "f-date", "f-depart", "f-price", "f-capacity"]) assert.ok(fields.includes(f), f);
});

test("FLT-1: a new flight is visible to travelers right away", async () => {
  const s = await staff();
  const r = await s("POST", "/api/flights", { id: "AC777", origin: "YYZ", destination: "YVR", date: LATER, depart: "09:00", arrive: "11:20", price: 299, capacity: 60 });
  assert.equal(r.status, 201);
  const t = await traveler();
  assert.ok((await t("GET", "/api/flights")).data.flights.some(f => f.id === "AC777"));
});

test("FLT-1: capacity can't go below seats sold, and lowering it moves passengers without losing bookings", async () => {
  const s = await staff();
  await s("POST", "/api/flights", { id: "AC778", origin: "YYZ", destination: "YUL", date: LATER, depart: "09:00", arrive: "10:15", price: 150, capacity: 30 });
  const t = await traveler();
  const b = await t("POST", "/api/bookings", { flightId: "AC778", passengers: [{ seat: "5F", name: "Back Row" }] });
  assert.equal(b.status, 201);
  const tooLow = await s("PUT", "/api/flights/AC778", { origin: "YYZ", destination: "YUL", date: LATER, depart: "09:00", arrive: "10:15", price: 150, capacity: 0 });
  assert.equal(tooLow.status, 400);
  const ok = await s("PUT", "/api/flights/AC778", { origin: "YYZ", destination: "YUL", date: LATER, depart: "09:00", arrive: "10:15", price: 150, capacity: 12 });
  assert.equal(ok.status, 200);
  const mine = (await t("GET", "/api/bookings")).data.bookings.find(x => x.ref === b.data.booking.ref);
  const seat = mine.passengers[0].seat;
  assert.notEqual(seat, "5F");
  assert.ok(ok.data.flight.taken.includes(seat));
  assert.equal(ok.data.flight.booked, 1);
});

/* ---------- BOOK-1 ---------- */
test("BOOK-1: booking saves seats, passengers and totals", async () => {
  const t = await traveler();
  const [a, b] = await freeSeats(t, "AC610", 2);
  const r = await t("POST", "/api/bookings", { flightId: "AC610", passengers: [{ seat: a, name: "Ada One" }, { seat: b, name: "Bo Two" }] });
  assert.equal(r.status, 201);
  assert.match(r.data.booking.ref, /^[A-Z2-9]{6}$/);
  assert.equal(r.data.booking.passengers.length, 2);
  const f = (await t("GET", "/api/flights")).data.flights.find(x => x.id === "AC610");
  assert.ok(f.taken.includes(a) && f.taken.includes(b));
});

test("BOOK-1: two travelers confirming the same seat at the same time: exactly one wins", async () => {
  const t1 = await traveler(), t2 = await newTraveler("race@test.com");
  const [seat] = await freeSeats(t1, "AC604", 1);
  const results = await Promise.all([
    t1("POST", "/api/bookings", { flightId: "AC604", passengers: [{ seat, name: "First" }] }),
    t2("POST", "/api/bookings", { flightId: "AC604", passengers: [{ seat, name: "Second" }] })
  ]);
  const codes = results.map(r => r.status).sort();
  assert.deepEqual(codes, [201, 409]);
  const owners = store.db.prepare("SELECT COUNT(*) n FROM taken_seats WHERE flight_id = 'AC604' AND seat = ?").get(seat);
  assert.equal(owners.n, 1);
});

test("BOOK-1: the database itself refuses a seat that's already sold, and rolls the whole booking back", async () => {
  const flight = store.getFlight("AC610");
  const user = store.checkLogin("traveler@test.com", "test123");
  const taken = flight.taken[0], free = require("../public/shared.js").seatLabels(flight.capacity).find(s => !flight.taken.includes(s));
  const before = store.db.prepare("SELECT COUNT(*) n FROM bookings").get().n;
  // Skip the server's pre-check and go straight to the database.
  assert.throws(() => store.createBooking(flight, [{ seat: free, name: "Ok" }, { seat: taken, name: "Clash" }], user), e => (e.errcode & 0xff) === 19);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM bookings").get().n, before);
  assert.ok(!store.getFlight("AC610").taken.includes(free), "the free seat was released by the rollback");
});

test("BOOK-1: invalid requests are rejected (no seats, too many, fake seat, missing name, full flight)", async () => {
  const t = await traveler();
  const seats = await freeSeats(t, "AC610", 5);
  assert.equal((await t("POST", "/api/bookings", { flightId: "AC610", passengers: [] })).status, 400);
  assert.equal((await t("POST", "/api/bookings", { flightId: "AC610", passengers: seats.map(s => ({ seat: s, name: "N" })) })).status, 400);
  assert.equal((await t("POST", "/api/bookings", { flightId: "AC610", passengers: [{ seat: "99Z", name: "N" }] })).status, 400);
  assert.equal((await t("POST", "/api/bookings", { flightId: "AC610", passengers: [{ seat: seats[0], name: "" }] })).status, 400);
  assert.equal((await t("POST", "/api/bookings", { flightId: "AC205", passengers: [{ seat: "1A", name: "N" }] })).status, 409);
});

/* ---------- BOOK-2 ---------- */
test("BOOK-2: cancelling releases the seats once; cancelling again changes nothing", async () => {
  const t = await traveler();
  const [seat] = await freeSeats(t, "PD440", 1);
  const before = (await t("GET", "/api/flights")).data.flights.find(x => x.id === "PD440").booked;
  const b = await t("POST", "/api/bookings", { flightId: "PD440", passengers: [{ seat, name: "Cancel Me" }] });
  assert.equal((await t("POST", `/api/bookings/${b.data.booking.ref}/cancel`)).data.ok, true);
  assert.equal((await t("POST", `/api/bookings/${b.data.booking.ref}/cancel`)).data.already, true);
  const after = (await t("GET", "/api/flights")).data.flights.find(x => x.id === "PD440");
  assert.equal(after.booked, before);
  assert.ok(!after.taken.includes(seat));
});

/* ---------- BOOK-3 and UI-2 ---------- */
test("BOOK-3 / UI-2: travelers only see and can only act on their own bookings", async () => {
  const owner = await traveler(), other = await newTraveler("other@test.com");
  const [seat] = await freeSeats(owner, "AC207", 1);
  const b = (await owner("POST", "/api/bookings", { flightId: "AC207", passengers: [{ seat, name: "Owner" }] })).data.booking;
  assert.equal((await other("GET", `/api/bookings/${b.ref}`)).status, 404);
  assert.equal((await other("POST", `/api/bookings/${b.ref}/cancel`)).status, 404);
  assert.ok(!(await other("GET", "/api/bookings")).data.bookings.some(x => x.ref === b.ref));
  assert.equal((await owner("GET", `/api/bookings/${b.ref}`)).status, 200);
  const s = await staff();
  assert.ok((await s("GET", "/api/bookings")).data.bookings.some(x => x.ref === b.ref));
});

test("Data persists in the database across server restarts", async () => {
  const path = require("path"), os = require("os"), fs = require("fs");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "skyline-")), "test.db");
  const first = openDatabase(file);
  const u = first.createUser("Persist", "persist@test.com", "secret1");
  first.db.close();
  const second = openDatabase(file);
  assert.ok(second.checkLogin("persist@test.com", "secret1"));
  assert.equal(second.checkLogin("persist@test.com", "secret1").id, u.id);
  second.db.close();
});

/* =====================================================================
   Sprint 3
   ===================================================================== */

test("Sample data: every seeded flight is in the future, whatever day the tests run", () => {
  const fresh = openDatabase(":memory:");
  const today = new Date().toLocaleDateString("en-CA");
  assert.ok(fresh.listFlights().every(f => f.date > today));
  fresh.db.close();
});

test("REP-1: passenger list comes from the database, staff only, and leaves out cancelled bookings", async () => {
  const t = await traveler(), s = await staff();
  const [a, b] = await freeSeats(t, "WS620", 2);
  const keep = (await t("POST", "/api/bookings", { flightId: "WS620", passengers: [{ seat: a, name: "Kept Passenger" }] })).data.booking;
  const gone = (await t("POST", "/api/bookings", { flightId: "WS620", passengers: [{ seat: b, name: "Cancelled Passenger" }] })).data.booking;
  await t("POST", `/api/bookings/${gone.ref}/cancel`);

  assert.equal((await t("GET", "/api/reports/passengers/WS620")).status, 403);
  const r = await s("GET", "/api/reports/passengers/WS620");
  assert.equal(r.status, 200);
  const names = r.data.passengers.map(p => p.name);
  assert.ok(names.includes("Kept Passenger"));
  assert.ok(!names.includes("Cancelled Passenger"));
  assert.equal(r.data.passengers.find(p => p.name === "Kept Passenger").ref, keep.ref);
  assert.equal(r.data.sampleSeats + r.data.passengers.length, r.data.flight.booked);
  assert.equal((await s("GET", "/api/reports/passengers/NOPE1")).status, 404);
});

test("REP-2: route report totals match the flights, and the date filter is applied on the server", async () => {
  const s = await staff();
  const all = (await s("GET", "/api/reports/routes")).data;
  const flights = store.listFlights();
  assert.equal(all.totals.flights, flights.length);
  assert.equal(all.totals.seats, flights.reduce((n, f) => n + f.booked, 0));
  assert.equal(all.totals.revenue, flights.reduce((n, f) => n + f.booked * f.price, 0));
  assert.ok(all.routes.every((x, i, a) => i === 0 || a[i - 1].seats >= x.seats), "ranked by seats");

  const day = flights[0].date;
  const one = (await s("GET", `/api/reports/routes?from=${day}&to=${day}`)).data;
  assert.equal(one.totals.flights, flights.filter(f => f.date === day).length);

  assert.equal((await s("GET", "/api/reports/routes?from=yesterday")).status, 400);
  assert.equal((await s("GET", `/api/reports/routes?from=${LATER}&to=${day}`)).status, 400);
  assert.equal((await (await traveler())("GET", "/api/reports/routes")).status, 403);
});

test("CSV export: downloads as a file, staff only, and formula-like names can't run in a spreadsheet", async () => {
  const t = await traveler(), s = await staff();
  const [seat] = await freeSeats(t, "PD247", 1);
  await t("POST", "/api/bookings", { flightId: "PD247", passengers: [{ seat, name: '=HYPERLINK("http://evil.test","Click")' }] });

  const res = await fetch(base + "/api/reports/passengers/PD247/csv", { headers: { Cookie: s.cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.match(res.headers.get("content-disposition"), /attachment; filename="PD247-.*-passengers\.csv"/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], "starts with a byte-order mark so Excel reads accents correctly");
  const text = bytes.toString("utf8");
  assert.match(text, /^\uFEFF"Flight","Date","Seat","Passenger"/);
  assert.ok(text.includes(`"'=HYPERLINK(""http://evil.test"",""Click"")"`), "formula is neutralised and quotes are escaped");

  const routes = await fetch(base + "/api/reports/routes/csv", { headers: { Cookie: s.cookie } });
  assert.equal(routes.status, 200);
  assert.equal((await routes.text()).trim().split("\r\n").length, 1 + (await s("GET", "/api/reports/routes")).data.routes.length);
  assert.equal((await fetch(base + "/api/reports/routes/csv", { headers: { Cookie: t.cookie } })).status, 403);
});

test("Sign-in: 5 wrong passwords lock that email for 15 minutes from that address, without revealing the password", async () => {
  const c = client();
  await c("POST", "/api/register", { name: "Lock Test", email: "lock@test.com", password: "secret1" });
  for (let i = 0; i < 5; i++) assert.equal((await c("POST", "/api/login", { email: "lock@test.com", password: "wrong" })).status, 401);
  const blocked = await c("POST", "/api/login", { email: "lock@test.com", password: "secret1" });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /Too many sign-in attempts/);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  // Other accounts are unaffected.
  assert.equal((await c("POST", "/api/login", { email: "traveler@test.com", password: "test123" })).status, 200);
});

test("Sign-in: a successful sign-in clears earlier failed attempts", async () => {
  const c = client();
  for (let i = 0; i < 4; i++) await c("POST", "/api/login", { email: "staff@test.com", password: "wrong" });
  assert.equal((await c("POST", "/api/login", { email: "staff@test.com", password: "staff123" })).status, 200);
  for (let i = 0; i < 4; i++) await c("POST", "/api/login", { email: "staff@test.com", password: "wrong" });
  assert.equal((await c("POST", "/api/login", { email: "staff@test.com", password: "staff123" })).status, 200);
});

test("Deployment: health check reports the server and database are up", async () => {
  const r = await client()("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});
