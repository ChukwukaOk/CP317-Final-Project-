"use strict";

/* Puts the database back to the sample data: the sample flight schedule
   (dated from today) and the two test accounts. Bookings are removed;
   accounts people created are kept. Run with: npm run reset */

const fs = require("fs");
const path = require("path");
const ENV_FILE = path.join(__dirname, "..", ".env");
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const { openDatabase } = require("../db");
const store = openDatabase();
store.resetDemoData();
const flights = store.listFlights();
console.log(`Database reset: ${flights.length} sample flights from ${flights[0].date} to ${flights[flights.length - 1].date}, no bookings.`);
console.log("Test accounts: traveler@test.com / test123 and staff@test.com / staff123");
store.db.close();
