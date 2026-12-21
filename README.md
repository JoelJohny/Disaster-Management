# DisasterAid

A web-based disaster relief coordination system. Victims in a flood-affected district
submit geo-tagged help requests; volunteers whose skills suit them are alerted and claim
them; donors pledge money and supplies and follow them to the camp they reach;
administrators approve volunteers, run the relief camps and their stock, and report on the
response.

Built as an MCA final-semester project around the Kerala Floods scenario.
Angular 20 + Express 5 + MySQL 8, served from a single origin.

---

## What it does

**Victims** see the active disaster in their district, the nearest open relief camp with a
real distance, and their own open-request count. They submit a help request through a
validated multi-step form that captures their GPS position (falling back to the district
when a device cannot give one), send a one-tap SOS, watch the status timeline update, and
leave feedback once it is resolved.

**Volunteers** register with their skills — medical, first aid, boat operator, swimmer,
driver and so on — and wait for admin approval. They are alerted to new requests their
skills suit inside the radius they will travel, and see the open queue ranked by skill
match, urgency and distance (from their district or their live position). Victim contact
details and exact location stay hidden until a volunteer accepts — at which point exactly
one volunteer gets the task, with directions. They log progress, hours, and a completion
note through an enforced status lifecycle.

**Donors** see what each camp is short of, pledge money or supplies against it, and follow
every donation from pledge to receipt at a camp to that camp's stock. Nothing is charged on
the site; an administrator confirms a donation when it arrives.

**Administrators** approve volunteers, manage users and disaster events (including
resolving them), and assign requests with candidates ranked by matching skills. They run
the relief camps — occupancy, and stock received, distributed, counted and transferred
between camps through an append-only ledger — receive donations and record walk-ins, watch
a live map of every open request and camp, read a full audit log with IP addresses, and
export six analytical reports as CSV.

## Screens

| | |
|---|---|
| ![Victim dashboard](docs/screenshots/03-victim-dashboard.png) **Victim dashboard** — active disaster, nearest open camp, SOS | ![Submit a request](docs/screenshots/04-victim-submit-request.png) **Request wizard** — validated step by step |
| ![Volunteer available tasks](docs/screenshots/12-volunteer-available-tasks.png) **Open requests** — by urgency and distance, contact withheld | ![Admin dashboard](docs/screenshots/17-admin-dashboard.png) **Admin dashboard** — live response metrics |

[**docs/SCREENS.md**](docs/SCREENS.md) walks through all 32 screens — every route, dialog,
and wizard step — captured from the running stack with Playwright.

## Engineering notes

The parts of this build that are more than CRUD:

- **One volunteer per request, guaranteed by the database.** Ten simultaneous claims on the
  same request produce exactly one `201` and nine `409`s. MySQL has no partial indexes, so
  `assignments` carries a generated column that is `NULL` unless the assignment is live, and
  a `UNIQUE` index over it — NULLs compare as distinct, so unlimited closed assignments
  coexist with at most one open one. The constraint lives in the schema, not in an
  `if` statement. `npm run race` demonstrates it.
- **Authorization fails closed.** `requireAuth` is mounted on the entire `/api/v1` router
  with an explicit public allowlist, so a route added later without a thought about security
  is protected by default rather than exposed by default.
- **Personal data is released on acceptance, not on listing.** A victim's name, phone, and
  exact address — the typed landmark included — are not in the open-requests payload at
  all, and its distances are measured to a point snapped to a ~1 km grid, so distances from
  chosen origins cannot locate a household. Hiding them in the UI would not be security.
- **Append-only audit trail.** The application database account is granted `SELECT` and
  `INSERT` on `request_status_events`, `audit_logs` and `stock_movements`, but never
  `UPDATE` or `DELETE`, so rewriting history fails at the engine. Every audit row carries the
  caller's IP address, taken from the request context rather than threaded through services.
- **Stock cannot go negative.** `camp_inventory.quantity` has a `CHECK (quantity >= 0)`, and
  every change goes through one function that locks the stock line, writes the ledger row
  with the balance it leaves, and alerts administrators when an item drops below its
  minimum. Handing out more than a camp holds is refused with what is actually there; a
  donation cannot be received twice, so a camp is never credited twice for one delivery.
- **Skill matching is a join.** `category_skills` maps each kind of request to the skills
  that help with it; one correlated subquery against `volunteer_skills` ranks the queue,
  filters it, orders the admin's assign dialog, and decides who is alerted to a new request.
- **Location is honest about how good it is.** The request form shows the pin on a map. A
  device fix is refined for several seconds rather than taking the first coarse reading,
  drawn inside its accuracy circle, and graded — a laptop guessing to ±3 km is asked to move
  the pin, not thanked for "your location", and fills in nothing from it. A pin placed or
  dragged by hand is stored as `PIN`, a device fix as `GPS` with its accuracy, no point at
  all as `DISTRICT` (drawn as an area, never a pin). OpenStreetMap's Nominatim, called from
  the server within its usage policy, names the real district and street and finds
  landmarks by name; offline or with `GEOCODER=off` everything falls back to the district
  table.
- **Distances are measured from somewhere real.** Volunteers save a base on the map; the
  queue, the travel radius and skill alerts measure from it, or from a live position they
  share. A victim's saved home is what an SOS falls back to when the phone cannot find
  them. Every distance on screen says what it is measured from.
- **An SOS gets out without mobile data.** The app opens from the phone's own copy and
  remembers who is signed in. An SOS that cannot reach the server is kept on the phone and
  sent the moment the connection returns; meanwhile the offline card writes it as a text with
  the GPS position, which a gateway phone forwards to `POST /api/v1/sms/inbound`. Critical
  requests are texted to the matched volunteers, who accept by replying `YES <number>`
  through the same atomic claim, and one emergency arriving both ways is filed once. A
  "Call 112" button covers a phone that can only make calls. See
  [docs/offline-sos](docs/offline-sos/offline-sos.html) and the `SMS_*` settings in
  `.env.example`.
- **A GPS fix is personal data.** The exact point is released on the same terms as the
  victim's phone number.
- **Single origin, no CORS.** Express serves the built Angular bundle, so the session is one
  `httpOnly` first-party cookie and cross-origin credential handling never arises.
- **Disaster status is derived, never stored.** `ACTIVE` / `UPCOMING` / `PAST` is computed
  from dates on read, so it cannot drift out of agreement with them.

## Stack

| Layer | Choice |
|---|---|
| Frontend | Angular 20 (standalone components, signals, lazy routes), Tailwind CSS 4 |
| Backend | Express 5 on Node 24, TypeScript ESM |
| Database | MySQL 8, raw `mysql2` with parameterised queries |
| Auth | JWT in an `httpOnly` cookie, bcrypt hashing, role guards |
| Validation | Zod contracts shared by client and server (`packages/contracts`) |
| Maps | Leaflet with OpenStreetMap tiles (the map background needs a network; markers do not) |
| Tests | Vitest + Supertest — 87 integration tests across 18 suites |

18 tables · 56 API endpoints · four roles.

## Quick start

Requires Node 24 (see `.nvmrc`) and Docker.

```bash
git clone https://github.com/JoelJohny/Disaster-Management.git
cd Disaster-Management
npm ci

cp .env.example .env        # defaults work as-is for local development
npm run db:up               # MySQL on :3307, Adminer on :8081, schema + seed auto-loaded
npm run dev                 # API on :3000, Angular dev server on :4200
```

Open <http://localhost:4200>. The Angular dev server proxies `/api` to the backend, so the
app is same-origin in development too.

To run it the way it is demonstrated — one process, no dev server:

```bash
npm run build && npm start  # everything on http://localhost:3000
```

### Demo accounts

All seeded accounts use the password `Password@123`.

| Role | Email |
|---|---|
| Admin | `admin@drms.local` |
| Volunteer (approved; first aid, boat operator) | `arun@drms.local` |
| Volunteer (approved; medical professional) | `sneha@drms.local` |
| Volunteer (pending approval) | `meera@drms.local` |
| Victim | `priya@drms.local` |
| Donor | `lakshmi@drms.local`, `thomas@drms.local` |

The seed data is a Kerala Floods scenario: 12 users, 20 help requests (most with a GPS fix),
12 assignments, four disaster events, six relief camps with real coordinates, twelve relief
items stocked at four camps with ten shortages, eight donations at every stage, and the
56-line stock ledger behind it all. Volunteer rating and hour totals, and every camp's
stock, are computed in the seed from the rows beneath them, so the figures on screen agree
with the data.

**Upgrading a database created before GPS, inventory and donations were added:** run
`db/migrations/001-gps-location.sql`, then `002-logistics.sql` (and, locally,
`002-local-grants.sql`), then `003-location-pins.sql`. Or `npm run db:reset` to rebuild with
the full demo data.

### Other scripts

```bash
npm test          # backend integration suite
npm run race      # ten parallel claims against one request
npm run db:reset  # drop and reseed
npm run db:down   # stop containers
```

## Project layout

```
backend/            Express API — routes, services, repositories, middleware
  src/routes/       28 endpoints, one router, auth mounted over all of it
  src/services/     business rules, including the atomic claim transaction
  src/tests/        Supertest integration suite
frontend/           Angular 20 application
  src/app/features/ per-role screens (victim, volunteer, admin)
  src/app/core/     auth store, guards, HTTP interceptors
packages/contracts/ Zod schemas and types shared by both sides
db/                 schema, privilege grants, seed data
docs/               design documents (see below)
```

## Documentation

| Document | What it covers |
|---|---|
| [docs/HOW-TO-RUN-FOR-KIDS.md](docs/HOW-TO-RUN-FOR-KIDS.md) | How to run it, in the simplest possible words |
| [docs/SCREENS.md](docs/SCREENS.md) | Every screen in the running app, with screenshots |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Deploying to Railway: Docker image, database setup, verification |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Cold start, daily start, reset, and what to do when something breaks |
| [docs/API.md](docs/API.md) | All 28 endpoints, auth flow, error model |
| [docs/DATABASE.md](docs/DATABASE.md) | The 13 tables, the atomic-claim guarantee, MySQL-specific decisions |
| [docs/FRONTEND.md](docs/FRONTEND.md) | Per-screen wiring, signal-store and typed-form patterns |
| [docs/DEVENV.md](docs/DEVENV.md) | docker-compose, npm scripts, same-origin setup |
| [docs/user-map.html](docs/user-map.html) | Visual route map, access-control matrix, status lifecycle — open in a browser |
| [docs/PLAN.md](docs/PLAN.md) | Scope, schedule, risks |

## Security note

This is a demonstration project. The seeded accounts above are public and share a known
password, and `.env.example` ships a development-only JWT secret. Any deployment reachable
by anyone else needs a fresh `JWT_SECRET`, a seed without the published credentials, and
`NODE_ENV=production` so the session cookie is issued with `Secure`.

## License

MIT — see [LICENSE](LICENSE).
