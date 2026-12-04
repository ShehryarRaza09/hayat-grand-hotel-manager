# Hotel Manager

A rebuilt hotel management system: front desk, bookings, restaurant POS, purchase,
accounts, banking, assets, CRM, SMS and reports. It has two roles, **Admin** and
**Manager**, and changes sync live between their screens.

- **Backend:** Python 3.10+ · FastAPI · SQLite (one file, nothing to install)
- **Frontend:** plain HTML/CSS/JavaScript. No build step and no outside CDN. Light and dark themes.
- **Live sync:** Server-Sent Events. When one user saves something, the other user's open page refreshes and shows a notice.

---

## 1. Run it on one computer (to try it)

```
setup.bat          (one time: installs packages, creates data\FIRST-LOGIN.txt)
run.bat            (starts the server)
```
Open <http://127.0.0.1:8000> and sign in with the details in `data\FIRST-LOGIN.txt`.
Each user must choose a new password at first sign-in. **Delete that file afterwards.**

To fill an empty system with fictional sample data (useful for a demo):
```
.venv\Scripts\python backend\manage.py demo
```

## 2. Put it online for the two computers (recommended)

This replaces the old "type the server's IP address" setup. The app runs on a
server with a proper domain and HTTPS, and both computers open it like a normal website.

1. Rent a small VPS (1 vCPU / 1 GB is plenty), Ubuntu 22.04+ or Windows Server.
2. Point a domain at it, for example `manage.yourhotel.pk`.
3. Copy this folder there, then run `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`.
4. Create `.env` from `.env.example` and set `HM_SECURE_COOKIES=1` and `HM_TRUST_PROXY=1`.
5. Put **Caddy** in front. It gets an HTTPS certificate automatically. `/etc/caddy/Caddyfile`:
   ```
   manage.yourhotel.pk {
       reverse_proxy 127.0.0.1:8000
   }
   ```
6. Run the app as a service (Linux `systemd` example, `/etc/systemd/system/hotel.service`):
   ```
   [Service]
   WorkingDirectory=/opt/hotel-manager
   ExecStart=/opt/hotel-manager/.venv/bin/python backend/app.py
   Restart=always
   User=hotel
   [Install]
   WantedBy=multi-user.target
   ```
   Then `systemctl enable --now hotel caddy`.
7. Open the site on the **Admin computer** first and sign in as admin. Then do the same on the **Manager computer** as manager.
   Each account's first computer is approved automatically (see below).

Keeping it on a PC inside the hotel instead works too. Set `HM_HOST=0.0.0.0` and open
`http://<that-pc-name>:8000` from the other computer. Use HTTPS if it is reachable from outside.

## 2a. Put it online with Vercel + Turso

Vercel runs the app; Turso holds the database (Vercel can't keep files).
Live sync works by each screen checking for changes every 4 seconds.

1. **Turso** (turso.tech) → create a database in region **Mumbai (aws-ap-south-1)**.
   Copy its URL (`libsql://….turso.io`) and create a database token.
2. **Vercel** → Add New → Project → import this GitHub repository → Deploy.
   The region is already set to Mumbai (`bom1`) in `vercel.json`.
3. Vercel → Project → Settings → **Environment Variables**, add:

   | Name | Value |
   |---|---|
   | `TURSO_DATABASE_URL` | the libsql:// URL |
   | `TURSO_AUTH_TOKEN` | the Turso token |
   | `HM_DATA_KEY` | a new key: `python -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"` — **keep a copy safe**, without it guest ID numbers can't be read |
   | `HM_ADMIN_PASSWORD` | first admin password (12+ chars, upper+lower case, numbers) |
   | `HM_MANAGER_PASSWORD` | first manager password (8+ chars, letters+numbers) |
   | `HM_HOTEL_NAME` | Hayat Grand |

4. Deployments → ⋯ → **Redeploy**. Open the site, sign in as admin first
   (that browser becomes the approved admin computer), then the manager.

The first passwords are only used when the database is empty; change them in
the app afterwards. **Recovery / maintenance**: put the two `TURSO_…` lines in
`.env` on your own computer and run `python backend/manage.py reset-password admin`
(or `approve-devices`, `backup`).

## 3. Security

| | Admin | Manager |
|---|---|---|
| Sees / changes | everything | only sections ticked in **User Role Setup** |
| Password rule | 12+ chars, upper + lower + number | 8+ chars, letters + numbers |
| Password hashing | scrypt N=2¹⁵ | scrypt N=2¹⁴ |
| Session | 8 h, signs out after 30 min idle | 12 h shift, signs out after 2 h idle |
| CNIC / NID | full number | masked (`•••••-•••••••-1234`) |
| Revenue, prices, P&L | yes | only if "Revenue figures" is allowed |
| 2-step code (authenticator app) | can be made mandatory | optional |

- **Approved computers only.** Each account's first computer is trusted automatically. Any other
  computer that signs in waits under *User Management → Approved Computers* until the admin approves it.
  The admin can also revoke a computer there, which signs it out at once.
- CNIC/NID numbers are **encrypted** in the database (AES-256-GCM). The key is in `data/secret.key`
  (or `HM_DATA_KEY`). **Back it up separately.**
- After 5 wrong passwords an account locks for 15 minutes. Each network address is limited to 10 sign-in attempts per 5 minutes.
- Every sign-in, failed sign-in and change goes into the **Activity Log** (admin only).
- Cookies are HttpOnly and SameSite=Strict, every change needs a CSRF token, and the server sends a strict
  Content-Security-Policy and other security headers.

**Locked out?** Run these on the server:
```
python backend/manage.py reset-password admin       # prints a new temporary password
python backend/manage.py approve-devices admin      # approves the admin's waiting computers
python backend/manage.py device-lock off            # emergency: turn computer approval off
```

## 4. Backups
```
python backend/manage.py backup        # saves data/backups/hotel-YYYYMMDD-HHMMSS.db
```
Schedule this daily (Windows Task Scheduler or `cron`). Copy the backups and `data/secret.key` off the server.

## 5. Adding new data later

Simple lists that only need list / add / edit / delete screens (room types, menu items,
suppliers, assets…) are described in `backend/resources.py`. To add a new one:

1. Add a `CREATE TABLE` to `backend/db.py`.
2. Add an entry to `RESOURCES` in `backend/resources.py`: title, permission section and fields.
3. Add a menu link `#/r/<name>` in `frontend/assets/js/main.js`.

The new section then gets search, paging, CSV export, printing, role checks and live sync automatically.
Dashboard figures and trends are worked out from the bookings, sales and transactions
tables, so new data shows up in the charts as soon as it is entered.

## 6. Where things are

```
backend/
  app.py        web server, security headers
  db.py         database tables (the full data model)
  security.py   passwords, sessions, approved computers, encryption, 2-step codes, role permissions
  auth.py       sign-in, users, roles, computers, settings, activity log, live-event stream
  hotel.py      front desk, bookings, POS, purchase, accounts, banking, reports, dashboard, SMS
  resources.py  generic list/add/edit/delete screens
  seed.py       first-run setup + demo data
  manage.py     maintenance commands
frontend/
  index.html, assets/app.css
  assets/js/    core.js (API, icons, dialogs) · ui.js (tables, forms, charts) · main.js (menu, router)
  assets/js/pages/  front · bookings · ops (restaurant & purchase) · money (accounts, banking, reports) · admin
```
