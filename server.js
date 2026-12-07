const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'houserent.db'));
db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, phone TEXT DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner','renter')),
  salt TEXT NOT NULL, hash TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT DEFAULT '',
  address TEXT DEFAULT '', city TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'House',
  rent INTEGER NOT NULL, deposit INTEGER DEFAULT 0,
  beds REAL DEFAULT 0, baths REAL DEFAULT 0, sqft INTEGER DEFAULT 0,
  furnished INTEGER DEFAULT 0, pets INTEGER DEFAULT 0,
  available_from TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant','rented')),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  filename TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL, preferred_viewing TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, property_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id INTEGER NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reset_tokens (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, to_email TEXT, subject TEXT, body TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_prop_city ON properties(city);
CREATE INDEX IF NOT EXISTS idx_msg_inq ON messages(inquiry_id);
`);
const cols = db.prepare('PRAGMA table_info(properties)').all().map(c => c.name);
const addCol = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'suspended', 'INTEGER NOT NULL DEFAULT 0');
addCol('properties', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
const hadVerified = db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'email_verified');
addCol('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'terms_accepted_at', 'TEXT');
if (!hadVerified) db.exec('UPDATE users SET email_verified=1');   // accounts that existed before verification was added stay usable
db.exec(`CREATE TABLE IF NOT EXISTS verify_tokens (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);`);
db.exec(`CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (property_id, user_id)
);
CREATE TABLE IF NOT EXISTS admin_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL, target TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);`);
if (!cols.includes('lat')) db.exec('ALTER TABLE properties ADD COLUMN lat REAL');
if (!cols.includes('lng')) db.exec('ALTER TABLE properties ADD COLUMN lng REAL');
// any inquiry from before messaging existed becomes the first message of its thread
db.exec(`INSERT INTO messages (inquiry_id, sender_id, body, created_at)
  SELECT i.id, i.user_id, i.message, i.created_at FROM inquiries i WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.inquiry_id=i.id)`);

const TYPES = ['Single Room', 'Bedsitter', 'Studio', '1 Bedroom', '2 Bedroom', '3 Bedroom', '4 Bedroom', '5+ Bedroom'];
const BEDS = { 'Single Room': 0, 'Bedsitter': 0, 'Studio': 0, '1 Bedroom': 1, '2 Bedroom': 2, '3 Bedroom': 3, '4 Bedroom': 4, '5+ Bedroom': 5 };
const WATER = ['Included in rent', 'Paid separately (own bill)', 'Shared bill (split with tenants)'];
const ELECTRICITY = ['Included in rent', 'Prepaid tokens (own meter)', 'Shared meter (split with tenants)'];
const CONTACT_ROLES = ['Owner', 'Caretaker'];
const AMENITIES = ['Parking', 'Security / guard', 'Fenced compound', 'Gated estate', 'Balcony', 'Tiled floors', 'Water tank / borehole', 'WiFi ready', 'Own bathroom (ensuite)', 'Kitchen'];

// new columns for utilities + older listings that used the previous type names are moved onto the new size list
addCol('properties', 'water', "TEXT NOT NULL DEFAULT ''");
addCol('properties', 'electricity', "TEXT NOT NULL DEFAULT ''");
addCol('properties', 'other_charges', "TEXT NOT NULL DEFAULT ''");
addCol('properties', 'amenities', "TEXT NOT NULL DEFAULT ''");
// contact person for viewings (owner or caretaker); older listings start with the owner's account details
const hadContact = db.prepare('PRAGMA table_info(properties)').all().some(c => c.name === 'contact_phone');
addCol('properties', 'contact_role', "TEXT NOT NULL DEFAULT 'Owner'");
addCol('properties', 'contact_name', "TEXT NOT NULL DEFAULT ''");
addCol('properties', 'contact_phone', "TEXT NOT NULL DEFAULT ''");
if (!hadContact) db.exec("UPDATE properties SET contact_name=(SELECT name FROM users WHERE users.id=properties.owner_id), contact_phone=(SELECT phone FROM users WHERE users.id=properties.owner_id)");
db.prepare(`SELECT id, beds FROM properties WHERE type NOT IN (${TYPES.map(() => '?').join(',')})`).all(...TYPES).forEach(r => {
  const t = r.beds >= 5 ? '5+ Bedroom' : r.beds >= 1 ? `${Math.floor(r.beds)} Bedroom` : 'Single Room';
  db.prepare('UPDATE properties SET type=?, beds=? WHERE id=?').run(t, BEDS[t], r.id);
});
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const num = v => Math.max(0, Number(v) || 0);
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

// Email: real SMTP when SMTP_URL is set (e.g. smtps://user:pass@smtp.example.com), otherwise logged + saved to the outbox table.
const transporter = process.env.SMTP_URL ? require('nodemailer').createTransport(process.env.SMTP_URL) : null;
function sendMail(to, subject, text) {
  try {
    db.prepare('INSERT INTO outbox (to_email,subject,body) VALUES (?,?,?)').run(to, subject, text);
    if (transporter) {
      transporter.sendMail({ from: process.env.MAIL_FROM || 'House Hunting <no-reply@househunting.local>', to, subject, text })
        .catch(e => console.error('[mail] failed:', e.message));
    } else console.log(`[mail:dev] to=${to} | ${subject}\n${text}\n`);
  } catch (e) { console.error('[mail] error:', e.message); }
}

// Email verification is enforced when real email sending is configured (SMTP_URL), or when REQUIRE_EMAIL_VERIFICATION=1.
// REQUIRE_EMAIL_VERIFICATION=0 turns it off. Without email sending, new accounts are verified automatically so nobody gets locked out.
const VERIFY_REQUIRED = process.env.REQUIRE_EMAIL_VERIFICATION === '1' || (process.env.REQUIRE_EMAIL_VERIFICATION !== '0' && !!transporter);
const CONTACT_EMAIL = str(process.env.CONTACT_EMAIL || '', 200);
function sendVerification(u) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM verify_tokens WHERE user_id=?').run(u.id);
  db.prepare('INSERT INTO verify_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)')
    .run(crypto.createHash('sha256').update(token).digest('hex'), u.id, Date.now() + 24 * 60 * 60 * 1000);
  sendMail(u.email, 'Verify your House Hunting email', `Hi ${u.name},\n\nPlease confirm your email address (link valid for 24 hours):\n${BASE_URL}/#/verify/${token}\n\nIf you didn't create an account, ignore this email.`);
}

const hits = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 900000)) hits.delete(k); }, 600000).unref();
const limit = (max, winMs = 15 * 60 * 1000) => (req, res, next) => {
  const k = req.ip + req.path, now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < winMs);
  if (a.length >= max) return fail(res, 429, 'Too many attempts, please try again later');
  a.push(now); hits.set(k, a); next();
};

const PROD = process.env.NODE_ENV === 'production' || BASE_URL.startsWith('https://');
const SESSION_DAYS = 30;
const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY); // so rate limits see real client IPs behind a proxy
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // map tile servers (OpenStreetMap) refuse requests that carry no Referer
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; connect-src 'self' https://nominatim.openstreetmap.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if (PROD) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});
app.get('/healthz', (_req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });
app.use(express.json({ limit: '4mb' }));
app.use('/uploads', express.static(UPLOAD_DIR, { setHeaders: r => r.setHeader('X-Content-Type-Options', 'nosniff') }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- auth ----------
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]));
}
app.use((req, _res, next) => {
  const t = cookies(req).sid;
  req.user = t ? db.prepare('SELECT u.id,u.name,u.email,u.phone,u.role,u.is_admin,u.email_verified FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND u.suspended=0 AND s.created_at > datetime(\'now\', \'-' + SESSION_DAYS + ' days\')').get(t) : null;
  next();
});
const needUser = (req, res, next) => req.user ? next() : fail(res, 401, 'Please log in');
const needVerified = (req, res, next) => (!VERIFY_REQUIRED || req.user.email_verified) ? next() : fail(res, 403, 'Please verify your email address first. Check your inbox for the link.');
const needAdmin = (req, res, next) => req.user && req.user.is_admin ? next() : fail(res, 403, 'Admin only');
const needOwner = (req, res, next) => req.user && req.user.role === 'owner' ? next() : fail(res, 403, 'Owner account required');

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token,user_id) VALUES (?,?)').run(token, userId);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * SESSION_DAYS}${PROD ? '; Secure' : ''}`);
}

app.post('/api/register', limit(10), (req, res) => {
  const name = str(req.body.name, 100), email = str(req.body.email, 200).toLowerCase(), pw = String(req.body.password || '');
  const role = req.body.role === 'owner' ? 'owner' : 'renter';
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return fail(res, 400, 'Valid name and email required');
  if (pw.length < 8) return fail(res, 400, 'Password must be at least 8 characters');
  if (![true, 'true', 'on'].includes(req.body.agree)) return fail(res, 400, 'Please accept the Terms of Use and Privacy Policy');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return fail(res, 409, 'Email already registered');
  const salt = crypto.randomBytes(16).toString('hex');
  const r = db.prepare("INSERT INTO users (name,email,phone,role,salt,hash,email_verified,terms_accepted_at) VALUES (?,?,?,?,?,?,?,datetime('now'))")
    .run(name, email, str(req.body.phone, 40), role, salt, hashPw(pw, salt), VERIFY_REQUIRED ? 0 : 1);
  if (VERIFY_REQUIRED) sendVerification({ id: Number(r.lastInsertRowid), name, email });
  startSession(res, Number(r.lastInsertRowid));
  res.status(201).json({ id: Number(r.lastInsertRowid), name, email, role });
});

app.post('/api/login', limit(10), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(str(req.body.email, 200).toLowerCase());
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(String(req.body.password || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
  if (!ok) return fail(res, 401, 'Wrong email or password');
  if (u.suspended) return fail(res, 403, 'This account has been suspended');
  startSession(res, u.id);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role, is_admin: u.is_admin });
});

app.post('/api/forgot', limit(5), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(str(req.body.email, 200).toLowerCase());
  if (u) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM reset_tokens WHERE user_id=?').run(u.id);
    db.prepare('INSERT INTO reset_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)')
      .run(crypto.createHash('sha256').update(token).digest('hex'), u.id, Date.now() + 60 * 60 * 1000);
    sendMail(u.email, 'Reset your House Hunting password', `Hi ${u.name},\n\nUse this link within 1 hour to choose a new password:\n${BASE_URL}/#/reset/${token}\n\nIf you didn't ask for this, ignore this email.`);
  }
  res.json({ ok: true }); // same answer whether or not the email exists
});

app.post('/api/reset', limit(10), (req, res) => {
  const pw = String(req.body.password || '');
  if (pw.length < 8) return fail(res, 400, 'Password must be at least 8 characters');
  const h = crypto.createHash('sha256').update(String(req.body.token || '')).digest('hex');
  const t = db.prepare('SELECT * FROM reset_tokens WHERE token_hash=?').get(h);
  if (!t || t.expires_at < Date.now()) return fail(res, 400, 'This reset link is invalid or has expired');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hashPw(pw, salt), t.user_id);
  db.prepare('DELETE FROM reset_tokens WHERE user_id=?').run(t.user_id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(t.user_id); // sign out everywhere
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const t = cookies(req).sid;
  if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(t);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.status(204).end();
});

app.get('/api/me', (req, res) => res.json(req.user ? { ...req.user, verificationRequired: VERIFY_REQUIRED } : null));

app.post('/api/verify', limit(20), (req, res) => {
  const h = crypto.createHash('sha256').update(String(req.body.token || '')).digest('hex');
  const t = db.prepare('SELECT * FROM verify_tokens WHERE token_hash=?').get(h);
  if (!t || t.expires_at < Date.now()) return fail(res, 400, 'This verification link is invalid or has expired. Log in and request a new one.');
  db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(t.user_id);
  db.prepare('DELETE FROM verify_tokens WHERE user_id=?').run(t.user_id);
  res.json({ ok: true });
});

app.post('/api/resend-verification', needUser, limit(5), (req, res) => {
  if (!req.user.email_verified) sendVerification(req.user);
  res.json({ ok: true });
});

const checkPw = (userId, pw) => {
  const u = db.prepare('SELECT salt, hash FROM users WHERE id=?').get(userId);
  return !!u && crypto.timingSafeEqual(Buffer.from(hashPw(String(pw || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
};

app.post('/api/me/password', needUser, limit(10), (req, res) => {
  if (!checkPw(req.user.id, req.body.current)) return fail(res, 403, 'Your current password is wrong');
  const pw = String(req.body.password || '');
  if (pw.length < 8) return fail(res, 400, 'New password must be at least 8 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, hashPw(pw, salt), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(req.user.id, cookies(req).sid || '');   // sign out other devices
  res.json({ ok: true });
});

app.delete('/api/me', needUser, limit(10), (req, res) => {
  if (req.user.is_admin) return fail(res, 400, 'Admin accounts cannot be deleted here. Remove admin rights first: node make-admin.js <email> --revoke');
  if (!checkPw(req.user.id, req.body.password)) return fail(res, 403, 'Wrong password');
  db.prepare('SELECT id FROM properties WHERE owner_id=?').all(req.user.id).forEach(p => deleteProperty(p.id));   // also removes their photo files
  db.prepare('DELETE FROM users WHERE id=?').run(req.user.id);   // cascades: sessions, favorites, reports, messages, tokens
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.status(204).end();
});

// ---------- properties ----------
const withPhotos = rows => {
  const q = db.prepare('SELECT id, filename FROM photos WHERE property_id=? ORDER BY id');
  return rows.map(r => ({ ...r, photos: q.all(r.id).map(p => ({ id: p.id, url: '/uploads/' + p.filename })) }));
};

app.get('/api/properties', (req, res) => {
  const where = ["p.status='vacant'", 'p.hidden=0', 'u.suspended=0'], args = [];
  const { q, city, type, minRent, maxRent, beds, furnished, pets } = req.query;
  if (q) { where.push('(p.title LIKE ? OR p.address LIKE ? OR p.description LIKE ? OR p.city LIKE ?)'); const l = `%${str(q, 100)}%`; args.push(l, l, l, l); }
  if (city) { where.push('p.city LIKE ?'); args.push(`%${str(city, 100)}%`); }
  if (type && TYPES.includes(type)) { where.push('p.type=?'); args.push(type); }
  if (num(minRent)) { where.push('p.rent>=?'); args.push(num(minRent)); }
  if (num(maxRent)) { where.push('p.rent<=?'); args.push(num(maxRent)); }
  if (num(beds)) { where.push('p.beds>=?'); args.push(num(beds)); }
  if (req.query.waterIncluded === '1') where.push("p.water='Included in rent'");
  if (req.query.elecIncluded === '1') where.push("p.electricity='Included in rent'");
  if (furnished === '1') where.push('p.furnished=1');
  if (pets === '1') where.push('p.pets=1');
  const order = { rentAsc: 'p.rent ASC', rentDesc: 'p.rent DESC', sqft: 'p.sqft DESC' }[req.query.sort] || 'p.id DESC';
  const rows = db.prepare(`SELECT p.*, u.name AS owner_name FROM properties p JOIN users u ON u.id=p.owner_id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 100`).all(...args);
  res.json(withPhotos(rows));
});

app.get('/api/properties/mine', needOwner, (req, res) => {
  const rows = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM inquiries i WHERE i.property_id=p.id) AS inquiry_count FROM properties p WHERE owner_id=? ORDER BY id DESC`).all(req.user.id);
  res.json(withPhotos(rows));
});

app.get('/api/properties/:id', (req, res) => {
  const p = db.prepare('SELECT p.*, u.name AS owner_name, u.suspended AS owner_suspended FROM properties p JOIN users u ON u.id=p.owner_id WHERE p.id=?').get(req.params.id);
  const visible = p && p.status === 'vacant' && !p.hidden && !p.owner_suspended;
  if (!p || !(visible || (req.user && (req.user.id === p.owner_id || req.user.is_admin)))) return fail(res, 404, 'Not found');
  const out = withPhotos([p])[0];
  out.favorited = req.user ? !!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND property_id=?').get(req.user.id, p.id) : false;
  res.json(out);
});

function propData(b, requirePhone = false) {
  const d = {
    title: str(b.title, 150), description: str(b.description, 4000), address: str(b.address, 250), city: str(b.city, 100),
    type: b.type, rent: Math.round(num(b.rent)), deposit: Math.round(num(b.deposit)),
    beds: BEDS[b.type] ?? 0, baths: num(b.baths), sqft: Math.round(num(b.sqft)),
    water: WATER.includes(b.water) ? b.water : '', electricity: ELECTRICITY.includes(b.electricity) ? b.electricity : '',
    other_charges: str(b.other_charges, 300),
    contact_role: CONTACT_ROLES.includes(b.contact_role) ? b.contact_role : 'Owner',
    contact_name: str(b.contact_name, 100), contact_phone: str(b.contact_phone, 30),
    amenities: (Array.isArray(b.amenities) ? b.amenities : String(b.amenities || '').split(',')).filter(a => AMENITIES.includes(a)).join(','),
    furnished: b.furnished ? 1 : 0, pets: b.pets ? 1 : 0, available_from: str(b.available_from, 20),
    lat: null, lng: null,
  };
  const lat = Number(b.lat), lng = Number(b.lng);
  if (b.lat !== null && b.lat !== '' && b.lat !== undefined && b.lng !== null && b.lng !== '' && b.lng !== undefined
      && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) { d.lat = lat; d.lng = lng; }
  if (!d.title || !d.city || !d.rent) throw new Error('Title, location and monthly rent are required');
  if (requirePhone && !d.contact_phone) throw new Error('Please add a phone number renters can call (owner or caretaker)');
  if (d.contact_phone && !/^\+?[0-9][0-9 ()-]{6,19}$/.test(d.contact_phone)) throw new Error('Enter a valid phone number, e.g. 0712 345 678');
  if (!TYPES.includes(d.type)) throw new Error('Please choose the house size (e.g. Bedsitter, 1 Bedroom)');
  return d;
}

app.post('/api/properties', needOwner, needVerified, (req, res) => {
  try {
    const d = propData(req.body, true), cols = Object.keys(d);
    const r = db.prepare(`INSERT INTO properties (owner_id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`).run(req.user.id, ...cols.map(c => d[c]));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) { fail(res, 400, e.message); }
});

const ownProp = (req, res, next) => {
  const p = db.prepare('SELECT * FROM properties WHERE id=?').get(req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  if (p.owner_id !== req.user.id) return fail(res, 403, 'Not your property');
  req.prop = p; next();
};

app.put('/api/properties/:id', needOwner, ownProp, (req, res) => {
  try {
    const d = propData({ ...req.prop, ...req.body });
    if (req.body.status && ['vacant', 'rented'].includes(req.body.status)) d.status = req.body.status;
    const cols = Object.keys(d);
    db.prepare(`UPDATE properties SET ${cols.map(c => c + '=?').join(',')} WHERE id=?`).run(...cols.map(c => d[c]), req.prop.id);
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

function deleteProperty(id) {
  const files = db.prepare('SELECT filename FROM photos WHERE property_id=?').all(id);
  db.prepare('DELETE FROM properties WHERE id=?').run(id);
  files.forEach(f => fs.rmSync(path.join(UPLOAD_DIR, f.filename), { force: true }));
}
app.delete('/api/properties/:id', needOwner, ownProp, (req, res) => { deleteProperty(req.prop.id); res.status(204).end(); });

// ---------- photos ----------
const MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
app.post('/api/properties/:id/photos', needOwner, needVerified, ownProp, (req, res) => {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.data || ''));
  if (!m) return fail(res, 400, 'Image must be a JPEG, PNG or WebP');
  if (db.prepare('SELECT COUNT(*) c FROM photos WHERE property_id=?').get(req.prop.id).c >= 8) return fail(res, 400, 'Maximum 8 photos per property');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) return fail(res, 413, 'Image too large (max 3 MB)');
  const filename = crypto.randomBytes(16).toString('hex') + '.' + MIME[m[1]];
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  const r = db.prepare('INSERT INTO photos (property_id,filename) VALUES (?,?)').run(req.prop.id, filename);
  res.status(201).json({ id: Number(r.lastInsertRowid), url: '/uploads/' + filename });
});

app.delete('/api/properties/:id/photos/:pid', needOwner, ownProp, (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id=? AND property_id=?').get(req.params.pid, req.prop.id);
  if (!p) return fail(res, 404, 'Not found');
  db.prepare('DELETE FROM photos WHERE id=?').run(p.id);
  fs.rmSync(path.join(UPLOAD_DIR, p.filename), { force: true });
  res.status(204).end();
});

// ---------- messaging (an inquiry is a thread between one renter and the property's owner) ----------
const snippet = t => t.length > 300 ? t.slice(0, 300) + '…' : t;

app.post('/api/properties/:id/inquiries', needUser, needVerified, (req, res) => {
  const p = db.prepare("SELECT p.*, u.email AS owner_email, u.name AS owner_name FROM properties p JOIN users u ON u.id=p.owner_id WHERE p.id=? AND p.status='vacant' AND p.hidden=0 AND u.suspended=0").get(req.params.id);
  if (!p) return fail(res, 404, 'Property not available');
  if (p.owner_id === req.user.id) return fail(res, 400, 'You cannot message yourself');
  if (req.user.role !== 'renter') return fail(res, 403, 'Only renter accounts can send inquiries');
  const message = str(req.body.message, 2000);
  if (!message) return fail(res, 400, 'Message is required');
  const viewing = str(req.body.preferred_viewing, 40);
  let inq = db.prepare('SELECT id FROM inquiries WHERE property_id=? AND user_id=?').get(p.id, req.user.id);
  if (!inq) {
    const r = db.prepare('INSERT INTO inquiries (property_id,user_id,message,preferred_viewing) VALUES (?,?,?,?)').run(p.id, req.user.id, message, viewing);
    inq = { id: Number(r.lastInsertRowid) };
  } else if (viewing) db.prepare('UPDATE inquiries SET preferred_viewing=? WHERE id=?').run(viewing, inq.id);
  const body = viewing ? `${message}\n\n(Preferred viewing: ${viewing.replace('T', ' ')})` : message;
  db.prepare('INSERT INTO messages (inquiry_id,sender_id,body) VALUES (?,?,?)').run(inq.id, req.user.id, body);
  sendMail(p.owner_email, `New inquiry about "${p.title}"`, `${req.user.name} wrote:\n\n${snippet(body)}\n\nReply here: ${BASE_URL}/#/messages/${inq.id}`);
  res.status(201).json({ ok: true, thread: inq.id });
});

const threadSelect = `SELECT i.id, i.property_id, i.user_id AS renter_id, p.owner_id, p.title,
    r.name AS renter_name, r.email AS renter_email, r.phone AS renter_phone, o.name AS owner_name, o.email AS owner_email, o.phone AS owner_phone
  FROM inquiries i JOIN properties p ON p.id=i.property_id JOIN users r ON r.id=i.user_id JOIN users o ON o.id=p.owner_id`;
const canSee = (t, u) => t && (t.renter_id === u.id || t.owner_id === u.id);

app.get('/api/threads', needUser, (req, res) => {
  const rows = db.prepare(`${threadSelect} WHERE i.user_id=? OR p.owner_id=?`).all(req.user.id, req.user.id);
  const last = db.prepare('SELECT body, created_at FROM messages WHERE inquiry_id=? ORDER BY id DESC LIMIT 1');
  const unread = db.prepare('SELECT COUNT(*) c FROM messages WHERE inquiry_id=? AND sender_id<>? AND is_read=0');
  const out = rows.map(t => {
    const l = last.get(t.id) || {}, mineAsOwner = t.owner_id === req.user.id;
    return { id: t.id, property_id: t.property_id, title: t.title, with: mineAsOwner ? t.renter_name : t.owner_name,
      last_body: l.body || '', last_at: l.created_at || '', unread: unread.get(t.id, req.user.id).c };
  }).sort((a, b) => b.last_at.localeCompare(a.last_at));
  res.json(out);
});

app.get('/api/unread', needUser, (req, res) => {
  res.json({ count: db.prepare(`SELECT COUNT(*) c FROM messages m JOIN inquiries i ON i.id=m.inquiry_id JOIN properties p ON p.id=i.property_id
    WHERE m.sender_id<>? AND m.is_read=0 AND (i.user_id=? OR p.owner_id=?)`).get(req.user.id, req.user.id, req.user.id).c });
});

app.get('/api/threads/:id', needUser, (req, res) => {
  const t = db.prepare(`${threadSelect} WHERE i.id=?`).get(req.params.id);
  if (!canSee(t, req.user)) return fail(res, 404, 'Not found');
  db.prepare('UPDATE messages SET is_read=1 WHERE inquiry_id=? AND sender_id<>?').run(t.id, req.user.id);
  const asOwner = t.owner_id === req.user.id;
  res.json({
    id: t.id, property_id: t.property_id, title: t.title, me: req.user.id,
    with: asOwner ? { name: t.renter_name, email: t.renter_email, phone: t.renter_phone } : { name: t.owner_name, email: t.owner_email, phone: t.owner_phone },
    messages: db.prepare('SELECT m.id, m.sender_id, m.body, m.created_at FROM messages m WHERE inquiry_id=? ORDER BY m.id').all(t.id),
  });
});

app.post('/api/threads/:id/messages', needUser, needVerified, limit(60, 60 * 1000), (req, res) => {
  const t = db.prepare(`${threadSelect} WHERE i.id=?`).get(req.params.id);
  if (!canSee(t, req.user)) return fail(res, 404, 'Not found');
  const body = str(req.body.body, 2000);
  if (!body) return fail(res, 400, 'Message is required');
  db.prepare('INSERT INTO messages (inquiry_id,sender_id,body) VALUES (?,?,?)').run(t.id, req.user.id, body);
  const toOwner = req.user.id === t.renter_id;
  sendMail(toOwner ? t.owner_email : t.renter_email, `New message about "${t.title}"`,
    `${req.user.name} wrote:\n\n${snippet(body)}\n\nReply here: ${BASE_URL}/#/messages/${t.id}`);
  res.status(201).json({ ok: true });
});

// ---------- reporting + admin ----------
app.post('/api/properties/:id/report', needUser, needVerified, limit(10), (req, res) => {
  const p = db.prepare('SELECT id, owner_id FROM properties WHERE id=?').get(req.params.id);
  if (!p) return fail(res, 404, 'Not found');
  if (p.owner_id === req.user.id) return fail(res, 400, 'You cannot report your own listing');
  const reason = str(req.body.reason, 500);
  if (!reason) return fail(res, 400, 'Please say what is wrong with this listing');
  db.prepare('INSERT INTO reports (property_id,user_id,reason) VALUES (?,?,?) ON CONFLICT(property_id,user_id) DO UPDATE SET reason=excluded.reason, resolved=0').run(p.id, req.user.id, reason);
  res.status(201).json({ ok: true });
});

const log = (req, action, target) => db.prepare('INSERT INTO admin_log (admin_id,action,target) VALUES (?,?,?)').run(req.user.id, action, target);
const like = q => `%${str(q, 100)}%`;

app.get('/api/admin/stats', needAdmin, (_req, res) => {
  const n = sql => db.prepare(sql).get().c;
  res.json({
    owners: n("SELECT COUNT(*) c FROM users WHERE role='owner'"), renters: n("SELECT COUNT(*) c FROM users WHERE role='renter'"),
    suspended: n('SELECT COUNT(*) c FROM users WHERE suspended=1'),
    vacant: n("SELECT COUNT(*) c FROM properties WHERE status='vacant' AND hidden=0"), rented: n("SELECT COUNT(*) c FROM properties WHERE status='rented'"),
    hidden: n('SELECT COUNT(*) c FROM properties WHERE hidden=1'), conversations: n('SELECT COUNT(*) c FROM inquiries'),
    openReports: n('SELECT COUNT(*) c FROM reports WHERE resolved=0'),
  });
});

app.get('/api/admin/reports', needAdmin, (_req, res) => {
  res.json(db.prepare(`SELECT r.id, r.reason, r.created_at, p.id AS property_id, p.title, p.hidden, u.name AS reporter
    FROM reports r JOIN properties p ON p.id=r.property_id JOIN users u ON u.id=r.user_id WHERE r.resolved=0 ORDER BY r.id DESC`).all());
});
app.post('/api/admin/reports/:id/resolve', needAdmin, (req, res) => {
  db.prepare('UPDATE reports SET resolved=1 WHERE id=?').run(req.params.id); log(req, 'resolve_report', String(req.params.id)); res.status(204).end();
});

app.get('/api/admin/properties', needAdmin, (req, res) => {
  const l = like(req.query.q || '');
  res.json(db.prepare(`SELECT p.id,p.title,p.city,p.rent,p.status,p.hidden,p.created_at,u.name AS owner_name,u.email AS owner_email,
    (SELECT COUNT(*) FROM reports r WHERE r.property_id=p.id AND r.resolved=0) AS open_reports
    FROM properties p JOIN users u ON u.id=p.owner_id WHERE p.title LIKE ? OR p.city LIKE ? OR u.email LIKE ? ORDER BY p.id DESC LIMIT 200`).all(l, l, l));
});
app.post('/api/admin/properties/:id/hide', needAdmin, (req, res) => {
  const hidden = req.body.hidden ? 1 : 0;
  const r = db.prepare('UPDATE properties SET hidden=? WHERE id=?').run(hidden, req.params.id);
  if (!r.changes) return fail(res, 404, 'Not found');
  log(req, hidden ? 'hide_property' : 'unhide_property', String(req.params.id)); res.json({ ok: true });
});
app.delete('/api/admin/properties/:id', needAdmin, (req, res) => {
  if (!db.prepare('SELECT 1 FROM properties WHERE id=?').get(req.params.id)) return fail(res, 404, 'Not found');
  deleteProperty(req.params.id); log(req, 'delete_property', String(req.params.id)); res.status(204).end();
});

app.get('/api/admin/users', needAdmin, (req, res) => {
  const l = like(req.query.q || '');
  res.json(db.prepare(`SELECT id,name,email,phone,role,is_admin,suspended,created_at,
    (SELECT COUNT(*) FROM properties p WHERE p.owner_id=users.id) AS listings FROM users WHERE name LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT 200`).all(l, l));
});
const targetUser = (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) { fail(res, 404, 'Not found'); return null; }
  if (u.id === req.user.id || u.is_admin) { fail(res, 400, 'Admin accounts cannot be changed here'); return null; }
  return u;
};
app.post('/api/admin/users/:id/suspend', needAdmin, (req, res) => {
  const u = targetUser(req, res); if (!u) return;
  const s = req.body.suspended ? 1 : 0;
  db.prepare('UPDATE users SET suspended=? WHERE id=?').run(s, u.id);
  if (s) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  log(req, s ? 'suspend_user' : 'unsuspend_user', String(u.id)); res.json({ ok: true });
});
app.delete('/api/admin/users/:id', needAdmin, (req, res) => {
  const u = targetUser(req, res); if (!u) return;
  db.prepare('SELECT id FROM properties WHERE owner_id=?').all(u.id).forEach(p => deleteProperty(p.id));
  db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  log(req, 'delete_user', `${u.id} ${u.email}`); res.status(204).end();
});

// ---------- favorites ----------
app.get('/api/favorites', needUser, (req, res) => {
  res.json(withPhotos(db.prepare(`SELECT p.*, u.name AS owner_name FROM favorites f JOIN properties p ON p.id=f.property_id
      JOIN users u ON u.id=p.owner_id WHERE f.user_id=? AND p.status='vacant' AND p.hidden=0 AND u.suspended=0 ORDER BY p.id DESC`).all(req.user.id)));
});
app.put('/api/favorites/:id', needUser, (req, res) => {
  if (!db.prepare('SELECT 1 FROM properties WHERE id=?').get(req.params.id)) return fail(res, 404, 'Not found');
  db.prepare('INSERT OR IGNORE INTO favorites (user_id,property_id) VALUES (?,?)').run(req.user.id, req.params.id);
  res.status(204).end();
});
app.delete('/api/favorites/:id', needUser, (req, res) => {
  db.prepare('DELETE FROM favorites WHERE user_id=? AND property_id=?').run(req.user.id, req.params.id);
  res.status(204).end();
});

app.get('/api/types', (_req, res) => res.json(TYPES));
app.get('/api/options', (_req, res) => res.json({ contactEmail: CONTACT_EMAIL, contactRoles: CONTACT_ROLES, types: TYPES, water: WATER, electricity: ELECTRICITY, amenities: AMENITIES }));

function cleanup() {
  db.prepare(`DELETE FROM sessions WHERE created_at <= datetime('now', '-${SESSION_DAYS} days')`).run();
  db.prepare('DELETE FROM reset_tokens WHERE expires_at < ?').run(Date.now());
  db.prepare('DELETE FROM verify_tokens WHERE expires_at < ?').run(Date.now());
}
cleanup(); setInterval(cleanup, 60 * 60 * 1000).unref();

const port = process.env.PORT || 3000;
if (require.main === module) {
  const server = app.listen(port, () => console.log(`House Hunting running on http://localhost:${port}`));
  const stop = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = app;
