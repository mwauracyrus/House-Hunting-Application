// Usage: node make-admin.js user@example.com [--revoke]
// Run on the server (e.g. `docker compose exec houserent node make-admin.js you@example.com`). The user must already have an account.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const [email, flag] = process.argv.slice(2);
if (!email) { console.error('Usage: node make-admin.js <email> [--revoke]'); process.exit(1); }
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'houserent.db'));
try { db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0'); } catch {}
const r = db.prepare('UPDATE users SET is_admin=? WHERE email=?').run(flag === '--revoke' ? 0 : 1, email.toLowerCase());
console.log(r.changes ? `${email} is ${flag === '--revoke' ? 'no longer' : 'now'} an admin.` : `No account found for ${email}. Sign up first.`);
process.exit(r.changes ? 0 : 1);
