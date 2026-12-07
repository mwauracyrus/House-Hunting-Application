# Deploying House Hunting

Target: one small Linux server (VPS) running Docker, with automatic HTTPS from Caddy.
2 GB RAM and 20 GB disk is plenty to start. Ubuntu 24.04 is assumed.

## 0. What you need (your choices)
- **Server: DigitalOcean Droplet.** Basic, Ubuntu 24.04 LTS, **1 vCPU / 2 GB RAM / 50 GB disk (about $12/month)**. Region: **Frankfurt** or **London** (nearest to Kenya). Choose SSH key login when creating it. Turn on the paid **Backups** option too if you want weekly whole-server snapshots.
- **Domain: a `.co.ke`**, bought from a KENIC-accredited registrar (for example Truehost, which advertises .co.ke at about KSh 999/year; compare a couple, prices and renewals vary). Pay by M-Pesa. Anyone can register one; no business papers needed.
- **Email: your Gmail (mwauracyrus57@gmail.com)** sending through Gmail SMTP with an App Password:
  1. Turn on 2-Step Verification on the Google account.
  2. Google Account > Security > App passwords > create one named "House Hunting".
  3. Put it in `.env` as shown in `.env.example` (`@` written as `%40`).
  Gmail allows roughly 500 emails/day, enough to start. Emails will come from your personal Gmail address, and that address is also shown on the Privacy/Terms pages. Later, switch to an address on your own domain (e.g. Zoho Mail free plan or Brevo) by changing only `SMTP_URL`, `MAIL_FROM` and `CONTACT_EMAIL`.

## 1. Point the domain
In the registrar's DNS panel, add records pointing to the Droplet's public IP (shown in the DigitalOcean dashboard):
- `A  @    <server IP>`
- `A  www  <server IP>`
Wait a few minutes (use https://dnschecker.org).

## 2. Prepare the server (once)
```bash
ssh root@<server IP>
apt update && apt -y upgrade
adduser deploy && usermod -aG sudo deploy
curl -fsSL https://get.docker.com | sh && usermod -aG docker deploy
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```
Log back in as `deploy` (ideally with an SSH key, then disable password login).

## 3. Get the code on the server
Easiest: push the project to your (private) GitHub repo, then on the server
`git clone https://github.com/mwauracyrus/House-Hunting-Application.git ~/app`
(Or copy the folder with `scp -r`.)

## 4. Configure and start
```bash
cd ~/app/deploy
cp .env.example .env && nano .env        # set DOMAIN, SMTP_URL, emails
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
docker compose -f docker-compose.prod.yml logs -f      # Ctrl+C to leave
```
Open `https://your-domain`. Caddy fetches the HTTPS certificate on its own (needs ports 80/443 open and DNS already pointing at the server).

## 5. Make yourself admin
Sign up on the site, verify your email, then:
```bash
docker compose -f docker-compose.prod.yml exec houserent node make-admin.js you@example.com
```

## 6. Backups (do not skip)
```bash
chmod +x backup.sh && ./backup.sh
crontab -e     # add:  15 2 * * *  cd /home/deploy/app/deploy && ./backup.sh >> backup.log 2>&1
```
Copy `backups/` off the server regularly (e.g. `rclone` to Google Drive / S3, or `scp` to your PC). A backup on the same disk is not a backup if the server dies. Also enable your VPS provider's snapshots.

**Restore:** stop the app, extract the archive into the `houserent-data` volume (`snapshot.db` becomes `houserent.db`, `uploads/` stays), start again.

## 7. Updating the app
```bash
cd ~/app && git pull
cd deploy && docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```
Data lives in the volume, so rebuilding does not touch it.

## 8. Checklist before going public
- [ ] HTTPS works, and http:// redirects to it
- [ ] Sign up -> verification email arrives (check spam; set SPF/DKIM at your mail provider)
- [ ] Password reset email arrives
- [ ] You are admin; a test listing + photo + map pin works
- [ ] `./backup.sh` produced a file, and you tested a restore once
- [ ] `CONTACT_EMAIL` set; Privacy Policy and Terms reviewed (consider a lawyer)
- [ ] Registered with the Office of the Data Protection Commissioner (Kenya) if required for you
- [ ] OpenStreetMap tiles: fine for a small site; at high traffic use a paid tile provider (see OSM tile usage policy)

## Limits to know
- SQLite means **one app instance**. That is fine for thousands of users; do not scale to several containers. If you outgrow it, move to PostgreSQL.
- Rate limiting is in memory (resets on restart) and per instance.
- Photos are stored on the server disk (in the volume).

## Cheaper/easier alternatives
Platforms like Railway, Render or Fly.io can run the same Dockerfile: attach a persistent volume at `/data`, set `BASE_URL`, `SMTP_URL`, `TRUST_PROXY=1`, and keep a single instance. The VPS route above is the cheapest and gives you full control.
