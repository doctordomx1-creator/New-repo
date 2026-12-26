// ER Moto admin panel. Every action calls the admin-panel edge function, which checks admin rights on the server.
(function () {
  'use strict';
  const cfg = window.ER_CONFIG;
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ermoto-admin-auth' },
  });
  const API = cfg.SUPABASE_URL + '/functions/v1/admin-panel';
  const $ = (s) => document.querySelector(s);
  let users = [];
  let me = null;

  const toast = (msg) => {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.add('hidden'), 3000);
  };

  // The server may send short messages; show them in English.
  const ERRORS = {
    'Login lagbe': 'Please sign in again.',
    'Admin nai': 'This account is not an admin.',
    'Nijeke block kora jabe na': 'You cannot block your own account.',
    'Nijeke delete kora jabe na': 'You cannot delete your own account here.',
    'user_id lagbe': 'Missing user.',
    'Bad user id': 'Invalid user ID.',
    'Confirm username mile nai': 'The username you typed does not match. Nothing was deleted.',
    'User paoa jay ni': 'User not found.',
    'Ei action ta jane na': 'Unknown action.',
    'POST only': 'Invalid request.',
    'Bad request': 'Invalid request.',
  };
  function translateError(msg, status) {
    if (msg && ERRORS[msg]) return ERRORS[msg];
    if (status === 401) return 'Please sign in again.';
    if (status === 403) return 'This account is not an admin.';
    return msg || ('Request failed (' + status + ')');
  }

  async function api(action, extra) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Not signed in');
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_KEY, authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action, ...(extra || {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(translateError(body.error, res.status));
    return body;
  }

  const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '—');
  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') n.className = v;
      else if (k === 'onclick') n.onclick = v;
      else if (k === 'title') n.title = v;
      else if (k === 'disabled') n.disabled = !!v;
      else n.setAttribute(k, v);
    });
    kids.flat().forEach((c) => { if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return n;
  };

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

  async function load() {
    try {
      const data = await api('list');
      users = data.users;
      me = data.me;
      const mine = users.find((u) => u.id === me);
      $('#me-label').textContent = mine ? 'Signed in as @' + mine.username : '';
      $('#s-users').textContent = data.totals.users;
      $('#s-banned').textContent = data.totals.banned;
      $('#s-msgs').textContent = data.totals.messages;
      renderRows();
    } catch (e) {
      if (/not an admin|Please sign in|Not signed in/i.test(e.message)) {
        await sb.auth.signOut();
        return showLogin('This account is not an admin. Sign in again.');
      }
      toast(e.message);
    }
  }

  function renderRows() {
    const q = $('#search').value.trim().toLowerCase();
    const f = $('#filter').value;
    const rows = users.filter((u) => {
      if (f === 'active' && u.banned) return false;
      if (f === 'banned' && !u.banned) return false;
      if (f === 'admin' && !u.isAdmin) return false;
      if (!q) return true;
      return [u.displayName, u.username, u.id].some((x) => String(x || '').toLowerCase().includes(q));
    });
    const tbody = $('#rows');
    tbody.replaceChildren();
    if (!rows.length) {
      tbody.append(el('tr', {}, el('td', { colspan: '8', class: 'empty' }, 'No users match your search.')));
      return;
    }
    rows.forEach((u) => {
      const self = u.id === me;
      const status = [
        u.banned ? el('span', { class: 'badge b-ban' }, 'Blocked') : el('span', { class: 'badge b-ok' }, 'Active'),
        u.isAdmin ? el('span', { class: 'badge b-adm' }, 'Admin') : null,
      ];
      const copy = el('button', {
        title: 'Copy full ER ID',
        onclick: async () => { await navigator.clipboard.writeText(u.id); toast('ER ID copied'); },
      }, 'Copy');
      const actions = self
        ? el('span', { class: 'muted' }, 'This is you')
        : el('div', { class: 'acts' },
          u.banned
            ? el('button', { onclick: () => act('unban', u) }, 'Unblock')
            : el('button', { onclick: () => act('ban', u) }, 'Block'),
          el('button', { class: 'danger', onclick: () => remove(u), title: 'Permanently delete this account and its files' }, 'Delete account'));
      tbody.append(el('tr', {},
        el('td', { class: 'name' }, el('b', {}, u.displayName || '—'), el('small', {}, '@' + u.username)),
        el('td', {}, el('span', { class: 'id', title: u.id }, u.id), ' ', copy),
        el('td', {}, fmt(u.createdAt)),
        el('td', {}, fmt(u.lastSignIn)),
        el('td', {}, u.chats),
        el('td', {}, u.messages),
        el('td', {}, status),
        el('td', {}, actions)));
    });
  }

  async function act(action, u) {
    if (action === 'ban' && !confirm(`Block @${u.username}? They will not be able to sign in.`)) return;
    try {
      await api(action, { user_id: u.id });
      toast(action === 'ban' ? 'User blocked' : 'User unblocked');
      await load();
    } catch (e) { toast(e.message); }
  }

  async function remove(u) {
    const typed = prompt(
      `Delete @${u.username}?\n\nThis permanently removes the account, profile, chat memberships, messages, reactions and uploaded files.\n\nType the username "${u.username}" to confirm:`);
    if (typed === null) return;
    try {
      const r = await api('delete', { user_id: u.id, confirm: typed.trim() });
      toast(`Account deleted (${r.files} file(s) removed)`);
      await load();
    } catch (e) { toast(e.message); }
  }

  async function showLog() {
    try {
      const { log } = await api('log');
      const tb = $('#log-rows');
      tb.replaceChildren(...(log.length
        ? log.map((r) => el('tr', {}, el('td', {}, fmt(r.created_at)), el('td', {}, r.action), el('td', { class: 'id' }, r.target || '')))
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

  $('#l-go').onclick = async () => {
    const u = $('#l-user').value.trim().toLowerCase();
    const p = $('#l-pass').value;
    if (!u || !p) return showLogin('Enter your username and password.');
    $('#l-err').textContent = 'Signing in...';
    const { error } = await sb.auth.signInWithPassword({ email: `${u}@${cfg.USERNAME_EMAIL_DOMAIN}`, password: p });
    if (error) return showLogin('Sign-in failed. Check your username and password.');
    $('#l-pass').value = '';
    showAdmin();
  };
  $('#l-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#l-go').click(); });
  $('#logout').onclick = async () => { await sb.auth.signOut(); showLogin('You have been signed out.'); };
  $('#refresh').onclick = () => load();
  $('#search').addEventListener('input', renderRows);
  $('#filter').addEventListener('change', renderRows);
  $('#tab-users').onclick = () => setTab('users');
  $('#tab-log').onclick = () => setTab('log');

  sb.auth.getSession().then(({ data: { session } }) => (session ? showAdmin() : showLogin()));
})();
