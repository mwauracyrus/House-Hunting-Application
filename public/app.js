const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => 'KSh ' + Number(n || 0).toLocaleString();
let me = null, types = [], opts = { water: [], electricity: [], amenities: [], contactRoles: ['Owner', 'Caretaker'] };
// WhatsApp wants digits only with country code: 0712 345 678 / +254712345678 -> 254712345678
const waNumber = ph => { const d = String(ph).replace(/\D/g, ''); return d.startsWith('254') ? d : d.startsWith('0') ? '254' + d.slice(1) : d; };
const shortUtil = v => v.replace(/ \(.*\)/, '');   // "Prepaid tokens (own meter)" -> "Prepaid tokens"
const utilLine = p => [p.water && `💧 Water: ${shortUtil(p.water)}`, p.electricity && `⚡ Electricity: ${shortUtil(p.electricity)}`].filter(Boolean).join(' · ');

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.status === 204 ? null : r.json();
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2500); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

function renderNav() {
  $('#nav').innerHTML = `<a class="brand" href="#/">🏠 House Hunting</a><a href="#/">Browse</a>` + (me
    ? (me.role === 'owner' ? `<a href="#/dashboard">My properties</a>` : `<a href="#/favorites">Saved</a>`) +
      (me.is_admin ? `<a href="#/admin">Admin</a>` : '') + `<a href="#/messages">Messages<span id="unread"></span></a><span class="mute">${esc(me.name)}</span><button id="logout">Log out</button>`
    : `<a href="#/login">Log in</a><a class="btn primary" href="#/register">Sign up</a>`);
  if (me) refreshUnread();
  if (me) $('#logout').onclick = guard(async () => { await api('/logout', { method: 'POST' }); me = null; renderNav(); location.hash = '#/'; });
}

async function refreshUnread() {
  try { const { count } = await api('/unread'); const el = $('#unread'); if (el) el.innerHTML = count ? `<span class="badge">${count}</span>` : ''; } catch {}
}
setInterval(() => { if (me) refreshUnread(); }, 30000);

// ---------- maps (Leaflet + OpenStreetMap) ----------
const hasMap = () => typeof L !== 'undefined';
let maps = [];
function newMap(el, center = [0, 20], zoom = 2) {
  const m = L.map(el).setView(center, zoom);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
  let warned = false;
  tiles.on('tileerror', () => {   // say so instead of leaving a silent grey box
    if (warned) return; warned = true;
    const c = L.control({ position: 'bottomleft' });
    c.onAdd = () => { const d = L.DomUtil.create('div'); d.style.cssText = 'background:#fff;padding:4px 8px;border-radius:6px;font-size:12px;color:#b00020'; d.textContent = 'Map background could not load (check your internet connection or ad-blocker). Pins still work.'; return d; };
    c.addTo(m);
  });
  maps.push(m); return m;
}

// Look an address up on OpenStreetMap (Kenya first). Tries street + area, then the area alone. Returns {lat,lng} or null.
async function geocode(address, city) {
  for (const q of [[address, city], [city]].map(x => x.filter(Boolean).join(', ')).filter((q, i, arr) => q && arr.indexOf(q) === i)) {
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
      const r = await (await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ke&q=' + encodeURIComponent(q), { signal: ctl.signal })).json();
      clearTimeout(timer);
      if (r.length) return { lat: (+r[0].lat).toFixed(6), lng: (+r[0].lon).toFixed(6) };
    } catch { /* offline or blocked: just skip */ }
  }
  return null;
}
const clearMaps = () => { maps.forEach(m => m.remove()); maps = []; };

const photoOf = p => p.photos[0] ? `style="background-image:url('${p.photos[0].url}')"` : '';
function card(p) {
  return `<a class="card" href="#/property/${p.id}" style="color:inherit;text-decoration:none">
    <div class="img" ${photoOf(p)}>${p.photos[0] ? '' : 'No photo'}</div>
    <div class="body"><div class="rent">${money(p.rent)}<span class="mute"> /mo</span></div>
    <h3>${esc(p.title)}</h3><div class="mute">📍 ${esc(p.city)}${p.address ? ' · ' + esc(p.address) : ''}</div>
    ${utilLine(p) ? `<div class="mute">${utilLine(p)}</div>` : ''}
    <div><span class="tag">${esc(p.type)}</span>${p.furnished ? '<span class="tag">Furnished</span>' : ''}${p.pets ? '<span class="tag">Pets OK</span>' : ''}</div></div></a>`;
}

// ---------- pages ----------
async function pageBrowse() {
  $('#view').innerHTML = `<div class="hero"><h1>Find your next home</h1><p>Search vacant houses and rooms listed directly by their owners.</p></div>
  <form class="filters" id="f">
    <label>Search<input name="q" placeholder="Keyword"></label>
    <label>Location / area<input name="city" placeholder="e.g. Juja"></label>
    <label>House size<select name="type"><option value="">Any</option>${types.map(t => `<option>${t}</option>`).join('')}</select></label>
    <label>Min rent (KSh)<input name="minRent" type="number" min="0"></label>
    <label>Max rent (KSh)<input name="maxRent" type="number" min="0"></label>
    <label>Sort<select name="sort"><option value="">Newest</option><option value="rentAsc">Rent ↑</option><option value="rentDesc">Rent ↓</option><option value="sqft">Largest</option></select></label>
    <label class="chk"><input type="checkbox" name="waterIncluded" value="1">Water included</label>
    <label class="chk"><input type="checkbox" name="elecIncluded" value="1">Electricity included</label>
    <label class="chk"><input type="checkbox" name="furnished" value="1">Furnished</label>
    <label class="chk"><input type="checkbox" name="pets" value="1">Pets OK</label>
  </form><div class="seg"><button type="button" id="vList" class="on">List</button><button type="button" id="vMap">Map</button></div>
  <div id="results" class="grid"></div><div id="mapbox" class="map" hidden></div><p id="mapnote" class="mute" hidden></p>`;
  let rowsNow = [], mapMode = false, mainMap = null, layer = null;
  const drawMap = () => {
    if (!hasMap()) { $('#mapnote').hidden = false; $('#mapnote').textContent = 'Map could not load (check your internet connection).'; return; }
    if (!mainMap) { mainMap = newMap('mapbox'); layer = L.layerGroup().addTo(mainMap); }
    layer.clearLayers();
    const pts = rowsNow.filter(p => p.lat != null && p.lng != null);
    pts.forEach(p => L.marker([p.lat, p.lng]).addTo(layer).bindPopup(
      `<b>${esc(p.title)}</b><br>${money(p.rent)}/mo · ${esc(p.type)}<br><a href="#/property/${p.id}">View details</a>`));
    if (pts.length) mainMap.fitBounds(pts.map(p => [p.lat, p.lng]), { padding: [40, 40], maxZoom: 15 });
    mainMap.invalidateSize();
    const missing = rowsNow.length - pts.length;
    $('#mapnote').hidden = !missing;
    $('#mapnote').textContent = `${missing} result${missing === 1 ? '' : 's'} without a map location ${missing === 1 ? 'is' : 'are'} only shown in List view.`;
  };
  const setMode = m => {
    mapMode = m; $('#vList').classList.toggle('on', !m); $('#vMap').classList.toggle('on', m);
    $('#results').hidden = m; $('#mapbox').hidden = !m; if (!m) $('#mapnote').hidden = true; if (m) drawMap();
  };
  $('#vList').onclick = () => setMode(false); $('#vMap').onclick = () => setMode(true);
  let timer;
  const run = guard(async () => {
    const qs = new URLSearchParams([...new FormData($('#f'))].filter(([, v]) => v)).toString();
    const rows = rowsNow = await api('/properties?' + qs);
    if (mapMode) drawMap();
    $('#results').innerHTML = rows.length ? rows.map(card).join('') : '<p class="mute">No vacant properties match your search.</p>';
  });
  $('#f').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  $('#f').onsubmit = e => e.preventDefault();
  run();
}

const pageDetail = id => guard(async () => {
  const p = await api('/properties/' + id);
  const mine = me && me.id === p.owner_id;
  $('#view').innerHTML = `<p><a href="#/">← Back to search</a></p><div class="detail"><div>
    <div class="gallery">${p.photos.map((ph, i) => `<img class="${i ? '' : 'main'}" src="${ph.url}" alt="">`).join('') || '<div class="panel mute">No photos</div>'}</div>
    ${p.hidden ? '<div class="panel" style="border-color:#d64545;color:#d64545">⚠ This listing is hidden from the public by an administrator.</div>' : ''}
    <div class="panel"><h2 style="margin-top:0">${esc(p.title)} ${p.status === 'rented' ? '<span class="tag rented">Rented</span>' : ''}</h2>
      <div class="mute">📍 ${esc(p.city)}${p.address ? ' · ' + esc(p.address) : ''}</div>
      <p style="white-space:pre-wrap">${esc(p.description) || '<span class="mute">No description.</span>'}</p>
      <table><tr><td>House size</td><td>${esc(p.type)}</td></tr><tr><td>Location</td><td>${esc(p.city)}${p.address ? ' · ' + esc(p.address) : ''}</td></tr>
      <tr><td>Rent</td><td><b>${money(p.rent)}</b> per month</td></tr><tr><td>Deposit</td><td>${p.deposit ? money(p.deposit) : 'None listed'}</td></tr>
      <tr><td>💧 Water</td><td>${esc(p.water) || '<span class="mute">Not specified</span>'}</td></tr><tr><td>⚡ Electricity</td><td>${esc(p.electricity) || '<span class="mute">Not specified</span>'}</td></tr>
      ${p.other_charges ? `<tr><td>Other charges</td><td>${esc(p.other_charges)}</td></tr>` : ''}
      ${p.amenities ? `<tr><td>Features</td><td>${p.amenities.split(',').map(x => `<span class="tag">${esc(x)}</span>`).join(' ')}</td></tr>` : ''}
      ${p.baths ? `<tr><td>Bathrooms</td><td>${p.baths}</td></tr>` : ''}${p.sqft ? `<tr><td>Floor area</td><td>${p.sqft} sqft</td></tr>` : ''}<tr><td>Furnished</td><td>${p.furnished ? 'Yes' : 'No'}</td></tr>
      <tr><td>Pets</td><td>${p.pets ? 'Allowed' : 'Not allowed'}</td></tr><tr><td>Available from</td><td>${esc(p.available_from) || 'Now'}</td></tr></table></div>
    ${p.lat != null ? '<div id="dmap" class="map small"></div>' : ''}</div>
    <div><div class="panel"><div class="rent" style="font-size:26px">${money(p.rent)}<span class="mute"> /month</span></div>
      <div class="mute">Deposit: ${p.deposit ? money(p.deposit) : 'None listed'}</div><div class="mute">Listed by ${esc(p.owner_name)}</div>
      ${p.contact_phone && p.status === 'vacant' ? `<hr style="border:0;border-top:1px solid var(--line)"><div><b>${esc(p.contact_role)}${p.contact_name ? ': ' + esc(p.contact_name) : ''}</b></div>
        <div style="font-size:17px;margin:2px 0 8px">📞 ${esc(p.contact_phone)}</div>
        <div class="row"><a class="btn primary" href="tel:${esc(p.contact_phone.replace(/[^+\d]/g, ''))}">Call</a>
        <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${waNumber(p.contact_phone)}?text=${encodeURIComponent(`Hi, I'm interested in "${p.title}" listed on House Hunting.`)}">WhatsApp</a></div>` : ''}
      ${me && me.role === 'renter' ? `<p><button id="fav">${p.favorited ? '♥ Saved' : '♡ Save'}</button></p>` : ''}</div>
    <div class="panel" id="contact"></div></div></div>`;
  if (p.lat != null && hasMap()) { const m = newMap('dmap', [p.lat, p.lng], 15); L.marker([p.lat, p.lng]).addTo(m); }
  const c = $('#contact');
  if (mine) c.innerHTML = '<p class="mute">This is your listing.</p><a class="btn" href="#/dashboard">Manage</a>';
  else if (p.status !== 'vacant') c.innerHTML = '<p class="mute">This property is no longer available.</p>';
  else if (!me) c.innerHTML = '<p>Log in to contact the owner.</p><a class="btn primary" href="#/login">Log in</a>';
  else if (me.role === 'owner') c.innerHTML = '<p class="mute">Use a renter account to send inquiries.</p>';
  else {
    c.innerHTML = `<h3 style="margin-top:0">Contact owner</h3><form id="inq"><label>Message<textarea name="message" rows="4" required>Hi, I'm interested in this property. Is it still available?</textarea></label>
      <label>Preferred viewing time<input name="preferred_viewing" type="datetime-local"></label><p><button class="primary">Send inquiry</button></p></form>`;
    $('#inq').onsubmit = guard(async e => {
      e.preventDefault();
      const r = await api(`/properties/${id}/inquiries`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      c.innerHTML = `<p>✅ Sent. The owner has been emailed.</p><a class="btn primary" href="#/messages/${r.thread}">Open conversation</a>`;
    });
  }
  if (me && !mine) {
    const rp = document.createElement('div'); rp.className = 'panel';
    rp.innerHTML = `<a href="#" id="rlink" class="mute">⚑ Report this listing</a><form id="rform" hidden><label>What is wrong with it?<textarea name="reason" rows="3" required maxlength="500" placeholder="Scam, wrong details, already rented…"></textarea></label><p><button class="primary">Send report</button></p></form>`;
    c.insertAdjacentElement('afterend', rp);
    $('#rlink').onclick = e => { e.preventDefault(); $('#rform').hidden = !$('#rform').hidden; };
    $('#rform').onsubmit = guard(async e => {
      e.preventDefault();
      await api(`/properties/${id}/report`, { method: 'POST', body: { reason: new FormData(e.target).get('reason') } });
      rp.innerHTML = '<span class="mute">Thanks — an administrator will review this listing.</span>';
    });
  }
  const fav = $('#fav');
  if (fav) fav.onclick = guard(async () => {
    await api('/favorites/' + id, { method: p.favorited ? 'DELETE' : 'PUT' });
    p.favorited = !p.favorited; fav.textContent = p.favorited ? '♥ Saved' : '♡ Save';
  });
});

const pageFavorites = guard(async () => {
  if (!me) return (location.hash = '#/login');
  const rows = await api('/favorites');
  $('#view').innerHTML = '<h2>Saved homes</h2><div class="grid">' + (rows.map(card).join('') || '<p class="mute">Nothing saved yet.</p>') + '</div>';
});

function pageAuth(mode) {
  const reg = mode === 'register';
  $('#view').innerHTML = `<form class="panel auth" id="af"><h2 style="margin-top:0">${reg ? 'Create account' : 'Log in'}</h2>
    ${reg ? `<label>Name<input name="name" required></label><label>Phone<input name="phone"></label>
    <label>I am a<select name="role"><option value="renter">Renter (looking for a home)</option><option value="owner">Owner (listing vacant homes)</option></select></label>` : ''}
    <label>Email<input name="email" type="email" required></label><label>Password${reg ? ' (min 8 characters)' : ''}<input name="password" type="password" required minlength="${reg ? 8 : 1}"></label>
    <p><button class="primary">${reg ? 'Sign up' : 'Log in'}</button></p>
    ${reg ? '' : '<p class="mute"><a href="#/forgot">Forgot password?</a></p>'}
    <p class="mute">${reg ? 'Have an account? <a href="#/login">Log in</a>' : 'New here? <a href="#/register">Sign up</a>'}</p></form>`;
  $('#af').onsubmit = guard(async e => {
    e.preventDefault();
    await api('/' + mode, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    me = await api('/me'); renderNav();
    location.hash = me.role === 'owner' ? '#/dashboard' : '#/';
  });
}

function pageForgot() {
  $('#view').innerHTML = `<form class="panel auth" id="ff"><h2 style="margin-top:0">Reset password</h2>
    <label>Your email<input name="email" type="email" required></label><p><button class="primary">Email me a reset link</button></p><p class="mute"><a href="#/login">Back to log in</a></p></form>`;
  $('#ff').onsubmit = guard(async e => {
    e.preventDefault();
    await api('/forgot', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    $('#ff').innerHTML = '<h2 style="margin-top:0">Check your email</h2><p>If that address has an account, a reset link is on its way. It expires in 1 hour.</p>';
  });
}
function pageReset(token) {
  $('#view').innerHTML = `<form class="panel auth" id="rf"><h2 style="margin-top:0">Choose a new password</h2>
    <label>New password (min 8 characters)<input name="password" type="password" required minlength="8"></label><p><button class="primary">Set password</button></p></form>`;
  $('#rf').onsubmit = guard(async e => {
    e.preventDefault();
    await api('/reset', { method: 'POST', body: { token, password: new FormData(e.target).get('password') } });
    me = null; renderNav(); toast('Password updated. Please log in.'); location.hash = '#/login';
  });
}

// ---------- messages ----------
const when = s => s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
const pageInbox = guard(async () => {
  if (!me) return (location.hash = '#/login');
  const rows = await api('/threads');
  $('#view').innerHTML = '<h2>Messages</h2><div class="panel">' + (rows.map(t => `<a class="thread ${t.unread ? 'unread' : ''}" href="#/messages/${t.id}">
    <b>${esc(t.with)}</b> · ${esc(t.title)} ${t.unread ? `<span class="badge">${t.unread}</span>` : ''}
    <div class="mute">${esc(t.last_body.slice(0, 120))} · ${when(t.last_at)}</div></a>`).join('') || '<span class="mute">No conversations yet.</span>') + '</div>';
  refreshUnread();
});

let poll = null;
const pageThread = id => guard(async () => {
  if (!me) return (location.hash = '#/login');
  const t = await api('/threads/' + id);
  $('#view').innerHTML = `<p><a href="#/messages">← All messages</a></p><div class="panel"><h3 style="margin:0">${esc(t.with.name)}</h3>
    <div class="mute">About <a href="#/property/${t.property_id}">${esc(t.title)}</a> · ${esc(t.with.email)}${t.with.phone ? ' · ' + esc(t.with.phone) : ''}</div></div>
    <div class="panel"><div class="chat" id="chat"></div>
    <form id="mf" class="row" style="margin-top:10px"><input name="body" placeholder="Write a message…" autocomplete="off" required style="flex:1"><button class="primary">Send</button></form></div>`;
  const draw = msgs => {
    const chat = $('#chat'), atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40 || !chat.children.length;
    chat.innerHTML = msgs.map(m => `<div class="bubble ${m.sender_id === t.me ? 'me' : ''}">${esc(m.body)}<small>${when(m.created_at)}</small></div>`).join('');
    if (atEnd) chat.scrollTop = chat.scrollHeight;
  };
  draw(t.messages); refreshUnread();
  $('#mf').onsubmit = guard(async e => {
    e.preventDefault();
    const input = e.target.body, body = input.value; input.value = '';
    await api(`/threads/${id}/messages`, { method: 'POST', body: { body } });
    draw((await api('/threads/' + id)).messages);
  });
  poll = setInterval(async () => { try { draw((await api('/threads/' + id)).messages); } catch {} }, 8000);
});

// ---------- admin ----------
let adminQ = '';
const pageAdmin = tab => guard(async () => {
  if (!me || !me.is_admin) return (location.hash = '#/');
  tab = ['reports', 'listings', 'users'].includes(tab) ? tab : 'reports';
  const st = await api('/admin/stats');
  const stat = (n, l) => `<div class="panel" style="margin:0;text-align:center"><div class="rent">${n}</div><div class="mute">${l}</div></div>`;
  let body = '';
  if (tab === 'reports') {
    const rows = await api('/admin/reports');
    body = rows.length ? `<div class="panel"><table><tr><th>Listing</th><th>Reason</th><th>Reporter</th><th></th></tr>${rows.map(r => `<tr>
      <td><a href="#/property/${r.property_id}">${esc(r.title)}</a>${r.hidden ? ' <span class="tag rented">hidden</span>' : ''}</td><td style="white-space:pre-wrap">${esc(r.reason)}</td><td>${esc(r.reporter)}</td>
      <td class="row">${r.hidden ? '' : `<button data-act="hide" data-id="${r.property_id}">Hide listing</button>`}<button data-act="resolve" data-id="${r.id}">Dismiss</button></td></tr>`).join('')}</table></div>` : '<p class="mute">No open reports. 🎉</p>';
  } else {
    const search = `<form id="aq" class="row" style="margin-bottom:10px"><input name="q" value="${esc(adminQ)}" placeholder="Search…" style="max-width:320px"><button>Search</button></form>`;
    if (tab === 'listings') {
      const rows = await api('/admin/properties?q=' + encodeURIComponent(adminQ));
      body = search + `<div class="panel"><table><tr><th>Listing</th><th>Owner</th><th>Rent</th><th>Status</th><th></th></tr>${rows.map(p => `<tr>
        <td><a href="#/property/${p.id}">${esc(p.title)}</a><div class="mute">${esc(p.city)}</div></td><td>${esc(p.owner_name)}<div class="mute">${esc(p.owner_email)}</div></td><td>${money(p.rent)}</td>
        <td><span class="tag ${p.status === 'rented' ? 'rented' : ''}">${p.status}</span>${p.hidden ? '<span class="tag rented">hidden</span>' : ''}${p.open_reports ? `<span class="badge">${p.open_reports} report${p.open_reports > 1 ? 's' : ''}</span>` : ''}</td>
        <td class="row"><button data-act="${p.hidden ? 'unhide' : 'hide'}" data-id="${p.id}">${p.hidden ? 'Unhide' : 'Hide'}</button><button class="danger" data-act="delprop" data-id="${p.id}">Delete</button></td></tr>`).join('')}</table></div>`;
    } else {
      const rows = await api('/admin/users?q=' + encodeURIComponent(adminQ));
      body = search + `<div class="panel"><table><tr><th>User</th><th>Role</th><th>Listings</th><th>Joined</th><th></th></tr>${rows.map(u => `<tr>
        <td>${esc(u.name)}${u.is_admin ? ' <span class="tag">admin</span>' : ''}${u.suspended ? ' <span class="tag rented">suspended</span>' : ''}<div class="mute">${esc(u.email)}</div></td><td>${u.role}</td><td>${u.listings}</td><td>${when(u.created_at)}</td>
        <td class="row">${u.is_admin || u.id === me.id ? '' : `<button data-act="${u.suspended ? 'unsuspend' : 'suspend'}" data-id="${u.id}">${u.suspended ? 'Reinstate' : 'Suspend'}</button><button class="danger" data-act="deluser" data-id="${u.id}">Delete</button>`}</td></tr>`).join('')}</table></div>`;
    }
  }
  $('#view').innerHTML = `<h2>Admin</h2><div class="filters stats" style="grid-template-columns:repeat(auto-fit,minmax(110px,1fr))">
    ${stat(st.openReports, 'Open reports')}${stat(st.vacant, 'Vacant listings')}${stat(st.rented, 'Rented')}${stat(st.hidden, 'Hidden')}${stat(st.owners, 'Owners')}${stat(st.renters, 'Renters')}${stat(st.suspended, 'Suspended')}${stat(st.conversations, 'Conversations')}</div>
    <div class="seg">${['reports', 'listings', 'users'].map(t => `<button data-tab="${t}" class="${t === tab ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>${body}`;
  const q = $('#aq'); if (q) q.onsubmit = e => { e.preventDefault(); adminQ = new FormData(q).get('q'); pageAdmin(tab)(); };
  $('#view').onclick = guard(async e => {
    const t = e.target, { act, id } = t.dataset;
    if (t.dataset.tab) { adminQ = ''; location.hash = '#/admin/' + t.dataset.tab; return; }
    if (!act) return;
    if (act === 'delprop' && !confirm('Permanently delete this listing and its photos?')) return;
    if (act === 'deluser' && !confirm('Permanently delete this user, their listings and messages?')) return;
    const calls = {
      hide: () => api(`/admin/properties/${id}/hide`, { method: 'POST', body: { hidden: true } }), unhide: () => api(`/admin/properties/${id}/hide`, { method: 'POST', body: { hidden: false } }),
      delprop: () => api(`/admin/properties/${id}`, { method: 'DELETE' }), resolve: () => api(`/admin/reports/${id}/resolve`, { method: 'POST' }),
      suspend: () => api(`/admin/users/${id}/suspend`, { method: 'POST', body: { suspended: true } }), unsuspend: () => api(`/admin/users/${id}/suspend`, { method: 'POST', body: { suspended: false } }),
      deluser: () => api(`/admin/users/${id}`, { method: 'DELETE' }),
    };
    await calls[act](); pageAdmin(tab)();
  });
});

// ---------- owner dashboard ----------
const pageDashboard = guard(async () => {
  if (!me || me.role !== 'owner') return (location.hash = '#/login');
  const props = await api('/properties/mine');
  $('#view').innerHTML = `<div class="row" style="justify-content:space-between"><h2>My properties</h2><a class="btn primary" href="#/edit/new">+ List a vacant house</a></div>
  ${props.length ? `<div class="panel"><table><tr><th>Property</th><th>Rent</th><th>Status</th><th>Inquiries</th><th></th></tr>
  ${props.map(p => `<tr><td><a href="#/property/${p.id}">${esc(p.title)}</a><div class="mute">${esc(p.city)}${p.lat == null ? ` · <a href="#/edit/${p.id}">📍 add map pin</a>` : ''}</div></td><td>${money(p.rent)}</td>
    <td><span class="tag ${p.status === 'rented' ? 'rented' : ''}">${p.status}</span>${p.hidden ? '<span class="tag rented" title="An administrator has hidden this listing from search">Hidden by admin</span>' : ''}</td><td>${p.inquiry_count}</td>
    <td class="row"><a class="btn" href="#/edit/${p.id}">Edit</a><button data-toggle="${p.id}" data-st="${p.status}">${p.status === 'vacant' ? 'Mark rented' : 'Mark vacant'}</button>
    <button class="danger" data-del="${p.id}">Delete</button></td></tr>`).join('')}</table></div>` : '<p class="mute">You haven\'t listed anything yet.</p>'}
  <p class="mute">Renter inquiries arrive in <a href="#/messages">Messages</a> and by email.</p>`;
  $('#view').onclick = guard(async e => {
    const t = e.target;
    if (t.dataset.toggle) { await api('/properties/' + t.dataset.toggle, { method: 'PUT', body: { status: t.dataset.st === 'vacant' ? 'rented' : 'vacant' } }); pageDashboard(); }
    if (t.dataset.del && confirm('Delete this listing and its photos?')) { await api('/properties/' + t.dataset.del, { method: 'DELETE' }); pageDashboard(); }
  });
});

// resize to max 1280px JPEG before upload
function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('Could not read image'));
    img.src = url;
  });
}

const pageEdit = id => guard(async () => {
  if (!me || me.role !== 'owner') return (location.hash = '#/login');
  const isNew = id === 'new';
  const p = isNew ? { type: '', photos: [], amenities: '' } : await api('/properties/' + id);
  const v = k => esc(p[k] ?? '');
  $('#view').innerHTML = `<p><a href="#/dashboard">← Back</a></p><form class="panel form" id="pf"><h2 class="wide" style="margin:0">${isNew ? 'List a vacant house' : 'Edit listing'}</h2>
    <label class="wide">Title *<input name="title" required value="${v('title')}" placeholder="e.g. Clean bedsitter near Juja town"></label>
    <label>House size *<select name="type" required><option value="">Choose size…</option>${types.map(t => `<option ${t === p.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Monthly rent (KSh) *<input name="rent" type="number" min="1" required value="${v('rent')}" placeholder="e.g. 8000"></label>
    <label>Location / area *<input name="city" required value="${v('city')}" placeholder="e.g. Juja"></label>
    <label>Street / road / landmark<input name="address" value="${v('address')}" placeholder="e.g. Gatundu Road, near the stage"></label>
    <label>Water<select name="water"><option value="">Not specified</option>${opts.water.map(t => `<option ${t === p.water ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Electricity<select name="electricity"><option value="">Not specified</option>${opts.electricity.map(t => `<option ${t === p.electricity ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="wide">Other charges (optional)<input name="other_charges" maxlength="300" value="${v('other_charges')}" placeholder="e.g. Water KSh 300/month, garbage KSh 200, security KSh 500"></label>
    <label>Deposit (KSh)<input name="deposit" type="number" min="0" value="${v('deposit')}" placeholder="e.g. 8000"></label>
    <label>Available from<input name="available_from" type="date" value="${v('available_from')}"></label>
    <label>Contact person is the *<select name="contact_role">${opts.contactRoles.map(r => `<option ${r === (p.contact_role || 'Owner') ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label>Contact name<input name="contact_name" maxlength="100" value="${esc(p.contact_name ?? (isNew ? me.name : ''))}" placeholder="e.g. Mr. Kamau"></label>
    <label class="wide">Phone / WhatsApp number for viewings *<input name="contact_phone" type="tel" required maxlength="30" value="${esc(p.contact_phone ?? (isNew ? (me.phone || '') : ''))}" placeholder="e.g. 0712 345 678"></label>
    <div class="wide"><label>Features</label><div class="row" style="gap:6px 16px;margin-top:4px">${opts.amenities.map(x => `<label class="chk"><input type="checkbox" name="amenities" value="${esc(x)}" ${(p.amenities || '').split(',').includes(x) ? 'checked' : ''}>${esc(x)}</label>`).join('')}</div></div>
    <label>Bathrooms (optional)<input name="baths" type="number" min="0" step="0.5" value="${v('baths')}"></label><label>Floor area, sqft (optional)<input name="sqft" type="number" min="0" value="${v('sqft')}"></label>
    <div class="row"><label class="chk"><input type="checkbox" name="furnished" ${p.furnished ? 'checked' : ''}>Furnished</label><label class="chk"><input type="checkbox" name="pets" ${p.pets ? 'checked' : ''}>Pets OK</label></div>
    <div class="wide"><label>Location on map — click the map or drag the pin (optional but helps renters find you)</label>
      <div class="row" style="margin:6px 0"><button type="button" id="geo">Find address on map</button><button type="button" id="clearpin">Remove pin</button><span class="mute" id="geomsg"></span></div>
      <div id="pickmap" class="map small"></div><input type="hidden" name="lat" value="${v('lat')}"><input type="hidden" name="lng" value="${v('lng')}"></div>
    <label class="wide">Description<textarea name="description" rows="5">${v('description')}</textarea></label>
    <div class="wide"><label>Photos (up to 8)</label><div class="thumbs" id="thumbs"></div><input type="file" id="files" accept="image/*" multiple></div>
    <div class="wide"><button class="primary">${isNew ? 'Publish listing' : 'Save changes'}</button></div></form>`;
  if (hasMap()) {
    const f = $('#pf'), hasPin = p.lat != null;
    const m = newMap('pickmap', hasPin ? [p.lat, p.lng] : [0, 20], hasPin ? 15 : 2);
    let pin = null;
    const setPin = (lat, lng, zoom) => {
      if (!pin) { pin = L.marker([lat, lng], { draggable: true }).addTo(m); pin.on('dragend', () => setPin(pin.getLatLng().lat, pin.getLatLng().lng)); }
      else pin.setLatLng([lat, lng]);
      f.lat.value = lat.toFixed(6); f.lng.value = lng.toFixed(6); if (zoom) m.setView([lat, lng], zoom);
    };
    if (hasPin) setPin(p.lat, p.lng);
    m.on('click', e => setPin(e.latlng.lat, e.latlng.lng));
    $('#clearpin').onclick = () => { if (pin) { m.removeLayer(pin); pin = null; } f.lat.value = ''; f.lng.value = ''; };
    $('#geo').onclick = guard(async () => {
      if (!f.address.value && !f.city.value) throw new Error('Enter a location or street first');
      $('#geomsg').textContent = 'Searching…';
      const g = await geocode(f.address.value, f.city.value);
      if (!g) { $('#geomsg').textContent = 'Not found — click the map to place the pin.'; return; }
      setPin(+g.lat, +g.lng, 16); $('#geomsg').textContent = 'Pin placed — drag it to the exact spot.';
    });
  } else $('#pickmap').outerHTML = '<p class="mute">Map unavailable offline.</p>';
  let pid = isNew ? null : id;
  const drawThumbs = photos => { $('#thumbs').innerHTML = photos.map(ph => `<div><img src="${ph.url}" alt=""><button type="button" data-rm="${ph.id}">×</button></div>`).join(''); };
  drawThumbs(p.photos);
  const ensureId = async (d = formData()) => {
    if (pid) return pid;
    pid = (await api('/properties', { method: 'POST', body: d })).id; return pid;
  };
  const formData = () => { const f = new FormData($('#pf')); const d = Object.fromEntries(f); d.amenities = f.getAll('amenities'); d.furnished = f.has('furnished'); d.pets = f.has('pets'); return d; };
  $('#files').onchange = guard(async e => {
    if (!$('#pf').reportValidity()) { e.target.value = ''; return; }
    const id2 = await ensureId();
    for (const file of e.target.files) {
      const r = await api(`/properties/${id2}/photos`, { method: 'POST', body: { data: await shrink(file) } });
      p.photos.push({ id: r.id, url: r.url }); drawThumbs(p.photos);
    }
    e.target.value = '';
  });
  $('#thumbs').onclick = guard(async e => {
    const rm = e.target.dataset.rm; if (!rm) return;
    await api(`/properties/${pid}/photos/${rm}`, { method: 'DELETE' });
    p.photos = p.photos.filter(x => x.id != rm); drawThumbs(p.photos);
  });
  $('#pf').onsubmit = guard(async e => {
    e.preventDefault();
    const d = formData();
    let auto = false;
    if (!d.lat && hasMap()) {   // no pin set: place one from the location so the listing shows on the map
      $('#pf button.primary').disabled = true;
      const g = await geocode(d.address, d.city);
      if (g) { d.lat = g.lat; d.lng = g.lng; auto = true; }
      $('#pf button.primary').disabled = false;
    }
    if (pid) await api('/properties/' + pid, { method: 'PUT', body: d });
    else await ensureId(d);
    toast(auto ? 'Saved. A map pin was placed automatically — edit the listing to move it to the exact spot.' : 'Saved'); location.hash = '#/dashboard';
  });
});

// ---------- router ----------
function route() {
  const [, a, b] = location.hash.split('/');
  window.scrollTo(0, 0);
  $('#view').onclick = null;
  clearInterval(poll); clearMaps();
  if (a === 'property') pageDetail(b)();
  else if (a === 'login') pageAuth('login');
  else if (a === 'register') pageAuth('register');
  else if (a === 'dashboard') pageDashboard();
  else if (a === 'edit') pageEdit(b)();
  else if (a === 'favorites') pageFavorites();
  else if (a === 'admin') pageAdmin(b)();
  else if (a === 'forgot') pageForgot();
  else if (a === 'reset') pageReset(b);
  else if (a === 'messages') (b ? pageThread(b)() : pageInbox());
  else pageBrowse();
}
window.addEventListener('hashchange', route);
(async () => { opts = await api('/options'); types = opts.types; me = await api('/me'); renderNav(); route(); })();
