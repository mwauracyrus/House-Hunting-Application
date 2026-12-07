# House Hunting
Owners list vacant houses; renters search (list or map), save favourites and message owners.

Run: `npm install && npm start` → http://localhost:3000  (Node 22.13+; uses built-in node:sqlite)

Environment variables
- `PORT` (3000), `DB_FILE`, `UPLOAD_DIR`
- `BASE_URL` – public URL used in email links (default http://localhost:3000)
- `SMTP_URL` – e.g. `smtps://user:pass@smtp.example.com` to send real email. Without it, emails are
  printed to the console and saved in the `outbox` table (so password-reset links appear in the server log).
- `MAIL_FROM` – sender address

Maps use Leaflet + OpenStreetMap tiles, and address lookup uses Nominatim (both need internet in the browser).

## Deploying
Docker: `docker compose up -d --build` (data lives in the `houserent-data` volume: database + photos).
Any container host works (Fly.io, Railway, Render, a VPS): mount a persistent disk at `/data`, then set
`BASE_URL` (your public https address), `SMTP_URL`, `MAIL_FROM`, and `TRUST_PROXY=1` (host's proxy/load balancer).
Put it behind HTTPS; with an https `BASE_URL` cookies are marked Secure and HSTS is sent.
Health check: `GET /healthz`. Back up by copying `/data` (stop the app or use `sqlite3 .backup` for a consistent DB copy).
Keep to one running instance (SQLite file + in-memory rate limits).

## Admin
Create an account normally, then on the server run `node make-admin.js you@example.com`
(Docker: `docker compose exec houserent node make-admin.js you@example.com`; add `--revoke` to remove).
Admins get an **Admin** link: review reports, hide/unhide or delete listings, suspend/reinstate or delete users.
Hidden listings and suspended owners disappear from public search; every admin action is recorded in the `admin_log` table.

## Email verification, accounts and legal pages
- New accounts must verify their email before listing homes or sending messages **when real email sending is on** (`SMTP_URL` set).
  Without `SMTP_URL`, accounts are verified automatically so nobody is locked out. `REQUIRE_EMAIL_VERIFICATION=1` forces it on
  (links then appear in `docker compose logs`); `=0` forces it off. Accounts created before this feature stay verified.
- Users can change their password and delete their account from **My account** (click your name in the top bar).
- `/#/privacy` and `/#/terms` contain a plain-English Privacy Policy and Terms of Use. They are a starting template, **not legal advice**:
  have them reviewed, and set `CONTACT_EMAIL` so users know who to contact (and check ODPC registration requirements).

## Deploying
See `deploy/DEPLOY.md` (VPS + Docker + automatic HTTPS).
