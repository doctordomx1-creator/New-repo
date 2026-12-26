// ER Moto admin panel. Every control calls the admin-panel edge function, which checks admin rights on the server.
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
    toast.t = setTimeout(() => t.classList.add('hidden'), 2800);
  };

  async function api(action, extra) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Login lagbe');
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_KEY, authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ action, ...(extra || {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Error ' + res.status);
    return body;
  }

  const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '—');
  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') n.className = v;
      else if (k === 'onclick') n.onclick = v;
      else if (k === 'title') n.title = v;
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
      $('#s-users').textContent = data.totals.users;
      $('#s-banned').textContent = data.totals.banned;
      $('#s-msgs').textContent = data.totals.messages;
      renderRows();
    } catch (e) {
      if (/Admin nai|Login lagbe/.test(e.message)) {
        await sb.auth.signOut();
        return showLogin(e.message === 'Admin nai' ? 'Ei account admin na.' : 'Abar login koro.');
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
      tbody.append(el('tr', {}, el('td', { colspan: '8', class: 'empty' }, 'Kono user paoa jay ni')));
      return;
    }
    rows.forEach((u) => {
      const self = u.id === me;
      const status = [
        u.banned ? el('span', { class: 'badge b-ban' }, 'Blocked') : el('span', { class: 'badge b-ok' }, 'Active'),
        u.isAdmin ? el('span', { class: 'badge b-adm' }, 'Admin') : null,
      ];
      const copy = el('button', {
        title: 'Full ID copy koro',
        onclick: async () => { await navigator.clipboard.writeText(u.id); toast('ID copy hoyeche'); },
      }, 'Copy');
      tbody.append(el('tr', {},
        el('td', { class: 'name' }, el('b', {}, u.displayName || '—'), el('small', {}, '@' + u.username)),
        el('td', {}, el('div', { class: 'id', title: u.id }, u.id), copy),
        el('td', {}, fmt(u.createdAt)),
        el('td', {}, fmt(u.lastSignIn)),
        el('td', {}, u.chats),
        el('td', {}, u.messages),
        el('td', {}, status),
        el('td', {}, self ? el('span', { class: 'muted' }, 'Tumi') : el('div', { class: 'acts' },
          u.banned
            ? el('button', { onclick: () => act('unban', u) }, 'Unblock')
            : el('button', { onclick: () => act('ban', u) }, 'Block'),
          el('button', { class: 'danger', onclick: () => remove(u) }, 'Delete')))));
    });
  }

  async function act(action, u) {
    if (action === 'ban' && !confirm(`@${u.username} ke block korte chao? Se ar login korte parbe na.`)) return;
    try {
      await api(action, { user_id: u.id });
      toast(action === 'ban' ? 'Block kora hoyeche' : 'Unblock kora hoyeche');
      await load();
    } catch (e) { toast(e.message); }
  }

  async function remove(u) {
    const typed = prompt(
      `@${u.username} (${u.id}) er account, profile, chat membership, message ar uploaded file sob permanently delete hobe.\n\nNishchit hole username "${u.username}" likho:`);
    if (typed === null) return;
    try {
      const r = await api('delete', { user_id: u.id, confirm: typed.trim() });
      toast(`Delete hoyeche (${r.files} ta file mucha hoyeche)`);
      await load();
    } catch (e) { toast(e.message); }
  }

  async function showLog() {
    try {
      const { log } = await api('log');
      const tb = $('#log-rows');
      tb.replaceChildren(...(log.length
        ? log.map((r) => el('tr', {}, el('td', {}, fmt(r.created_at)), el('td', {}, r.action), el('td', { class: 'id' }, r.target || '')))
        : [el('tr', {}, el('td', { colspan: '3', class: 'empty' }, 'Ekhono kono action nai'))]));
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
    if (!u || !p) return showLogin('Username ar passphrase din');
    $('#l-err').textContent = 'Login hocche...';
    const { error } = await sb.auth.signInWithPassword({ email: `${u}@${cfg.USERNAME_EMAIL_DOMAIN}`, password: p });
    if (error) return showLogin('Login hoy nai. Username/passphrase check koro.');
    $('#l-pass').value = '';
    showAdmin();
  };
  $('#l-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#l-go').click(); });
  $('#logout').onclick = async () => { await sb.auth.signOut(); showLogin('Logout hoyeche'); };
  $('#refresh').onclick = () => load();
  $('#search').addEventListener('input', renderRows);
  $('#filter').addEventListener('change', renderRows);
  $('#tab-users').onclick = () => setTab('users');
  $('#tab-log').onclick = () => setTab('log');

  sb.auth.getSession().then(({ data: { session } }) => (session ? showAdmin() : showLogin()));
})();
