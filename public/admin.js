// ER Moto admin panel. Every action calls the admin-panel edge function, which checks admin rights on the server.
// Message and media content is encrypted on the user's device. This panel only receives account metadata and counts.
(function () {
  'use strict';
  const cfg = window.ER_CONFIG;
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ermoto-admin-auth' },
  });
  const API = cfg.SUPABASE_URL + '/functions/v1/admin-panel';
  const $ = (s) => document.querySelector(s);
  const PALETTE = ['#22d3ee', '#8b5cf6', '#f472b6', '#34d399', '#fbbf24', '#60a5fa', '#fb7185', '#a3e635'];
  let users = [];
  let me = null;
  let filter = 'all';
  let openId = null;

  /* ---------- helpers ---------- */
  const toast = (msg) => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('show'), 2800);
  };
  const colorFor = (seed) => { let h = 0; for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
  const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
  const ago = (iso) => {
    if (!iso) return 'Never';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return 'Just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 86400 * 60) return Math.floor(s / 86400) + ' days ago';
    return fmtDate(iso);
  };
  const size = (b) => {
    if (!b) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB']; let i = 0; let n = b;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(1) : n) + ' ' + u[i];
  };
  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') n.className = v;
      else if (k === 'onclick') n.onclick = v;
      else if (k === 'title') n.title = v;
      else if (k === 'style') n.setAttribute('style', v);
      else if (k === 'disabled') n.disabled = !!v;
      else n.setAttribute(k, v);
    });
    kids.flat().forEach((c) => { if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return n;
  };
  const avatar = (name, seed, lg) => el('div', { class: 'av' + (lg ? ' lg' : ''), style: `background:${colorFor(seed)}` }, initials(name));
  const pill = (text, kind) => el('span', { class: 'pill p-' + kind }, text);

  function translateError(msg, status) {
    if (status === 401) return 'Please sign in again.';
    if (status === 403) return 'This account is not an admin.';
    return msg || ('Request failed (' + status + ')');
  }

  async function api(action, extra) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Please sign in again.');
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_KEY, authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action, ...(extra || {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(translateError(body.error, res.status));
    return body;
  }

  /* ---------- auth screens ---------- */
  function showLogin(err) {
    $('#admin-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
    $('#l-err').textContent = err || '';
  }
  async function showAdmin() {
    $('#login-view').classList.add('hidden');
    $('#admin-view').classList.remove('hidden');
    await load();
  }

  /* ---------- list ---------- */
  async function load() {
    try {
      const data = await api('list');
      users = data.users;
      me = data.me;
      const mine = users.find((u) => u.id === me);
      $('#me-label').replaceChildren(avatar(mine ? mine.displayName : 'A', me, false), document.createTextNode(mine ? '@' + mine.username : 'Admin'));
      $('#s-users').textContent = data.totals.users;
      $('#s-banned').textContent = data.totals.banned;
      $('#s-msgs').textContent = data.totals.messages.toLocaleString();
      renderRows();
      if (openId) openDrawer(openId, true);
    } catch (e) {
      if (/not an admin|sign in again/i.test(e.message)) {
        await sb.auth.signOut();
        return showLogin('This account is not an admin. Sign in again.');
      }
      toast(e.message);
    }
  }

  function renderRows() {
    const q = $('#search').value.trim().toLowerCase();
    const rows = users.filter((u) => {
      if (filter === 'active' && u.banned) return false;
      if (filter === 'banned' && !u.banned) return false;
      if (filter === 'admin' && !u.isAdmin) return false;
      if (!q) return true;
      return [u.displayName, u.username, u.id].some((x) => String(x || '').toLowerCase().includes(q));
    });
    const tbody = $('#rows');
    tbody.replaceChildren();
    if (!rows.length) {
      tbody.append(el('tr', { style: 'cursor:default' }, el('td', { colspan: '8', class: 'empty' }, 'No users match this view.')));
      return;
    }
    rows.forEach((u) => {
      const self = u.id === me;
      const status = el('span', {},
        u.banned ? pill('Blocked', 'ban') : pill('Active', 'ok'),
        u.isAdmin ? pill('Admin', 'adm') : null);
      tbody.append(el('tr', { onclick: () => openDrawer(u.id) },
        el('td', {}, el('div', { class: 'who' }, avatar(u.displayName, u.id), el('div', {}, el('b', {}, u.displayName || '—'), el('small', {}, '@' + u.username)))),
        el('td', { class: 'hide-sm' }, el('span', { class: 'id' }, u.id.slice(0, 8) + '…' + u.id.slice(-4))),
        el('td', { class: 'hide-sm' }, fmtDate(u.createdAt)),
        el('td', { class: 'hide-sm' }, ago(u.lastSignIn)),
        el('td', {}, u.chats),
        el('td', {}, u.messages),
        el('td', {}, status),
        el('td', {}, el('div', { class: 'row-actions' }, el('button', { class: 'ghost', onclick: (e) => { e.stopPropagation(); openDrawer(u.id); } }, self ? 'You' : 'Details →')))));
    });
  }

  /* ---------- drawer (user details) ---------- */
  function closeDrawer() {
    openId = null;
    $('#drawer').classList.remove('show');
    $('#scrim').classList.remove('show');
    $('#drawer').setAttribute('aria-hidden', 'true');
  }
  window.__closeDrawer = closeDrawer;

  function section(title, ...kids) {
    return el('div', { class: 'sec' }, el('h3', {}, title), ...kids);
  }
  function stat(label, value) {
    return el('div', { class: 'stat' }, el('small', {}, label), el('b', {}, value));
  }

  async function openDrawer(id, silent) {
    openId = id;
    const drawer = $('#drawer');
    if (!silent) {
      drawer.replaceChildren(el('div', { class: 'd-body' }, el('div', { class: 'muted' }, 'Loading account details...')));
      drawer.classList.add('show');
      $('#scrim').classList.add('show');
      drawer.setAttribute('aria-hidden', 'false');
    }
    let d;
    try {
      d = await api('detail', { user_id: id });
    } catch (e) {
      toast(e.message);
      return closeDrawer();
    }
    renderDrawer(d);
    drawer.classList.add('show');
    $('#scrim').classList.add('show');
  }

  function renderDrawer(d) {
    const p = d.profile;
    const self = p.id === me;
    const kinds = d.activity.byKind || {};
    const kindTotal = Math.max(1, d.activity.messages);
    const kindRows = ['text', 'image', 'video', 'audio', 'call']
      .filter((k) => kinds[k])
      .concat(Object.keys(kinds).filter((k) => !['text', 'image', 'video', 'audio', 'call'].includes(k)))
      .map((k) => el('div', { class: 'bar-row' },
        el('span', { style: 'text-transform:capitalize' }, k),
        el('div', { class: 'track' }, el('i', { style: `width:${Math.round((kinds[k] / kindTotal) * 100)}%` })),
        el('span', {}, kinds[k])));

    const chats = d.chats.length
      ? d.chats.map((c) => el('div', { class: 'chat' },
        avatar(c.type === 'group' ? 'G' : (c.peers[0] || '?'), c.id, false),
        el('div', { style: 'min-width:0;flex:1' },
          el('b', {}, c.type === 'group' ? 'Group (name encrypted)' : 'Direct chat with @' + (c.peers[0] || '?')),
          el('small', {}, `${c.members} member${c.members === 1 ? '' : 's'} · created ${fmtDate(c.createdAt)} · last read ${ago(c.lastRead)}`)),
        c.type === 'group' ? pill('Group', 'neutral') : pill('Direct', 'neutral')))
      : [el('div', { class: 'muted' }, 'No chats yet.')];

    const statusPills = [
      p.banned ? pill('Blocked', 'ban') : pill('Active', 'ok'),
      p.isAdmin ? pill('Admin', 'adm') : null,
      p.encryptionKey ? pill('Encryption key set', 'yes') : pill('No encryption key', 'neutral'),
      p.recoveryKey ? pill('Recovery key set', 'yes') : pill('No recovery key', 'neutral'),
    ];

    const actions = self
      ? [el('span', { class: 'muted' }, 'This is your own account.')]
      : [
        p.banned
          ? el('button', { class: 'warn', onclick: () => act('unban', p) }, 'Unblock')
          : el('button', { class: 'warn', onclick: () => act('ban', p) }, 'Block'),
        el('button', { class: 'danger', onclick: () => remove(p) }, 'Delete account'),
      ];

    $('#drawer').replaceChildren(
      el('div', { class: 'd-head' },
        el('button', { class: 'd-close ghost', onclick: closeDrawer, title: 'Close' }, '✕'),
        avatar(p.displayName, p.id, true),
        el('div', { class: 'd-name' }, p.displayName || '—'),
        el('div', { class: 'd-sub' }, '@' + p.username + ' · ', el('span', { class: 'id' }, p.id)),
        el('div', { class: 'd-badges' }, statusPills)),
      el('div', { class: 'd-body' },
        el('div', { class: 'notice' }, el('i', {}, '🔒'), el('span', {}, 'Messages, photos, videos, voice notes and group names are encrypted on the user\u2019s device. They cannot be shown here. Counts and metadata only.')),
        section('Account',
          el('div', { class: 'grid2' },
            stat('Email', p.email || '—'),
            stat('Email confirmed', p.emailConfirmed ? 'Yes' : 'No'),
            stat('Joined', fmt(p.createdAt)),
            stat('Last sign-in', fmt(p.lastSignIn)),
            stat('Bio', p.bio || '—'),
            stat('Blocked until', p.banned ? fmt(p.bannedUntil) : 'Not blocked'))),
        section('Activity',
          el('div', { class: 'grid2' },
            stat('Messages sent', d.activity.messages + (d.activity.messagesCapped ? '+' : '')),
            stat('Deleted messages', d.activity.deleted),
            stat('Media messages', d.activity.mediaFiles),
            stat('Push devices', d.activity.pushDevices)),
          el('div', { class: 'bars', style: 'margin-top:12px' }, kindRows.length ? kindRows : [el('div', { class: 'muted' }, 'No messages sent.')])),
        section('Storage',
          el('div', { class: 'grid2' },
            stat('Uploaded files', d.storage.files),
            stat('Total size (encrypted)', size(d.storage.bytes)))),
        section('Connections',
          el('div', { class: 'grid2' },
            stat('Users blocked by this account', d.blocks.blocked),
            stat('Users who blocked this account', d.blocks.blockedBy))),
        section('Chats (' + d.chats.length + ')', ...chats)),
      el('div', { class: 'd-foot' }, actions));
  }

  /* ---------- actions ---------- */
  async function act(action, p) {
    if (action === 'ban' && !confirm(`Block @${p.username}? They will not be able to sign in.`)) return;
    try {
      await api(action, { user_id: p.id });
      toast(action === 'ban' ? 'User blocked' : 'User unblocked');
      await load();
    } catch (e) { toast(e.message); }
  }

  async function remove(p) {
    const typed = prompt(
      `Delete @${p.username}?\n\nThis permanently removes the account, profile, chat memberships, messages, reactions and uploaded files.\n\nType the username "${p.username}" to confirm:`);
    if (typed === null) return;
    try {
      const r = await api('delete', { user_id: p.id, confirm: typed.trim() });
      toast(`Account deleted (${r.files} file(s) removed)`);
      closeDrawer();
      await load();
    } catch (e) { toast(e.message); }
  }

  /* ---------- log ---------- */
  async function showLog() {
    try {
      const { log } = await api('log');
      $('#log-rows').replaceChildren(...(log.length
        ? log.map((r) => el('tr', {}, el('td', {}, fmt(r.created_at)), el('td', {}, pill(r.action, r.action === 'delete' ? 'ban' : 'neutral')), el('td', { class: 'id' }, r.target || '')))
        : [el('tr', {}, el('td', { colspan: '3', class: 'empty' }, 'No admin actions yet.'))]));
    } catch (e) { toast(e.message); }
  }

  function setTab(name) {
    const users = name === 'users';
    $('#users-panel').classList.toggle('hidden', !users);
    $('#log-panel').classList.toggle('hidden', users);
    $('#tab-users').classList.toggle('on', users);
    $('#tab-log').classList.toggle('on', !users);
    if (!users) showLog();
  }

  /* ---------- wiring ---------- */
  $('#l-go').onclick = async () => {
    const u = $('#l-user').value.trim().toLowerCase();
    const p = $('#l-pass').value;
    if (!u || !p) return showLogin('Enter your username and password.');
    $('#l-err').textContent = 'Signing in…';
    const { error } = await sb.auth.signInWithPassword({ email: `${u}@${cfg.USERNAME_EMAIL_DOMAIN}`, password: p });
    if (error) return showLogin('Sign-in failed. Check your username and password.');
    $('#l-pass').value = '';
    showAdmin();
  };
  $('#l-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#l-go').click(); });
  $('#logout').onclick = async () => { await sb.auth.signOut(); closeDrawer(); showLogin('You have been signed out.'); };
  $('#refresh').onclick = () => load();
  $('#purge').onclick = async () => {
    const typed = prompt('Delete uploaded files whose account no longer exists (orphan files).\n\nThese files cannot be opened by anyone. Type DELETE ORPHANS to confirm:');
    if (typed === null) return;
    try {
      const r = await api('purge_orphans', { confirm: typed.trim() });
      toast(`Cleaned ${r.files} orphan file(s) from ${r.folders} folder(s)`);
    } catch (e) { toast(e.message); }
  };
  $('#search').addEventListener('input', renderRows);
  document.querySelectorAll('#filters button').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    renderRows();
  }));
  $('#tab-users').onclick = () => setTab('users');
  $('#tab-log').onclick = () => setTab('log');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  sb.auth.getSession().then(({ data: { session } }) => (session ? showAdmin() : showLogin()));
})();
