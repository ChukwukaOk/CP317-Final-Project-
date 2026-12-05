# SkyLine – Flight Reservation System

**CP317A Group 18 – Final Submission**

SkyLine is a web app for booking domestic flights in Canada. Travelers search for flights, pick their seats, book and manage their trips. Airline staff manage the flight schedule, see who is on each flight and run booking reports.

It is a client–server app: the pages are HTML, CSS and JavaScript, and they talk to a Node.js (Express) server that stores everything in a SQLite database.

---

## Requirements

- **Node.js 22.13 or newer.** Check with `node -v`. Download the LTS version from [nodejs.org](https://nodejs.org) if you need it.
- A current browser (Chrome, Safari, Firefox or Edge).

Nothing else is needed. The database uses Node's built-in SQLite module, so `npm install` only downloads Express.

## Quick start

```bash
cd skyline
npm install        # first time only
npm start
```

Then open **http://localhost:3000** in the browser. Leave the terminal open while you use the site, and press `Control + C` to stop the server.

Open the site through that address. Double-clicking `index.html` won't work, because the pages need the server.

## Test accounts

| Role | Email | Password |
|---|---|---|
| Traveler | `traveler@test.com` | `test123` |
| Airline staff | `staff@test.com` | `staff123` |

You can also create your own traveler account with **Create an account** on the sign-in page. New accounts are always travelers; staff accounts can't be created from the website.

## Sample data (database seed)

The first time the server starts, it creates the database at `data/skyline.db` and fills it with:

- **16 sample flights** between Toronto (YYZ), Montréal (YUL), Ottawa (YOW), Halifax (YHZ), Calgary (YYC) and Vancouver (YVR). Their dates are counted from the day the database is created, so they are always in the future.
- **Some seats already sold** on each flight, so the seat maps and reports have data. A few flights are fully booked.
- **The two test accounts** above.

To put the sample data back at any time:

```bash
npm run reset
```

This removes all bookings and restores the sample flights, dated from today. Accounts people created are kept. Staff can do the same from the website with **Reset demo data** on the Flights page.

To start completely fresh, stop the server and delete the `data` folder. It's recreated on the next start.

## Main features

**Travelers**
- Create an account, sign in and sign out
- Search one-way flights by route and date, or browse popular routes and every upcoming flight
- See flight details: times with time zones, duration, price and seats left
- Pick up to 4 seats on a seat map, enter a name for each passenger and confirm the booking
- View bookings under Upcoming, Past and Cancelled, open a booking's details, and cancel an upcoming booking

**Airline staff**
- Add flights and edit them, with checks for invalid or duplicate details
- See the confirmed passenger list for any flight
- Run the route report (seats booked, revenue, seats filled, most booked routes) for a date range
- Export the passenger list or the route report as a CSV file for Excel
- See every account and its role

**Security**
- Passwords are stored as salted scrypt hashes, never as typed
- Sessions use an HttpOnly cookie that page scripts can't read
- Every server route checks who is signed in and what they're allowed to do
- After 5 wrong passwords for the same email from the same address, sign-in for that email pauses for 15 minutes
- A seat can never be sold twice: the database rejects a duplicate seat even if two people confirm at the same moment

## Running the tests

```bash
npm test
```

This runs 22 automated tests covering sign-in, access rules, flight management, booking, cancelling, reports, CSV export, the sign-in limit and the health check. They use a separate in-memory database, so they never change your data.

## Settings (optional)

Copy `.env.example` to `.env` to change any of these. Without a `.env` file, the defaults are used.

| Setting | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `HOST` | `localhost` | Use `0.0.0.0` on a hosting service |
| `SKYLINE_DB` | `data/skyline.db` | Where the database file is saved |
| `TRUST_PROXY` | off | Set to `1` behind an HTTPS host, so the sign-in cookie is marked Secure |

## Project structure

```
skyline/
├── server.js            Express server: pages, API routes, sign-in and access checks
├── db.js                SQLite database: tables, sample data, queries and transactions
├── public/
│   ├── index.html       All pages (single-page app)
│   ├── styles.css       Styling
│   ├── script.js        Page logic; gets its data from the API
│   └── shared.js        Rules used by both the browser and the server
├── scripts/reset-db.js  Restores the sample data (npm run reset)
├── tests/api.test.js    Automated tests (npm test)
├── .env.example         Optional settings
└── data/skyline.db      The database, created on first start
```

## API

| Method | Route | Who can use it |
|---|---|---|
| POST | `/api/register`, `/api/login`, `/api/logout` | Anyone |
| GET | `/api/me` | Anyone (returns `null` when signed out) |
| GET | `/api/health` | Anyone (health check for hosting) |
| GET | `/api/flights` | Signed in |
| POST | `/api/flights` | Staff |
| PUT | `/api/flights/:id` | Staff |
| GET | `/api/bookings` | Signed in (travelers get only their own) |
| GET | `/api/bookings/:ref` | The traveler who made it, or staff |
| POST | `/api/bookings` | Signed in |
| POST | `/api/bookings/:ref/cancel` | The traveler who made it |
| GET | `/api/users` | Staff |
| POST | `/api/admin/reset` | Staff |
| GET | `/api/reports/passengers/:id` and `/:id/csv` | Staff |
| GET | `/api/reports/routes?from=&to=` and `/routes/csv` | Staff |

## Troubleshooting

| Problem | Fix |
|---|---|
| `node: command not found` or `No such built-in module: node:sqlite` | Install Node.js 22.13 or newer, then open a new terminal |
| `Could not read package.json` | The terminal isn't in the `skyline` folder. `cd` into the folder that has `package.json` |
| `EADDRINUSE` | Port 3000 is in use. Run `PORT=3001 npm start` and open http://localhost:3001 |
| Only departed flights show up | The database is from an older run. Run `npm run reset` |
| "Too many sign-in attempts" | Wait 15 minutes, or stop and restart the server to clear it |
| "Can't reach the SkyLine server" | The server isn't running. Run `npm start` and open http://localhost:3000 |
