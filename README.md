# LAKE TRANS – Fleet Monitoring

Private English-language fleet portal. The 101 truck/trailer registration records from the supplied `trucks.xlsx` are preloaded into SQLite.

## Features
- Driver login using the exact registered truck identifier and a shared driver password.
- Separate `ADMIN` account.
- Driver-only update submission (location, destination, status, notes).
- Administrator dashboard with latest report per truck, status counts, delayed-report indicator, truck activation/deactivation, adding trucks, and CSV export.
- SQLite persistence and server-side sessions.
- Basic security headers, login rate limiting, CSRF token validation, HTTP-only session cookie.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set strong private values for `SESSION_SECRET`, `ADMIN_PASSWORD`, and `DRIVER_SHARED_PASSWORD`.
4. Run `npm install` then `npm start`.
5. Open `http://localhost:3000`.

Do not commit `.env` or share passwords in chat. Configure secrets in the hosting provider's private environment-variable settings. Use HTTPS in production and persistent disk storage for the `data/` folder; otherwise SQLite records and sessions may be lost on redeploy.

## Production deployment checklist
- Deploy this folder or Docker image to a Node.js host.
- Set the three environment variables privately in the host dashboard.
- Attach persistent storage mounted at `/app/data`.
- Enable HTTPS and confirm secure cookies work behind the host's proxy.
- Test admin login, a driver login, driver update submission, admin visibility, CSV export, and backups before inviting drivers.
- Set regular database backups and restrict administrator access.

## Important security note
A shared driver password means anyone who knows it can submit an update for any truck number they can log into. For stronger accountability, migrate to unique driver passwords or one-time access codes. The administrator password must be kept private and should be different from the shared driver password.

## Data source
`trucks.json` contains the 101 registration entries extracted from the supplied workbook. The workbook's registration values include paired truck/trailer identifiers (for example `KDR336Y/ZC4980`); they have been retained as supplied apart from trimming surrounding whitespace.
