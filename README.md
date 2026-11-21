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
