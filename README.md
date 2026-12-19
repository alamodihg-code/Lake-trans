# LAKE TRANS – Fleet Monitoring 2027

Private English-language fleet portal. This updated package includes the approved Driver Portal and Admin Dashboard changes.

## Included changes
- Login no longer has an application-level attempt limit or temporary lockout. Drivers still sign in with their registered truck number and the existing shared driver password; administrators keep the existing admin username and password. Existing environment password values do not need to change.
- Driver update form includes **Days at Current Location** and the eight approved statuses: In-transit, Border, At Customer, Returning back, Depot, Workshop, Waiting Mileage, Broken-down.
- Admin dashboard keeps **Registered Trucks** and adds one count card for each of the eight statuses. Counts are based on each truck's latest update for the current Kenya calendar day.
- Latest Truck Updates columns: Truck, Location, Days, Destination, Status, Last Update. Days is the number entered by the driver.
- Manage Trucks displays **Updated Today** or **No Update Today** for each registered truck.
- Admin dashboard refreshes automatically every 30 seconds.
- Daily updates are permanently deleted after Kenya midnight (EAT, UTC+3). No historical update archive is kept. Registered truck records remain. A periodic server cleanup runs every minute and cleanup also runs when dashboard/update data is requested.
- CSV export contains the current day's updates only, including Days.
- Existing SQLite databases are upgraded automatically to add the Days column without deleting truck registrations.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set strong private values for `SESSION_SECRET`, `ADMIN_PASSWORD`, and `DRIVER_SHARED_PASSWORD`.
4. Run `npm install` then `npm start`.
5. Open `http://localhost:3000`.

Do not commit `.env` or share passwords in chat. Configure secrets in the hosting provider's private environment-variable settings.

## Deploying on Render
1. Sign in to Render and open the existing Lake Trans web service.
2. Open **Settings** and check the service's connected Git repository and branch.
3. Replace the repository contents with this package's `lake-trans-fleet` folder contents, commit, and push to the connected branch. If deploying manually, create a new deploy from the updated repository.
4. Confirm **Build Command** is `npm install` and **Start Command** is `npm start`.
5. In **Environment**, keep the existing `SESSION_SECRET`, `ADMIN_PASSWORD`, and `DRIVER_SHARED_PASSWORD` values unchanged. Do not paste secrets into source files.
6. Confirm a persistent disk is attached and mounted at `/app/data` (the app stores SQLite data in its `data` folder). Do not remove or replace the existing disk; that could erase registered trucks and app data.
7. Deploy, wait for the service to become **Live**, then test an admin login and a driver login.

If the service is not connected to a Git repository, upload/deploy the project using the deployment method already configured for that Render service; do not create a second service unless you intend to change the website URL.

## Important data behavior
Updates are permanently deleted at the start of each new calendar day in Kenya. This deletion cannot be undone and there is intentionally no update-history archive. Registered truck records are not deleted by the daily cleanup. Keep the persistent disk enabled.

## Security
Login attempts are not rate-limited in this version, as requested. The truck-number and password check, administrator separation, authenticated sessions, and CSRF protection remain enabled. Because repeated attempts are not limited, anyone who knows or guesses the shared driver password may be able to access a registered truck account. Keep the password private and change it in the hosting environment if it is exposed.
