"use strict";

/* =====================================================================
   SHARED RULES
   Loaded by the browser (script tag) and by the server (require), so the
   seat, date and flight-validation rules are written once and both sides
   agree on them.
   ===================================================================== */

(function (root) {
  const SEAT_FEE = 40;       // extra legroom, rows 1–3
  const MAX_SEATS = 4;       // per booking

  // Standard-time UTC offsets (Nov–Dec), used for flight duration.
  const AIRPORTS = {
    YYZ: { city: "Toronto",   tzName: "Eastern Time",  offset: -5 },
    YUL: { city: "Montréal",  tzName: "Eastern Time",  offset: -5 },
    YOW: { city: "Ottawa",    tzName: "Eastern Time",  offset: -5 },
    YHZ: { city: "Halifax",   tzName: "Atlantic Time", offset: -4 },
    YYC: { city: "Calgary",   tzName: "Mountain Time", offset: -7 },
    YVR: { city: "Vancouver", tzName: "Pacific Time",  offset: -8 }
  };

  /* ---------- Seats ---------- */
  function seatLabels(capacity) {
    const out = [];
    for (let i = 0; i < capacity; i++) out.push(`${Math.floor(i / 6) + 1}${"ABCDEF"[i % 6]}`);
    return out;
  }
  function rowOf(seat) { return parseInt(seat, 10); }
  function seededRandom(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
  }
  // Seats already sold in the sample data get fixed positions on the map.
  function sampleTakenSeats(id, capacity, booked) {
    const seats = seatLabels(capacity), rnd = seededRandom(id);
    for (let i = seats.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
    return seats.slice(0, booked);
  }

  /* ---------- Dates ---------- */
  function todayISO() { return new Date().toLocaleDateString("en-CA"); }
  function nowKey() { const d = new Date(); return `${todayISO()}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
  function departed(f) { return `${f.date}T${f.depart}` <= nowKey(); }
  function seatsLeft(f) { return Math.max(0, f.capacity - f.booked); }

  /* ---------- Flight validation (FLT-1) ----------
     d = submitted values, existing = the flight being edited (or null),
     idTaken = whether d.id is already used by another flight. */
  function validateFlight(d, existing, idTaken) {
    const errors = [], add = (field, message) => errors.push({ field, message });
    const isTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || "");
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(Date.parse(s + "T00:00"));
    if (!existing) {
      if (!/^[A-Z]{2}\d{3,4}$/.test(d.id || "")) add("f-id", "Flight number must be 2 letters followed by 3 or 4 digits, like AC123.");
      else if (idTaken) add("f-id", `${d.id} already exists. Edit it from the list instead.`);
    }
    if (!d.origin) add("f-origin", "Choose a departure airport.");
    else if (!AIRPORTS[d.origin]) add("f-origin", "Choose a departure airport from the list.");
    if (!d.destination) add("f-dest", "Choose a destination airport.");
    else if (!AIRPORTS[d.destination]) add("f-dest", "Choose a destination airport from the list.");
    if (d.origin && d.origin === d.destination) add("f-dest", "Departure and destination airports must be different.");
    if (!d.date) add("f-date", "Choose a date.");
    else if (!isDate(d.date)) add("f-date", "Enter a valid date.");
    else if (d.date < todayISO() && (!existing || d.date !== existing.date)) add("f-date", "Date can’t be in the past.");
    if (!d.depart) add("f-depart", "Enter a departure time.");
    else if (!isTime(d.depart)) add("f-depart", "Enter a valid departure time.");
    if (!d.arrive) add("f-arrive", "Enter an arrival time.");
    else if (!isTime(d.arrive)) add("f-arrive", "Enter a valid arrival time.");
    const price = Number(d.price);
    if (d.price === "" || d.price == null || !Number.isFinite(price) || price <= 0) add("f-price", "Enter a price above $0.");
    else if (price > 10000) add("f-price", "Price must be $10,000 or less.");
    const cap = Number(d.capacity);
    if (d.capacity === "" || d.capacity == null || !Number.isInteger(cap) || cap < 1) add("f-capacity", "Capacity must be a whole number of at least 1.");
    else if (cap > 300) add("f-capacity", "Capacity can’t be more than 300 seats.");
    else if (existing && cap < existing.booked) add("f-capacity", `Capacity can’t be lower than the ${existing.booked} seats already sold.`);
    return errors;
  }

  const Shared = { SEAT_FEE, MAX_SEATS, AIRPORTS, seatLabels, rowOf, sampleTakenSeats, todayISO, nowKey, departed, seatsLeft, validateFlight };
  if (typeof module !== "undefined" && module.exports) module.exports = Shared;
  else root.Shared = Shared;
})(typeof window !== "undefined" ? window : globalThis);
