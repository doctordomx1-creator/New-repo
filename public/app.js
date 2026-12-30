(() => {
  'use strict';

  const T = (key, vars) => (window.ERi18n ? window.ERi18n.t(key, vars) : key);

  /* ================= supabase ================= */
  // Public (publishable) settings. Same values as config.js; the fallback keeps the app working if config.js fails to load.
  const cfg = Object.assign({
    SUPABASE_URL: 'https://chfoborxndbpikqjykpf.supabase.co',
    SUPABASE_KEY: 'sb_publishable_yARq1A8ErFFwxUIdmpIvzg_z7pQ-RAz',
  }, window.ER_CONFIG || {});
  // Some WebViews can resolve fetch() with an empty value; turn that into a clear error instead of a crash.
  const safeFetch = async (input, init) => {
    const res = await window.fetch(input, init);
    if (!res) throw new Error(T('Server theke response paoa jay ni. Internet check koro.'));
    return res;
  };
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: safeFetch },
    realtime: { params: { apikey: cfg.SUPABASE_KEY } },
  });
  const BUCKET = 'chat-media';
  const EC = window.ERCrypto;            // end-to-end encryption helpers (crypto.js)
  // Secret passphrase: 5-64 characters.
  const PIN_RE = /^.{5,64}$/u;
  const PIN_HELP = T('The secret passphrase must be 5-64 characters (letters, numbers and symbols are fine)');
  const LOCKED_TEXT = T('🔒 This message cannot be opened on this device');
  const LEGACY_CHAT = T('This chat is from before encryption and cannot be opened. Start a new chat.');
  const chatKeys = new Map();            // conversationId -> AES chat key (memory only)
  const mediaUrls = new Map();           // storage path -> decrypted blob URL (memory only)
  let myPriv = null;                     // my identity private key (non-extractable)

  /* ================= state ================= */
  const state = {
    me: null,                 // my profile: {id, username, displayName, bio, avatar, createdAt}
    convos: [],
    hiddenChats: {},          // convo id -> time it was hidden on this device
    archived: {},             // convo id -> true, kept out of the main list (this device only)
    wallpapers: {},           // convo id -> wallpaper key (this device only)
    starred: {},              // message id -> true (this device only)
    pinnedChats: {},          // convo id -> true, shown at the top of the list (this device only)
    loadedMedia: new Set(),   // message ids whose photo was opened while data saver is on
    activeId: null,           // conversation uuid
    messages: [],
    hasMore: false,
    loadingOlder: false,
    search: '',
    userResults: [],
    searchTimer: null,
    online: new Set(),        // user ids online (presence)
    typing: new Map(),        // conversationId -> Map(userId -> {name, timer})
    chan: null,               // realtime channel
    chanReady: false,
    wasReady: false,
    drafts: {},
    rec: null,                // active voice recording
    notified: new Set(),
    profiles: new Map(),      // userId -> {displayName, avatar}
    filter: 'all',            // chat list filter: all | unread | groups
    replyTo: null,            // message being replied to: {conversationId, payload}
    reactions: new Map(),     // message id -> Map(userId -> emoji)
    statuses: [],             // visible statuses (decrypted): {id, userId, name, avatar, text, createdAt, mine}
    selectMode: false,        // multi-select for forward/delete
    selected: new Set(),
    hidden: new Set(),        // message ids hidden on this device only
    blocked: new Set(),       // user ids I blocked
    reads: new Map(),         // userId -> last_read_at (ms) for the active chat
  };

  const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
  const VIDEO_MAX_BYTES = 25 * 1024 * 1024;
  const AUDIO_MAX_BYTES = 10 * 1024 * 1024;
  const EMOJIS = ['😀', '😂', '😍', '🥰', '😎', '😊', '😢', '😡', '😘', '🤔',
    '😅', '🥳', '😴', '🤩', '😜', '🥺', '👍', '👎', '👏', '🙏',
    '🙌', '💪', '👋', '🤝', '❤️', '🔥', '✨', '💯', '🎉', '🌹',
    '☕', '🍕', '🍛', '🏍️', '📷', '🎤', '✅', '❌', '🌙', '😇'];

  const $ = (sel) => document.querySelector(sel);

  /* ================= helpers ================= */
  // Safe element builder: strings are inserted as text (no XSS).
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'aria-label') el.setAttribute(k, T(String(v)));
      else if (k === 'placeholder' || k === 'title' || k === 'alt') el[k] = T(String(v));
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    // flatten one level (Array.prototype.flat is missing on older Android WebViews)
    const flatKids = [];
    for (const c of children) { if (Array.isArray(c)) flatKids.push(...c); else flatKids.push(c); }
    for (const c of flatKids) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(typeof c === 'string' ? T(c) : String(c)));
    }
    return el;
  }

  // Line icons (static markup, stroke = currentColor). Used instead of emoji for a consistent premium look.
  const ICON_PATHS = {
    back: '<path d="M15 18l-6-6 6-6"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
    video: '<rect x="2" y="6" width="14" height="12" rx="2.5"/><path d="M22 8.5l-6 4 6 4z"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    close: '<path d="M18 6L6 18M6 6l12 12"/>',
    reply: '<path d="M9 17l-5-5 5-5"/><path d="M4 12h11a5 5 0 0 1 5 5v2"/>',    camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z"/>',
    chevron: '<path d="M9 18l6-6-6-6"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',

    eyeoff: '<path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-6 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 5.1A10.9 10.9 0 0 1 12 5c6 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2M1 1l22 22"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  };
  function icon(name, size = 20) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICON_PATHS[name] || '';
    return svg;
  }

  // User-written text (names, messages, bios). Never translated.
  const U = (text) => document.createTextNode(String(text ?? ''));

  function toast(msg) {
    const t = $('#toast');
    t.textContent = T(String(msg));
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2800);
  }
  // Show the real error text instead of failing silently (helps find device-only problems)
  let lastErrShown = 0;
  function showErr(e) {
    const m = (e && (e.message || e.error_description || e.msg)) || String(e);
    if (Date.now() - lastErrShown < 1500) return;
    lastErrShown = Date.now();
    try { toast(T('Problem: ') + String(m).slice(0, 160)); } catch (x) { /* ignore */ }
  }
  function safeRun(fn) {
    return function () {
      try {
        const r = fn.apply(this, arguments);
        if (r && typeof r.catch === 'function') r.catch(showErr);
      } catch (e) { showErr(e); }
    };
  }
  window.addEventListener('error', (e) => showErr(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => showErr(e.reason));

  function colorFor(seed) {
    const hues = [262, 292, 322, 340, 200, 230];
    const n = typeof seed === 'number' ? seed : [...String(seed)].reduce((a, c) => a + c.charCodeAt(0), 0);
    return `hsl(${hues[n % hues.length]} 65% 52%)`;
  }
  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/).slice(0, 2);
    return parts.map((p) => Array.from(p)[0] || '').join('').toUpperCase() || '?';
  }
  function avatarEl({ name = '?', avatar, seed = 0 }, size = 40) {
    const el = h('div', {
      class: 'avatar',
      style: `width:${size}px;height:${size}px;background:${colorFor(seed)};font-size:${Math.round(size * 0.4)}px`,
    });
    if (avatar) el.append(h('img', { src: avatar, alt: '', loading: 'lazy' }));
    else el.textContent = initials(name);
    return el;
  }
  function labelled(text, control) {
    return h('label', { class: 'field' }, h('span', {}, text), control);
  }
  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function fmtShort(ts) {
    const d = new Date(ts);
    if (d.toDateString() === new Date().toDateString()) return fmtTime(ts);
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }
  function dayLabel(ts) {
    const d = new Date(ts);
    const today = new Date();
    const yest = new Date();
    yest.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return T('Aj');
    if (d.toDateString() === yest.toDateString()) return T('Gotokal');
    return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function fmtDur(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  const dayKey = (ts) => new Date(ts).toDateString();
  const activeConvo = () => state.convos.find((c) => c.id === state.activeId) || null;
  const logoImg = (cls = '') => h('img', { class: 'logo-img ' + cls, src: '/logo.svg', alt: 'ER Moto' });

  function mergeMessages(a, b) {
    const map = new Map();
    for (const m of [...a, ...b]) map.set(m.id, m);
    return [...map.values()].sort((x, y) => x.id - y.id);
  }

  function randomHex(len = 32) {
    const bytes = new Uint8Array(len / 2);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Turns an error from supabase-js into a friendly message.
  function fail(error) {
    const raw = (error && (error.message || error.error_description)) || '';
    let msg = raw || T('Kichu ekta vul hoyeche');
    if (/Invalid login credentials/i.test(raw)) msg = T('Username ba password bhul');
    else if (/already registered|already exists|Database error saving new user|duplicate key/i.test(raw)) msg = T('Ei username ta already ache, arekta din');
    else if (/at least 6/i.test(raw)) msg = T('Password kompokhe 6 character hote hobe');
    else if (/Failed to fetch|NetworkError|network/i.test(raw)) msg = T('Internet connection check koro');
    return new Error(msg);
  }

  // Storage public URL for a stored path
  const attachUrl = (path) => (path ? sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl : null);

  function toProfile(r) {
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name ?? r.displayName,
      bio: r.bio || '',
      avatar: r.avatar_url ?? r.avatar ?? null,
      createdAt: r.created_at ?? r.createdAt,
      pubkey: r.pubkey ?? null,
    };
  }

  function cacheProfile(p) {
    state.profiles.set(p.id, { displayName: p.displayName, avatar: p.avatar });
  }

  async function ensureProfiles(ids) {
    const missing = [...new Set(ids)].filter((id) => !state.profiles.has(id));
    if (!missing.length) return;
    const { data } = await sb.from('profiles').select('id,display_name,avatar_url').in('id', missing);
    (data || []).forEach((r) => state.profiles.set(r.id, { displayName: r.display_name, avatar: r.avatar_url }));
  }

  /* ================= e2ee helpers ================= */
  // Returns the chat key for a conversation (cached in memory after the first unwrap).
  async function keyFor(cid, wrap) {
    if (chatKeys.has(cid)) return chatKeys.get(cid);
    if (!wrap || !myPriv) return null;
    const k = await EC.unwrapChatKey(wrap, myPriv);
    chatKeys.set(cid, k);
    return k;
  }

  async function chatKeyFor(cid) {
    if (chatKeys.has(cid)) return chatKeys.get(cid);
    let c = state.convos.find((x) => x.id === cid);
    if (!c) { await loadConvos().catch(() => {}); c = state.convos.find((x) => x.id === cid); }
    return c ? keyFor(cid, c.wrappedKey).catch(() => null) : null;
  }

  // Decrypts a media file into a blob URL (cached per storage path).
  async function mediaUrl(path, p) {
    if (mediaUrls.has(path)) return mediaUrls.get(path);
    const res = await fetch(attachUrl(path));
    if (!res.ok) throw new Error(T('File download hocche na'));
    const plain = await EC.openFile(await res.arrayBuffer(), p.k, p.iv);
    const url = URL.createObjectURL(new Blob([plain], { type: p.m || 'application/octet-stream' }));
    mediaUrls.set(path, url);
    return url;
  }

  // Turns a stored row into displayable fields. Rows written before E2EE have plaintext in body.
  async function unpackRow(r, cid, key, full) {
    if (r.deleted) return { body: null, attachment: null, duration: null, locked: false, pendingMedia: null };
    if (!EC.isSealed(r.body)) {
      return { body: r.body || null, attachment: full ? attachUrl(r.attachment_path) : null,
        duration: r.duration || null, locked: false, pendingMedia: null };
    }
    if (!key) return { body: LOCKED_TEXT, attachment: null, duration: null, locked: true, pendingMedia: null };
    let p;
    try { p = await EC.openJSON(key, r.body, cid); } catch { return { body: LOCKED_TEXT, attachment: null, duration: null, locked: true, pendingMedia: null }; }
    let attachment = null;
    let pendingMedia = null;
    if (full && r.attachment_path) {
      if (r.kind === 'video' && !mediaUrls.has(r.attachment_path)) {
        // videos can be large: download and decrypt only when the user taps play
        pendingMedia = { path: r.attachment_path, p };
      } else {
        try { attachment = await mediaUrl(r.attachment_path, p); } catch { attachment = null; }
      }
    }
    return { body: p.b || null, attachment, duration: p.d || null, locked: false, pendingMedia, reply: p.r || null, fileName: p.n || null, fileSize: p.s || null };
  }

  // Normalizes a message row (from REST or realtime) into the UI shape.
  async function decodeMsg(r, sender, key) {
    const cached = state.profiles.get(r.sender_id) || { displayName: '?', avatar: null };
    const s = sender || cached;
    const u = await unpackRow(r, r.conversation_id, key, true);
    return {
      id: Number(r.id),
      conversationId: r.conversation_id,
      senderId: r.sender_id,
      senderName: s.displayName,
      senderAvatar: s.avatar || null,
      kind: r.kind || 'text',
      body: u.body,
      attachment: u.attachment,
      attachmentPath: r.attachment_path || null,
      duration: u.duration,
      pendingMedia: u.pendingMedia,
      reply: u.reply || null,
      fileName: u.fileName || null,
      fileSize: u.fileSize || null,
      deleted: !!r.deleted,
      edited: !!r.edited_at,
      locked: u.locked,
      createdAt: r.created_at,
    };
  }

  // Normalizes a conversation row from list_conversations(); the last message preview is decrypted.
  async function normConvo(r) {
    const members = (r.members || []).map(toProfile);
    members.forEach(cacheProfile);
    const me = state.me.id;
    let title = r.name;
    let avatar = null;
    let otherUserId = null;
    const wrappedKey = r.my_key || null;
    if (r.type === 'group' && EC.isSealed(r.name)) {
      const gk = await keyFor(r.id, wrappedKey).catch(() => null);
      const opened = gk ? await EC.openJSON(gk, r.name, 'group-name').catch(() => null) : null;
      title = opened && opened.n ? opened.n : T('🔒 Group');
    }
    if (r.type === 'direct') {
      const o = members.find((m) => m.id !== me);
      title = o ? o.displayName : T('Unknown user');
      avatar = o ? o.avatar : null;
      otherUserId = o ? o.id : null;
    }
    let lastMessage = null;
    if (r.last_message) {
      const lm = r.last_message;
      const key = await keyFor(r.id, wrappedKey).catch(() => null);
      const u = await unpackRow({ body: lm.body, attachment_path: lm.attachment, duration: lm.duration, deleted: lm.deleted },
        r.id, key, false);
      lastMessage = { ...lm, body: u.body, attachment: null, deleted: !!lm.deleted, locked: u.locked };
    }
    return {
      id: r.id,
      type: r.type,
      title,
      avatar,
      otherUserId,
      members,
      wrappedKey,
      lastMessage,
      unread: Number(r.unread) || 0,
      updatedAt: r.updated_at,
    };
  }

  /* ================= auth ================= */
  const emailOf = (username) => `${username.toLowerCase()}@${cfg.USERNAME_EMAIL_DOMAIN}`;

  function renderAuth(mode = 'login', error = '') {
    const isLogin = mode === 'login';
    const form = h('form', { class: 'auth-form', autocomplete: 'on' },
      h('div', { class: 'tabs' },
        h('button', { type: 'button', class: 'tab' + (isLogin ? ' active' : ''), onclick: () => renderAuth('login') }, 'Login'),
        h('button', { type: 'button', class: 'tab' + (!isLogin ? ' active' : ''), onclick: () => renderAuth('register') }, T('Create account'))),
      !isLogin ? labelled('Display name', h('input', { name: 'displayName', placeholder: T('e.g. Rahim Ahmed'), maxlength: 40, required: true, autocomplete: 'name' })) : null,
      labelled('Username', h('input', { name: 'username', placeholder: T('a-z, 0-9, _ (e.g. rahim_01)'), maxlength: 20, required: true, autocomplete: 'username', autocapitalize: 'none' })),
      labelled('Password', h('input', { name: 'password', type: 'password', placeholder: T('At least 6 characters'), maxlength: 100, required: true, autocomplete: isLogin ? 'current-password' : 'new-password' })),
      !isLogin ? labelled(T('Secret passphrase (5+ characters)'), h('input', { name: 'pin', type: 'password', placeholder: T('e.g. moto-ride-2026'), minlength: 5, maxlength: 64, required: true, autocomplete: 'new-password' })) : null,
      !isLogin ? h('small', { class: 'muted' }, 'Your messages are encrypted with this passphrase. If you forget it, old messages cannot be opened on a new device. Do not share it; write it down somewhere safe.') : null,
      error ? h('div', { class: 'error' }, error) : null,
      h('button', { class: 'btn primary wide', type: 'submit' }, isLogin ? 'Login' : T('Create account')));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = {};
      new FormData(form).forEach((v, k) => { data[k] = v; });
      const username = String(data.username || '').trim().toLowerCase();
      const password = String(data.password || '');
      const displayName = String(data.displayName || '').trim();
      const btn = form.querySelector('button[type=submit]');
      try {
        if (!/^[a-z0-9_]{3,20}$/.test(username)) throw new Error(T('Username must be 3-20 characters: a-z, 0-9 and _ only'));
        if (!isLogin && (displayName.length < 1 || displayName.length > 40)) throw new Error(T('Display name must be 1-40 characters'));
        if (password.length < 6) throw new Error(T('Password must be at least 6 characters'));
        const pin = String(data.pin || '');
        if (!isLogin && !PIN_RE.test(pin)) throw new Error(PIN_HELP);
        btn.disabled = true;
        btn.textContent = T('Please wait...');
        if (isLogin) {
          const { error: err } = await sb.auth.signInWithPassword({ email: emailOf(username), password });
          if (err) throw fail(err);
        } else {
          const { data: out, error: err } = await sb.auth.signUp({
            email: emailOf(username),
            password,
            options: { data: { username, display_name: displayName } },
          });
          if (err) throw fail(err);
          if (!out.session) throw new Error(T('Account was created but sign-in failed. Please try logging in.'));
          await setupKeys(out.session.user.id, pin);
        }
        const { data: { session } } = await sb.auth.getSession();
        await startApp(session.user.id);
      } catch (err) {
        renderAuth(mode, err.message);
      }
    });

    $('#root').replaceChildren(h('div', { class: 'auth-wrap' },
      h('div', { class: 'brand-big' },
        logoImg('big'),
        h('h1', {}, 'ER Moto'),
        h('p', {}, T('Real-time chat with friends and family'))),
      form));
  }

  // loads my profile + conversations, then shows the chat UI
  /* ================= push notifications =================
     Android (Capacitor): FCM token is saved in device_tokens; the server pushes
     "New message" / "Incoming call" even when the app is closed.
     Browser: Web Push subscriptions (push_subscriptions) are used by the server too. */
  const FCM_TOKEN_KEY = 'ermoto_fcm_token';
  let pendingOpen = null;

  // Fire-and-forget: asks the server to notify the other members of a chat.
  function pushNotify(cid, kind = 'message') {
    sb.auth.getSession().then(({ data: { session } }) => {
      if (!session) return;
      return fetch(cfg.SUPABASE_URL + '/functions/v1/notify-push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_KEY, authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ cid, kind }),
      });
    }).catch(() => {});
  }

  function openPendingChat(tries = 0) {
    if (!pendingOpen) return;
    const c = state.convos.find((x) => x.id === pendingOpen);
    if (c) { pendingOpen = null; openConvo(c.id); return; }
    if (tries < 20) setTimeout(() => openPendingChat(tries + 1), 500);
  }

  async function removeDeviceToken() {
    const t = localStorage.getItem(FCM_TOKEN_KEY);
    if (!t) return;
    localStorage.removeItem(FCM_TOKEN_KEY);
    await sb.from('device_tokens').delete().eq('token', t).then(() => {}, () => {});
  }

  let nativeListenersAdded = false;
  async function initNativePush() {
    if (!window.ER_NATIVE_PUSH) return; // Firebase not configured in this build
    const Cap = window.Capacitor;
    if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;

    const P = Cap.Plugins && Cap.Plugins.PushNotifications;
    if (!P) return;
    // Android notification channels: heads-up with sound for messages, max priority for calls
    await P.createChannel({ id: 'messages', name: T('Messages'), description: T('New chat messages'), importance: 4, visibility: 1, sound: 'default', vibration: true }).catch(() => {});
    await P.createChannel({ id: 'calls', name: T('Calls'), description: T('Incoming calls'), importance: 5, visibility: 1, sound: 'default', vibration: true }).catch(() => {});
    let perm = await P.checkPermissions();
    if (perm.receive === 'prompt') perm = await P.requestPermissions();
    if (perm.receive !== 'granted') { localStorage.setItem('ermoto_push_on', '0'); return; }
    localStorage.setItem('ermoto_push_on', '1');
    if (!nativeListenersAdded) { nativeListenersAdded = true; addNativePushListeners(P); }
    await P.register();
  }

  function addNativePushListeners(P) {
    P.addListener('registration', async (tok) => {
      if (!state.me) return;
      const prev = localStorage.getItem(FCM_TOKEN_KEY);
      if (prev && prev !== tok.value) await sb.from('device_tokens').delete().eq('token', prev).then(() => {}, () => {});
      localStorage.setItem(FCM_TOKEN_KEY, tok.value);
      await sb.from('device_tokens').upsert({ token: tok.value, user_id: state.me.id, platform: 'android' }).then(() => {}, () => {});
    });
    P.addListener('registrationError', () => toast(T('Notification setup hoyni. Internet check koro.')));
    P.addListener('pushNotificationActionPerformed', (a) => {
      const cid = a && a.notification && a.notification.data && a.notification.data.cid;
      if (cid) { pendingOpen = cid; openPendingChat(); }
    });
  }

  async function startApp(uid) {
    const { data, error } = await sb.from('profiles').select('*').eq('id', uid).single();
    if (error || !data) throw new Error(T('Profile paoa jay ni. Abar login koro.'));
    state.me = toProfile(data);
    cacheProfile(state.me);
    await ensureIdentity(uid);
    state.hidden = new Set(JSON.parse(localStorage.getItem('ermoto_hidden:' + uid) || '[]'));
    state.hiddenChats = JSON.parse(localStorage.getItem('ermoto_hidden_chats:' + uid) || '{}');
    state.archived = JSON.parse(localStorage.getItem('ermoto_archived:' + uid) || '{}');
    state.wallpapers = JSON.parse(localStorage.getItem('ermoto_wall:' + uid) || '{}');
    state.starred = JSON.parse(localStorage.getItem('ermoto_starred:' + uid) || '{}');
    state.pinnedChats = JSON.parse(localStorage.getItem('ermoto_pinned_chats:' + uid) || '{}');
    state.loadedMedia = new Set();
    const { data: blk } = await sb.from('blocks').select('blocked').eq('blocker', uid);
    state.blocked = new Set((blk || []).map((r) => r.blocked));
    initNativePush().catch(() => {});
    await loadConvos();
    buildShell();
    connectRealtime();
    startLastSeenHeartbeat();
    checkForUpdate();
    startUpdateWatch();
    loadStatuses().catch(() => {});
    window.ERCalls.init({
      sb,
      EC,
      me: () => state.me,
      chatKeyFor,
      toast,
      nameOf: (cid, uid) => {
        const c = state.convos.find((x) => x.id === cid);
        const m = c && c.members.find((x) => x.id === uid);
        return m ? m.displayName : T('Friend');
      },
      logCall: (cid, body) => sendPayload(cid, { kind: 'call', body }).then((m) => onNewMessage(m)),
      pushCall: (cid) => pushNotify(cid, 'call'),
      t: T,
    });
  }

  /* ----- reply, hide, read ticks ----- */
  function replyPreview(m) {
    if (m.kind === 'image') return '📷 Photo';
    if (m.kind === 'video') return '🎥 Video';
    if (m.kind === 'audio') return '🎤 Voice message';
    if (m.kind === 'call') return T('📞 Call');
    if (m.kind === 'file') return '📎 ' + (m.fileName || T('File'));
    return String(m.body || '').slice(0, 80);
  }

  function setReply(m) {
    state.replyTo = { conversationId: m.conversationId, payload: { i: m.id, n: m.senderName, t: replyPreview(m) } };
    renderReplyBar();
    const ta = $('#composer textarea');
    if (ta) ta.focus();
  }

  function renderReplyBar() {
    const bar = $('#reply-bar');
    if (!bar) return;
    if (state.selectMode) {
      const picked = state.messages.filter((m) => state.selected.has(m.id));
      bar.classList.remove('hidden');
      bar.replaceChildren(
        h('span', { class: 'sel-count' }, String(state.selected.size) + ' ' + T('selected')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => openForwardPicker(picked) }, T('Forward')),
        h('button', { class: 'btn danger', type: 'button', onclick: () => deleteSelected() }, T('Delete')),
        h('button', { class: 'btn ghost', type: 'button', onclick: endSelect }, T('Cancel')));
      return;
    }
    const r = state.replyTo && state.replyTo.conversationId === state.activeId ? state.replyTo.payload : null;
    bar.classList.toggle('hidden', !r);
    bar.replaceChildren(...(r ? [
      h('div', { class: 'reply-text' }, h('b', {}, U(r.n)), h('span', {}, U(r.t))),
      h('button', { class: 'icon-btn', type: 'button', title: T('Reply bondho koro'), onclick: () => { state.replyTo = null; renderReplyBar(); } }, '✕'),
    ] : []));
  }

  function hideMessage(id) {
    state.hidden.add(id);
    localStorage.setItem('ermoto_hidden:' + state.me.id, JSON.stringify([...state.hidden].slice(-2000)));
    renderMessageList();
  }

  // Read ticks: a message of mine is "seen" when another member's last_read_at is at or after its time.
  async function loadReads(cid) {
    const { data } = await sb.from('conversation_members').select('user_id,last_read_at').eq('conversation_id', cid);
    state.reads = new Map((data || []).filter((r) => r.last_read_at).map((r) => [r.user_id, Date.parse(r.last_read_at)]));
    if (cid === state.activeId) renderMessageList();
  }

  function tickNode(m) {
    const t = Date.parse(m.createdAt);
    const seen = [...state.reads.entries()].some(([uid, ts]) => uid !== state.me.id && ts >= t);
    return h('span', { class: 'ticks' + (seen ? ' seen' : ''), title: seen ? T('Dekha hoyeche') : T('Pathano hoyeche') }, seen ? '✓✓' : '✓');
  }

  /* ----- passphrase change, recovery key, block ----- */
  const normPhrase = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  async function changePassphrase(oldPass, newPass) {
    const me = state.me.id;
    const { data: row, error } = await sb.from('user_keys').select('enc_privkey,pin_salt').eq('user_id', me).maybeSingle();
    if (error || !row) throw new Error(T('Key paoa jay ni'));
    const pk = await EC.unwrapPkcs8(oldPass, row.enc_privkey, row.pin_salt);
    const w = await EC.wrapPkcs8(newPass, pk);
    pk.fill(0);
    const { error: uErr } = await sb.from('user_keys').update({ enc_privkey: w.enc, pin_salt: w.salt }).eq('user_id', me);
    if (uErr) throw fail(uErr);
  }

  async function makeRecoveryKey(pass) {
    const me = state.me.id;
    const { data: row, error } = await sb.from('user_keys').select('enc_privkey,pin_salt').eq('user_id', me).maybeSingle();
    if (error || !row) throw new Error(T('Key paoa jay ni'));
    const pk = await EC.unwrapPkcs8(pass, row.enc_privkey, row.pin_salt);
    const phrase = EC.newRecoveryPhrase();
    const w = await EC.wrapPkcs8(normPhrase(phrase), pk);
    pk.fill(0);
    const { error: uErr } = await sb.from('user_keys').update({ rec_enc: w.enc, rec_salt: w.salt }).eq('user_id', me);
    if (uErr) throw fail(uErr);
    return phrase;
  }

  // Full-page prompt for the recovery key. Returns the typed text.
  function askRecovery(error = '') {
    return new Promise((resolve) => {
      const input = h('input', { name: 'recovery', autocomplete: 'off', autocapitalize: 'none', placeholder: 'abcdef-ghjkmn-...' });
      const form = h('form', { class: 'auth-form' },
        h('h2', {}, T('Recovery key diye kholo')),
        h('p', { class: 'muted' }, T('Jeta kagoje likhe rakhechile, seta dao. Passphrase er bodole eta diye account kholo.')),
        labelled(T('Recovery key'), input),
        error ? h('div', { class: 'error' }, error) : null,
        h('button', { class: 'btn primary wide', type: 'submit' }, 'Unlock'),
        h('button', {
          class: 'btn ghost wide', type: 'button',
          onclick: async () => {
            await sb.auth.signOut().catch(() => {});
            await EC.local.clearAll().catch(() => {});
            renderAuth();
          },
        }, 'Logout'));
      form.addEventListener('submit', (e) => { e.preventDefault(); resolve(input.value); });
      $('#root').replaceChildren(h('div', { class: 'auth-wrap' },
        h('div', { class: 'brand-big' }, logoImg('big'), h('h1', {}, 'ER Moto')),
        form));
      input.focus();
    });
  }

  // Restores the identity with the recovery key, then asks for a new passphrase.
  async function recoverIdentity(uid, row) {
    if (!row.rec_enc) throw new Error(T('Ei account e recovery key set kora nei. Passphrase diye login koro.'));
    let phrase = await askRecovery();
    let pk = null;
    for (;;) {
      try { pk = await EC.unwrapPkcs8(normPhrase(phrase), row.rec_enc, row.rec_salt); break; }
      catch { phrase = await askRecovery(T('Recovery key bhul. Abar chesta koro.')); }
    }
    const pin = await askPin('setup', T('Notun passphrase set koro'));
    const w = await EC.wrapPkcs8(pin, pk);
    const { error } = await sb.from('user_keys').update({ enc_privkey: w.enc, pin_salt: w.salt }).eq('user_id', uid);
    if (error) throw fail(error);
    const id = await EC.importPkcs8(pk);
    pk.fill(0);
    return id;
  }

  function openSecurityModal() {
    const oldIn = h('input', { type: 'password', maxlength: 64, autocomplete: 'current-password', placeholder: T('Ekhon passphrase') });
    const newIn = h('input', { type: 'password', maxlength: 64, autocomplete: 'new-password', placeholder: 'Notun passphrase (5+ character)' });
    const newIn2 = h('input', { type: 'password', maxlength: 64, autocomplete: 'new-password', placeholder: T('Notun passphrase abar') });
    const recIn = h('input', { type: 'password', maxlength: 64, autocomplete: 'current-password', placeholder: 'Passphrase' });

    const saveNew = async () => {
      try {
        if (!PIN_RE.test(newIn.value)) throw new Error(PIN_HELP);
        if (newIn.value !== newIn2.value) throw new Error(T('Duita passphrase mille na'));
        await changePassphrase(oldIn.value, newIn.value);
        closeModal();
        toast(T('Passphrase change hoyeche ✔'));
      } catch (e) { toast(e.message); }
    };

    const makeRec = async () => {
      try {
        const phrase = await makeRecoveryKey(recIn.value);
        openModal(T('Recovery key'), [
          h('p', {}, T('Ei key ta kagoje likhe rakho. Passphrase bhule gele ei key diye account kholbe. Kauke dibe na.')),
          h('div', { class: 'recovery-code' }, phrase),
        ], [h('button', { class: 'btn primary', onclick: () => { closeModal(); toast(T('Recovery key save hoyeche')); } }, T('Ami likhe rakhlam'))]);
      } catch (e) { toast(e.message); }
    };

    const blockedRows = [...state.blocked].map((id) => h('div', { class: 'member-row' },
      h('div', {}, h('b', {}, U((state.profiles.get(id) || {}).displayName || T('User')))),
      h('button', { class: 'btn ghost', onclick: () => unblockUser(id) }, T('Unblock'))));

    openModal(T('Security'), [
      h('h3', {}, T('Passphrase change')),
      labelled(T('Ekhon passphrase'), oldIn),
      labelled('Notun passphrase', newIn),
      labelled(T('Notun passphrase abar'), newIn2),
      h('button', { class: 'btn primary wide', onclick: saveNew }, T('Passphrase change koro')),
      h('h3', {}, T('Recovery key')),
      h('p', { class: 'muted' }, T('Passphrase bhule gele ei key diye account kholte parbe.')),
      labelled(T('Passphrase (confirm)'), recIn),
      h('button', { class: 'btn wide', onclick: makeRec }, T('Recovery key toiri / notun koro')),
      h('h3', {}, T('Blocked users')),
      ...(blockedRows.length ? blockedRows : [h('div', { class: 'muted' }, T('Kauke block kora nai'))]),
    ], []);
  }

  async function blockUser(id) {
    if (!confirm(T('Ei user ke block korbe? Tar sathe notun message hobe na.'))) return;
    const { error } = await sb.from('blocks').insert({ blocker: state.me.id, blocked: id });
    if (error) return toast(fail(error).message);
    state.blocked.add(id);
    closeModal();
    toast(T('Block kora hoyeche'));
  }

  async function unblockUser(id) {
    const { error } = await sb.from('blocks').delete().eq('blocker', state.me.id).eq('blocked', id);
    if (error) return toast(fail(error).message);
    state.blocked.delete(id);
    openSecurityModal();
    toast(T('Unblock kora hoyeche'));
  }

  /* ----- identity keys (PIN) ----- */
  // Creates the identity key pair, stores the PIN-wrapped private key on the server and keeps the rest on this device.
  async function setupKeys(uid, pin) {
    const id = await EC.createIdentity(pin);
    const { error: kErr } = await sb.from('user_keys').upsert({ user_id: uid, enc_privkey: id.encPrivkey, pin_salt: id.pinSalt });
    if (kErr) throw fail(kErr);
    const { error: pErr } = await sb.from('profiles').update({ pubkey: id.pubkey }).eq('id', uid);
    if (pErr) throw fail(pErr);
    await EC.local.set('identity', uid, id.privateKey);
    return id;
  }

  // Full-page PIN prompt. mode: 'setup' (new PIN) or 'restore' (existing PIN).
  function askPin(mode, error = '') {
    return new Promise((resolve) => {
      const setup = mode === 'setup';
      const input = h('input', { name: 'pin', type: 'password', maxlength: 64, autocomplete: 'off', placeholder: '5+ character', required: true });
      const form = h('form', { class: 'auth-form' },
        h('h2', {}, T(setup ? 'Secret passphrase set koro' : 'Passphrase diye message unlock koro')),
        h('p', { class: 'muted' }, T(setup
          ? 'Ei passphrase diye tomar message encrypted hobe. Bhule gele notun device e purono message kholbe na.'
          : 'Ei device e tomar chat key nai. Account er passphrase din.')),
        labelled(setup ? 'Notun passphrase (5+ character)' : 'Passphrase', input),
        error ? h('div', { class: 'error' }, error) : null,
        h('button', { class: 'btn primary wide', type: 'submit' }, T(setup ? 'Passphrase save koro' : 'Unlock')),
        !setup ? h('button', { class: 'btn ghost wide', type: 'button', onclick: () => resolve(null) }, T('Recovery key diye kholo')) : null,
        h('button', {
          class: 'btn ghost wide', type: 'button',
          onclick: async () => {
            await sb.auth.signOut().catch(() => {});
            await EC.local.clearAll().catch(() => {});
            renderAuth();
          },
        }, 'Logout'));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const pin = input.value;
        if (!PIN_RE.test(pin)) return askPin(mode, PIN_HELP).then(resolve);
        resolve(pin);
      });
      $('#root').replaceChildren(h('div', { class: 'auth-wrap' },
        h('div', { class: 'brand-big' }, logoImg('big'), h('h1', {}, 'ER Moto')),
        form));
      input.focus();
    });
  }

  // Makes sure this device has my private identity key. Restores it with PIN, or sets up keys for old accounts.
  async function ensureIdentity(uid) {
    let id = await EC.local.get('identity', uid).catch(() => null);
    if (!id) {
      const { data: row, error } = await sb.from('user_keys').select('enc_privkey,pin_salt,rec_enc,rec_salt').eq('user_id', uid).maybeSingle();
      if (error) throw fail(error);
      if (row) {
        let pin = await askPin('restore');
        for (;;) {
          if (pin === null) { id = await recoverIdentity(uid, row); break; }
          try {
            id = await EC.restoreIdentity(pin, row.enc_privkey, row.pin_salt);
            break;
          } catch {
            pin = await askPin('restore', T('Passphrase bhul. Abar chesta koro.'));
          }
        }
        await EC.local.set('identity', uid, id);
      } else {
        // account made before E2EE: set a PIN now
        const pin = await askPin('setup');
        const made = await setupKeys(uid, pin);
        id = made.privateKey;
        state.me.pubkey = made.pubkey;
      }
    }
    myPriv = id;
    if (!state.me.pubkey) {
      const { data } = await sb.from('profiles').select('pubkey').eq('id', uid).single();
      state.me.pubkey = (data && data.pubkey) || null;
    }
  }

  function handleSignedOut() {
    if (state.chan) { sb.removeChannel(state.chan); state.chan = null; }
    stopRecording(false);
    if (window.ERCalls) window.ERCalls.stop();
    chatKeys.clear();
    mediaUrls.forEach((u) => URL.revokeObjectURL(u));
    mediaUrls.clear();
    myPriv = null;
    EC.local.clearAll().catch(() => {});
    Object.assign(state, {
      me: null, convos: [], activeId: null, messages: [], hasMore: false, replyTo: null,
      hidden: new Set(), blocked: new Set(), reads: new Map(),
      online: new Set(), typing: new Map(), drafts: {}, userResults: [], search: '',
      notified: new Set(), profiles: new Map(), chanReady: false, wasReady: false,
    });
    localStorage.removeItem('ermoto_active');
    document.body.classList.remove('chat-open');
    $('#conn').classList.add('hidden');
    closeModal();
    renderAuth();
  }

  async function logout() {
    await removeDeviceToken();
    await sb.auth.signOut();
    handleSignedOut();
  }

  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && state.me) handleSignedOut();
  });

  /* ================= shell & sidebar ================= */
  function buildShell() {
    $('#root').replaceChildren(h('div', { class: 'app' },
      h('aside', { id: 'sidebar' },
        h('div', { id: 'side-head' }),
        h('div', { class: 'search-wrap' },
          h('input', { id: 'search', class: 'search', placeholder: T('Search chats'), autocomplete: 'off', oninput: onSearchInput })),
        h('div', { id: 'side-body', class: 'side-body' })),
      h('section', { id: 'chat' })));

    const saved = localStorage.getItem('ermoto_active');
    if (saved && state.convos.some((c) => c.id === saved)) state.activeId = saved;
    refreshSide();
    renderChat();
    if (state.activeId) document.body.classList.add('chat-open');
  }

  function notifSupported() { return 'Notification' in window; }

  // In the APK the browser Notification API does not exist: use the native push state instead.
  function isNativeApp() {
    const Cap = window.Capacitor;
    return !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  }
  function notificationsOn() {
    if (isNativeApp()) return localStorage.getItem('ermoto_push_on') === '1';
    return notifSupported() && Notification.permission === 'granted';
  }
  // Asks for permission and registers for push. Called from the bell button and Settings.
  async function enableNotifications() {
    if (isNativeApp()) {
      if (!window.ER_NATIVE_PUSH) {
        return toast(T('Notification setup is not ready in this app version yet'));
      }
      await initNativePush();
      const on = localStorage.getItem('ermoto_push_on') === '1';
      return toast(on ? T('Notifications are on ✔') : T('Notification allow koro phone Settings theke'));
    }
    if (!notifSupported()) return toast(T('Ei browser e notification support nai'));
    if (Notification.permission === 'default') await Notification.requestPermission();
    toast(Notification.permission === 'granted' ? T('Notifications are on ✔') : T('Browser settings theke notification allow koro'));
  }

  function notifButton() {
    const granted = notificationsOn();
    return h('button', {
      class: 'icon-btn', title: granted ? T('Notification on ache') : T('Notification chalu koro'),
      onclick: async () => {
        await enableNotifications();
        refreshSide();
      },
    }, granted ? '🔔' : '🔕');
  }

  function refreshSide() {
    const head = $('#side-head');
    if (!head || !state.me) return;
    head.replaceChildren(h('div', { class: 'side-top' },
      h('div', { class: 'brand-top' }, h('b', {}, T('Messages'))),
      h('div', { class: 'side-actions' },
        notifButton(),
        h('button', { class: 'icon-btn', title: 'App settings', 'aria-label': 'App settings', onclick: safeRun(openSettingsModal) }, icon('settings', 20)),
        h('button', { class: 'icon-btn', title: T('Group toiri koro'), onclick: openGroupModal }, '＋'),
        h('button', { class: 'me-btn-round', title: T('Amar profile'), onclick: safeRun(openProfileModal) },
          avatarEl({ name: state.me.displayName, avatar: state.me.avatar, seed: state.me.id }, 36)))));
    const side = $('#sidebar');
    if (side && !side.querySelector('.fab-new')) {
      side.append(h('button', { class: 'fab-new', title: T('Notun chat / group'), onclick: openGroupModal }, '✎'));
    }
    if (side && !side.querySelector('.bottom-nav')) {
      side.append(h('nav', { class: 'bottom-nav' },
        h('button', { class: 'nav-item on' }, h('span', { class: 'nav-ic' }, '💬'), h('span', {}, T('Chats'))),
        h('button', { class: 'nav-item', onclick: openGroupModal }, h('span', { class: 'nav-ic' }, '👥'), h('span', {}, T('Groups'))),
        h('button', { class: 'nav-item', onclick: safeRun(openProfileModal) }, h('span', { class: 'nav-ic' }, '👤'), h('span', {}, T('Profile')))));
    }

    const body = $('#side-body');
    if (!body) return;
    const q = state.search.trim().toLowerCase();
    const f = state.filter;
    const filtered = state.convos.filter((c) =>
      !isChatHidden(c) &&
      (f === 'archived' ? isArchived(c) : !isArchived(c)) &&
      (f === 'all' || f === 'archived' || (f === 'unread' && c.unread > 0) || (f === 'groups' && c.type !== 'direct')) &&
      (!q || c.title.toLowerCase().includes(q)));
    const nodes = [];
    if (!q) {
      nodes.push(statusStrip());
      // story strip: recent direct contacts, green ring when online
      const recent = state.convos.filter((c) => c.type === 'direct' && !isChatHidden(c)).slice(0, 8);
      if (recent.length) {
        nodes.push(h('div', { class: 'stories' }, ...recent.map((c) => h('button', {
          class: 'story', onclick: () => openConvo(c.id),
        }, h('span', { class: 'story-ring' + (state.online.has(c.otherUserId) ? ' on' : '') },
          avatarEl({ name: c.title, avatar: c.avatar, seed: c.otherUserId }, 54)),
        h('small', {}, U(c.title))))));
      }
      nodes.push(h('div', { class: 'fchips' },
        ...[['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups'], ['archived', 'Archived']].map(([k, label]) =>
          h('button', { class: 'fchip' + (f === k ? ' on' : ''), onclick: () => { state.filter = k; refreshSide(); } }, T(label)))));
    }
    if (q) {
      nodes.push(h('div', { class: 'section' }, 'Users'));
      if (!state.userResults.length) nodes.push(h('div', { class: 'empty-small' }, 'Kono user paoa jay ni'));
      state.userResults.forEach((u) => nodes.push(userRow(u)));
      nodes.push(h('div', { class: 'section' }, 'Chat'));
    }
    if (!filtered.length) {
      nodes.push(h('div', { class: 'empty-small' }, q
        ? 'Kono chat nai'
        : 'Ekhono kono chat nai. Upore 👥 diye group toiri koro, othoba kauke search kore message pathao.'));
    }
    // pinned chats first (this device), keeping the existing order otherwise
    filtered.sort((a, b) => (state.pinnedChats[b.id] ? 1 : 0) - (state.pinnedChats[a.id] ? 1 : 0));
    filtered.forEach((c) => nodes.push(convoItem(c)));
    body.replaceChildren(...nodes);
  }

  // Returns DOM nodes for the chat list preview. User text is never translated.
  function previewNodes(last, c) {
    if (!last) return [T('Message nai')];
    const mine = last.senderId === state.me.id;
    const who = [];
    if (mine) who.push(T('Tumi: '));
    else if (c.type === 'group') who.push(U(last.senderName + ': '));
    if (last.deleted) return [...who, T('Message delete kora hoyeche')];
    if (last.kind === 'image') return [...who, T('📷 Photo'), last.body ? U(' ' + last.body) : null];
    if (last.kind === 'audio') return [...who, T('🎤 Voice message')];
    if (last.kind === 'video') return [...who, T('🎥 Video'), last.body ? U(' ' + last.body) : null];
    return [...who, U(last.body || '')];
  }

  function convoItem(c) {
    const last = c.lastMessage;
    const isOnline = c.type === 'direct' && state.online.has(c.otherUserId);
    const unread = c.id !== state.activeId ? c.unread : 0;
    // Long press (touch or mouse) opens the chat actions. Works on old WebViews (touch + mouse events).
    let timer = null;
    let fired = false;
    const press = () => { fired = false; clearTimeout(timer); timer = setTimeout(() => { fired = true; openChatActions(c); }, 550); };
    const release = () => clearTimeout(timer);
    return h('button', {
      class: 'convo' + (c.id === state.activeId ? ' active' : ''),
      onclick: (e) => { if (fired) { fired = false; if (e) e.preventDefault(); return; } openConvo(c.id); },
      ontouchstart: press, ontouchend: release, ontouchmove: release, ontouchcancel: release,
      onmousedown: press, onmouseup: release, onmouseleave: release,
      oncontextmenu: (e) => { e.preventDefault(); release(); openChatActions(c); },
    },
      h('div', { class: 'av-wrap' },
        avatarEl({ name: c.title, avatar: c.avatar, seed: c.type === 'direct' ? c.otherUserId : c.id }, 48),
        isOnline ? h('span', { class: 'dot' }) : null),
      h('div', { class: 'convo-text' },
        h('div', { class: 'row' }, h('b', { class: 'name' }, U(c.title)), h('small', { class: 'time' }, last ? fmtShort(last.createdAt) : '')),
        h('div', { class: 'row' }, h('span', { class: 'preview' }, ...previewNodes(last, c)),
          unread ? h('span', { class: 'badge' }, unread > 99 ? '99+' : String(unread)) : null)));
  }

  function userRow(u) {
    return h('button', { class: 'convo', onclick: () => startDirect(u.id) },
      h('div', { class: 'av-wrap' },
        avatarEl({ name: u.displayName, avatar: u.avatar, seed: u.id }, 48),
        state.online.has(u.id) ? h('span', { class: 'dot' }) : null),
      h('div', { class: 'convo-text' },
        h('div', { class: 'row' }, h('b', { class: 'name' }, U(u.displayName))),
        h('div', { class: 'row' }, h('span', { class: 'preview' }, '@' + u.username))));
  }

  // remove characters that have meaning in PostgREST filter syntax
  const cleanQuery = (q) => q.toLowerCase().replace(/[%_,()*\\"']/g, '').slice(0, 50);

  async function searchUsers(query) {
    const q = cleanQuery(query.trim());
    let req = sb.from('profiles').select('id,username,display_name,bio,avatar_url,created_at,pubkey')
      .neq('id', state.me.id).limit(20);
    req = q
      ? req.or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).order('display_name')
      : req.order('created_at', { ascending: false });
    const { data, error } = await req;
    if (error) throw fail(error);
    return (data || []).map(toProfile);
  }

  function onSearchInput(e) {
    state.search = e.target.value;
    clearTimeout(state.searchTimer);
    const q = state.search.trim();
    if (!q) { state.userResults = []; refreshSide(); return; }
    refreshSide();
    state.searchTimer = setTimeout(async () => {
      try {
        const users = await searchUsers(q);
        users.forEach(cacheProfile);
        if (state.search.trim() === q) { state.userResults = users; refreshSide(); }
      } catch (err) { toast(err.message); }
    }, 250);
  }

  async function loadConvos() {
    const { data, error } = await sb.rpc('list_conversations');
    if (error) throw fail(error);
    state.convos = await Promise.all((data || []).map(normConvo));
  }
  async function refreshConvos() {
    try { await loadConvos(); refreshSide(); renderSubtitle(); } catch { /* next event retries */ }
  }

  async function startDirect(userId) {
    if (state.blocked.has(userId)) return toast(T('Ei user ke block kora ache. Unblock korle chat kora jabe.'));
    try {
      const { data: other, error: oErr } = await sb.from('profiles').select('pubkey').eq('id', userId).single();
      if (oErr) throw fail(oErr);
      if (!other || !other.pubkey) throw new Error(T('Oi user ekhono secure hoy nai. Tar login kora dorkar.'));
      if (!state.me.pubkey) throw new Error(T('Tomar secure key nai. Logout kore abar login koro.'));
      const key = await EC.newChatKey();
      const myWrap = await EC.wrapChatKey(key, state.me.pubkey);
      const otherWrap = await EC.wrapChatKey(key, other.pubkey);
      const { data, error } = await sb.rpc('create_direct_conversation', {
        other: userId, my_wrap: myWrap, other_wrap: otherWrap,
      });
      if (error) throw fail(error);
      closeModal();
      await loadConvos();
      openConvo(data);
    } catch (e) { toast(e.message); }
  }

  /* ================= chat ================= */
  function saveDraft() {
    const ta = $('#composer textarea');
    if (ta && state.activeId) state.drafts[state.activeId] = ta.value;
  }

  // Android back button: close the popup first, then the chat; on the list, press again to leave.
  let navModal = false;
  let navChat = false;
  let navIgnore = 0;
  let homeBackAt = 0;
  window.addEventListener('popstate', () => {
    if (navIgnore > 0) { navIgnore--; return; }
    if (navModal) { navModal = false; closeModal(true); return; }
    if (navChat) { navChat = false; closeChat(true); return; }
    const now = Date.now();
    if (now - homeBackAt < 2000) return; // second back: let the phone leave the app
    homeBackAt = now;
    toast(T('Abar back chaple app bondho hobe'));
    history.pushState({ er: 'base' }, '');
  });

  function openConvo(id) {
    if (state.activeId === id) { document.body.classList.add('chat-open'); return; }
    if (state.rec) return toast(T('Voice pathano ba cancel koro age'));
    stopTyping(state.activeId);
    saveDraft();
    state.activeId = id;
    state.replyTo = null;
    state.selectMode = false;
    state.selected = new Set();
    state.reactions = new Map();
    localStorage.setItem('ermoto_active', id);
    state.messages = [];
    state.hasMore = false;
    state.search = '';
    state.userResults = [];
    const s = $('#search'); if (s) s.value = '';
    document.body.classList.add('chat-open');
    if (!navChat) { navChat = true; history.pushState({ er: 'chat' }, ''); }
    refreshSide();
    renderChat();
  }

  function closeChat(fromPop) {
    if (state.rec) return toast(T('Voice pathano ba cancel koro age'));
    if (fromPop !== true && navChat) { navChat = false; navIgnore++; history.back(); }
    stopTyping(state.activeId);
    saveDraft();
    state.activeId = null;
    state.messages = [];
    localStorage.removeItem('ermoto_active');
    document.body.classList.remove('chat-open');
    refreshSide();
    renderChat();
  }

  function renderChat() {
    const box = $('#chat');
    if (!box) return;
    const c = activeConvo();
    if (!c) {
      box.replaceChildren(h('div', { class: 'welcome' },
        logoImg('big'),
        h('h2', {}, T('Welcome, '), U(state.me.displayName), '!'),
        h('p', {}, T('Kono chat select koro, othoba search kore notun bondhu khuje message pathao.')),
        h('button', { class: 'btn primary', onclick: openGroupModal }, T('Group toiri koro'))));
      return;
    }

    const ta = h('textarea', {
      rows: 1, placeholder: T('Message likho...'), maxlength: 4000,
      oninput: (e) => { autoGrow(e.target); typingPing(); },
      onkeydown: onComposerKey,
    });
    ta.value = state.drafts[c.id] || '';

    const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: onImagePicked });
    const videoInput = h('input', { type: 'file', accept: 'video/*', class: 'hidden', onchange: onVideoPicked });
    const audioInput = h('input', { type: 'file', accept: 'audio/*', class: 'hidden', onchange: (e) => onFilePicked(e, 'audio') });
    const docInput = h('input', { type: 'file', class: 'hidden', onchange: (e) => onFilePicked(e, 'file') });
    const emojiPanel = h('div', { class: 'emoji-panel hidden' },
      EMOJIS.map((em) => h('button', { type: 'button', title: em, onclick: () => insertEmoji(em) }, em)));
    const list = h('div', { id: 'messages', class: 'messages' });
    list.addEventListener('scroll', () => { if (list.scrollTop < 80) loadOlder(); });

    const attachItems = [
      { label: T('Photo'), icon: 'image', tone: 'violet', run: () => fileInput.click() },
      { label: T('Video'), icon: 'video', tone: 'pink', run: () => videoInput.click() },
      { label: T('Audio'), icon: 'music', tone: 'sky', run: () => audioInput.click() },
      { label: T('Voice'), icon: 'mic', tone: 'mint', run: () => startRecording(c.id) },
      { label: T('Document'), icon: 'file', tone: 'amber', run: () => docInput.click() },
    ];
    const attachSheet = h('div', { id: 'attach-sheet', class: 'attach-sheet hidden' },
      attachItems.map((it) => h('button', {
        type: 'button', class: 'attach-item',
        onclick: () => { toggleAttach(false); it.run(); },
      }, h('span', { class: 'attach-ic tone-' + it.tone }, icon(it.icon, 24)), h('small', {}, it.label))));

    const form = h('form', {
      id: 'composer', class: 'composer',
      onsubmit: (e) => {
        e.preventDefault();
        if (state.rec) stopRecording(true);
        else sendMessage(c.id);
      },
    },
      attachSheet,
      h('button', { type: 'button', id: 'plus-btn', class: 'plus', title: T('Attach'), 'aria-label': T('Attach'), onclick: (e) => { e.stopPropagation(); toggleAttach(); } }, icon('plus', 24)),
      h('button', { type: 'button', class: 'tool emoji-btn', title: 'Emoji', 'aria-label': 'Emoji', onclick: () => emojiPanel.classList.toggle('hidden') }, icon('smile', 22)),
      ta,
      h('div', { class: 'rec-info' }, h('span', { class: 'rec-dot' }), h('span', { id: 'rec-time' }, '0:00')),
      h('button', { type: 'button', class: 'tool cancel', title: T('Cancel recording'), 'aria-label': 'Cancel', onclick: () => stopRecording(false) }, icon('close', 20)),
      h('button', { class: 'btn primary send', type: 'submit', title: T('Send'), 'aria-label': T('Send') }, icon('send', 21)),
      fileInput,
      videoInput,
      audioInput,
      docInput);

    box.replaceChildren(
      h('header', { id: 'chat-head', class: 'chat-head' }),
      list,
      emojiPanel,
      h('div', { id: 'reply-bar', class: 'reply-bar hidden' }),
      form);
    autoGrow(ta);
    renderHeader();
    renderMessageList();
    renderReplyBar();
    loadReads(c.id);
    loadMessages(c.id, true);
  }

  function renderHeader() {
    const head = $('#chat-head');
    const c = activeConvo();
    if (!head || !c) return;
    const items = [
      h('button', { class: 'back-btn', title: 'Back', 'aria-label': 'Back', onclick: closeChat }, icon('back', 22)),
      h('button', {
        class: 'head-avatar', type: 'button', title: T('Profile dekho'),
        onclick: () => (c.type === 'direct' ? openUserProfile(c.otherUserId) : openGroupInfo(c)),
      }, avatarEl({ name: c.title, avatar: c.avatar, seed: c.type === 'direct' ? c.otherUserId : c.id }, 42)),
      h('div', {
        class: 'chat-title',
        onclick: () => (c.type === 'direct' ? openUserProfile(c.otherUserId) : openGroupInfo(c)),
      }, h('b', {}, U(c.title)), h('small', { id: 'chat-sub' }, subtitleText(c))),
      c.type === 'direct' ? h('button', { class: 'icon-btn head-call', title: 'Audio call', 'aria-label': 'Audio call', onclick: () => window.ERCalls.start(c, false) }, icon('phone', 20)) : null,
      c.type === 'direct' ? h('button', { class: 'icon-btn head-call', title: 'Video call', 'aria-label': 'Video call', onclick: () => window.ERCalls.start(c, true) }, icon('video', 21)) : null,
      c.type === 'group' ? h('button', { class: 'icon-btn', title: T('Delete this group from this device'), 'aria-label': T('Delete group'), onclick: () => deleteChat(c.id) }, icon('trash', 20)) : null,
    ];
    head.replaceChildren(...items.filter(Boolean));
  }

  function subtitleText(c) {
    const t = state.typing.get(c.id);
    if (t && t.size) {
      const names = [...t.values()].map((x) => x.name);
      return names.join(', ') + T(' typing...');
    }
    if (c.type === 'direct') {
      if (state.online.has(c.otherUserId)) return 'Online';
      if (!lastSeenCache.has(c.otherUserId)) loadLastSeen(c.otherUserId);
      return lastSeenText(lastSeenCache.get(c.otherUserId));
    }
    const online = c.members.filter((m) => state.online.has(m.id)).length;
    return T('{n} jon member · {m} jon online', { n: c.members.length, m: online });
  }

  function renderSubtitle() {
    const el = $('#chat-sub');
    const c = activeConvo();
    if (el && c) el.textContent = subtitleText(c);
  }

  function toggleStar(id) {
    if (state.starred[id]) delete state.starred[id]; else state.starred[id] = true;
    localStorage.setItem('ermoto_starred:' + state.me.id, JSON.stringify(state.starred));
    renderMessageList();
  }
  // Starred messages of one chat (this device only).
  function openStarred(c) {
    const list = state.messages
      .filter((m) => m.conversationId === c.id && state.starred[m.id] && !m.deleted)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const body = list.length
      ? list.map((m) => h('div', { class: 'star-item' },
          h('b', {}, U(m.senderId === state.me.id ? (state.me.displayName || 'Me') : (m.senderName || '?'))),
          h('div', { class: 'text' }, U(m.kind === 'text' ? (m.body || '') : '[' + (m.kind || 'media') + ']')),
          h('small', { class: 'muted' }, fmtTime(m.createdAt))))
      : [h('div', { class: 'muted' }, T('Ekhono kono starred message nei'))];
    openModal('Starred messages', body, [h('button', { class: 'btn ghost', onclick: closeModal }, T('Close'))]);
  }

  // Export the messages loaded on this device as a plain text file (media is not included).
  function exportChat(c) {
    const lines = state.messages
      .filter((m) => m.conversationId === c.id)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .map((m) => {
        const who = m.senderId === state.me.id ? (state.me.displayName || 'Me') : (m.senderName || '?');
        const text = m.deleted ? '[deleted]' : m.locked ? '[locked]' : m.kind === 'text' ? (m.body || '') : '[' + (m.kind || 'media') + ']' + (m.body ? ' ' + m.body : '');
        return '[' + new Date(m.createdAt).toLocaleString() + '] ' + who + ': ' + text;
      });
    if (!lines.length) return toast(T('Export korar moto kono message nei'));
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (c.title || 'chat').replace(/[^\w\- ]+/g, '').trim().slice(0, 40) + '.txt';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // Chat wallpapers: soft gradients, chosen per chat and saved on this device.
  const WALLPAPERS = {
    default: { name: 'Default', css: '' },
    mint: { name: 'Mint', css: 'linear-gradient(170deg, #d1fae5, #cffafe)' },
    sky: { name: 'Sky', css: 'linear-gradient(170deg, #dbeafe, #e0e7ff)' },
    peach: { name: 'Peach', css: 'linear-gradient(170deg, #ffedd5, #fce7f3)' },
    lavender: { name: 'Lavender', css: 'linear-gradient(170deg, #ede9fe, #fae8ff)' },
    slate: { name: 'Slate', css: 'linear-gradient(170deg, #e2e8f0, #f1f5f9)' },
  };
  function applyWallpaper(cid) {
    const list = $('#messages');
    if (!list) return;
    const w = WALLPAPERS[state.wallpapers[cid]];
    list.style.background = w && w.css ? w.css : '';
  }
  function openWallpaperPicker(c) {
    const cur = state.wallpapers[c.id] || 'default';
    const choices = Object.keys(WALLPAPERS).map((k) => h('button', {
      class: 'wall-choice' + (cur === k ? ' on' : ''), type: 'button',
      style: 'background:' + (WALLPAPERS[k].css || 'rgba(255,255,255,.7)'),
      title: WALLPAPERS[k].name, 'aria-label': WALLPAPERS[k].name,
      onclick: () => {
        if (k === 'default') delete state.wallpapers[c.id]; else state.wallpapers[c.id] = k;
        localStorage.setItem('ermoto_wall:' + state.me.id, JSON.stringify(state.wallpapers));
        applyWallpaper(c.id);
        closeModal();
        toast(T('Wallpaper set ✔'));
      },
    }, h('span', {}, WALLPAPERS[k].name)));
    openModal('Wallpaper', [h('div', { class: 'wall-grid' }, ...choices)], [
      h('button', { class: 'btn ghost', onclick: closeModal }, T('Cancel')),
    ]);
  }

  function renderMessageList() {
    const list = $('#messages');
    const c = activeConvo();
    if (!list || !c) return;
    applyWallpaper(c.id);
    const isGroup = c.type === 'group';
    const nodes = [];
    if (state.hasMore) nodes.push(h('button', { class: 'load-more', onclick: () => loadOlder() }, T('Aro purono message dekho')));
    let prev = null;
    for (const m of state.messages) {
      if (state.hidden.has(m.id)) continue;
      if (!prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)) {
        nodes.push(h('div', { class: 'day' }, dayLabel(m.createdAt)));
      }
      nodes.push(msgNode(m, prev, isGroup));
      prev = m;
    }
    if (!state.messages.length) nodes.push(h('div', { class: 'empty-small' }, T('Ekhono kono message nai. Hi bolo! 👋')));
    list.replaceChildren(...nodes);
  }

  function contentNode(m) {
    if (m.deleted) return h('div', { class: 'text' }, T('Ei message ta delete kora hoyeche'));
    if (m.kind === 'file') {
      const name = m.fileName || T('File');
      return h('div', { class: 'file-wrap' },
        h('div', { class: 'file-card' },
          h('div', { class: 'file-ic' }, '📄'),
          h('div', { class: 'file-meta' }, h('b', {}, U(name)), h('small', {}, fmtBytes(m.fileSize))),
          m.attachment
            ? h('a', { class: 'file-dl', href: m.attachment, download: name, target: '_blank', rel: 'noopener', title: T('Download') }, '↓')
            : h('span', { class: 'file-dl muted' }, '…')),
        m.body ? h('div', { class: 'text' }, U(m.body)) : null);
    }
    if (m.kind === 'image') {
      // Data saver: photos wait for a tap instead of loading automatically
      if (dataSaverOn() && !state.loadedMedia.has(m.id)) {
        return h('div', { class: 'media' },
          h('button', { class: 'btn ghost data-saver-btn', type: 'button', onclick: () => { state.loadedMedia.add(m.id); renderMessageList(); } },
            '🖼 ' + T('Photo dekho')),
          m.body ? h('div', { class: 'text' }, U(m.body)) : null);
      }
      return h('div', { class: 'media' },
        h('a', { href: m.attachment, target: '_blank', rel: 'noopener' },
          h('img', { src: m.attachment, alt: T('Photo'), loading: 'lazy' })),
        m.body ? h('div', { class: 'text' }, U(m.body)) : null);
    }
    if (m.kind === 'video') {
      if (m.attachment) {
        return h('div', { class: 'media' },
          h('video', { controls: true, playsinline: true, preload: dataSaverOn() ? 'none' : 'metadata', src: m.attachment }),
          m.body ? h('div', { class: 'text' }, U(m.body)) : null);
      }
      if (m.pendingMedia) {
        return h('div', { class: 'media' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => loadVideo(m) },
            T('▶ Video dekho') + (m.duration ? ' (' + fmtDur(m.duration) + ')' : '')),
          m.body ? h('div', { class: 'text' }, U(m.body)) : null);
      }
      return h('div', { class: 'text' }, U(m.body || T('Video load hocche na')));
    }
    if (m.kind === 'audio') {
      // Playback speed button: 1x -> 1.5x -> 2x -> 1x
      const audio = h('audio', { controls: true, preload: dataSaverOn() ? 'none' : 'metadata', src: m.attachment });
      const speeds = [1, 1.5, 2];
      let si = 0;
      const speedBtn = h('button', { class: 'speed-btn', type: 'button', title: T('Playback speed') }, '1x');
      speedBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        si = (si + 1) % speeds.length;
        audio.playbackRate = speeds[si];
        speedBtn.textContent = speeds[si] + 'x';
      });
      return h('div', { class: 'audio' },
        audio,
        speedBtn,
        m.duration ? h('small', { class: 'muted' }, fmtDur(m.duration)) : null);
    }
    return h('div', { class: 'text' }, U(m.body));
  }

  async function loadVideo(m) {
    if (!m.pendingMedia) return;
    try {
      toast(T('Video load hocche...'));
      m.attachment = await mediaUrl(m.pendingMedia.path, m.pendingMedia.p);
      m.pendingMedia = null;
      renderMessageList();
    } catch (e) { toast(e.message || T('Video load hocche na')); }
  }

  function msgNode(m, prev, isGroup) {
    const mine = m.senderId === state.me.id;
    const sameSender = !!prev && prev.senderId === m.senderId && dayKey(prev.createdAt) === dayKey(m.createdAt);
    const showName = isGroup && !mine && !sameSender;
    const row = h('div', { class: 'msg-row ' + (mine ? 'mine' : 'theirs') + (sameSender ? ' grouped' : '') + (state.selectMode && state.selected.has(m.id) ? ' selected' : ''), 'data-id': m.id },
      !mine ? (showName
        ? avatarEl({ name: m.senderName, avatar: m.senderAvatar, seed: m.senderId }, 30)
        : h('div', { class: 'av-spacer' })) : null,
      h('div', { class: 'bubble' + (m.deleted ? ' deleted' : '') },
        showName ? h('div', { class: 'sender' }, U(m.senderName)) : null,
        m.reply && !m.deleted ? h('div', { class: 'quote' }, h('b', {}, U(m.reply.n)), h('span', {}, U(m.reply.t))) : null,
        contentNode(m),
        m.deleted ? null : reactionChips(m),
        h('div', { class: 'meta' },
          m.edited && !m.deleted ? h('span', { class: 'edited-tag' }, T('edited')) : null,
          state.starred[m.id] && !m.deleted ? h('span', { class: 'star-tag', title: T('Starred') }, '★') : null,
          h('span', { class: 'time' }, fmtTime(m.createdAt)),
          mine && !m.deleted ? tickNode(m) : null,
          !m.deleted ? h('button', { class: 'act', title: T('Reply'), 'aria-label': T('Reply'), onclick: () => setReply(m) }, icon('reply', 15)) : null,
          )));
    bindMsgGestures(row.querySelector('.bubble'), m);
    return row;
  }

  /* ===== Message features: reactions, swipe-to-reply, long-press menu, multi-select, forward, download ===== */
  const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

  // Long press = actions menu (or toggle selection in select mode). Swipe right = reply.
  function bindMsgGestures(el, m) {
    if (!el) return;
    let timer = null;
    let fired = false;
    let sx = 0;
    let sy = 0;
    let dx = 0;
    const start = (x, y) => {
      fired = false; sx = x; sy = y; dx = 0;
      clearTimeout(timer);
      timer = setTimeout(() => { fired = true; if (state.selectMode) toggleSelect(m.id); else openMsgActions(m); }, 500);
    };
    const move = (x, y) => {
      dx = x - sx;
      if (Math.abs(x - sx) > 10 || Math.abs(y - sy) > 10) clearTimeout(timer);
    };
    const end = () => {
      clearTimeout(timer);
      if (!fired && dx > 70 && !state.selectMode && !m.deleted) setReply(m);
      dx = 0;
    };
    el.addEventListener('touchstart', (e) => start(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    el.addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', () => { clearTimeout(timer); dx = 0; });
    el.addEventListener('mousedown', (e) => { if (e.button === 0) start(e.clientX, e.clientY); });
    el.addEventListener('mouseup', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => clearTimeout(timer));
    el.addEventListener('click', (e) => {
      if (fired) { fired = false; e.preventDefault(); e.stopPropagation(); return; }
      if (state.selectMode && !m.deleted) { e.preventDefault(); toggleSelect(m.id); }
    });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(timer); if (!state.selectMode) openMsgActions(m); });
  }

  function reactionChips(m) {
    const map = state.reactions.get(m.id);
    if (!map || !map.size) return null;
    const counts = new Map();
    map.forEach((e) => counts.set(e, (counts.get(e) || 0) + 1));
    const mineEmoji = map.get(state.me.id);
    return h('div', { class: 'react-chips' }, ...Array.from(counts).map(([e, n]) =>
      h('span', { class: 'react-chip' + (mineEmoji === e ? ' mine' : '') }, e + (n > 1 ? ' ' + n : ''))));
  }

  async function loadReactions(cid) {
    const ids = state.messages.filter((m) => m.conversationId === cid).map((m) => m.id);
    if (!ids.length) return;
    const { data, error } = await sb.from('message_reactions').select('message_id,user_id,emoji').eq('conversation_id', cid).in('message_id', ids);
    if (error || cid !== state.activeId) return;
    const key = await chatKeyFor(cid);
    const map = new Map();
    for (const r of data || []) {
      let e = '?';
      try { const o = await EC.openJSON(key, r.emoji, cid); e = (o && o.e) || '?'; } catch (x) { /* keep ? */ }
      const mid = Number(r.message_id);
      if (!map.has(mid)) map.set(mid, new Map());
      map.get(mid).set(r.user_id, e);
    }
    state.reactions = map;
    renderMessageList();
  }

  async function toggleReaction(m, emoji) {
    const cid = m.conversationId;
    const key = await chatKeyFor(cid);
    if (!key) return showErr(new Error(LEGACY_CHAT));
    const map = state.reactions.get(m.id);
    const mine = map && map.get(state.me.id);
    let res;
    if (mine === emoji) {
      res = await sb.from('message_reactions').delete().eq('message_id', m.id).eq('user_id', state.me.id);
    } else {
      const sealed = await EC.sealJSON(key, { e: emoji }, cid);
      res = await sb.from('message_reactions').upsert({ message_id: m.id, conversation_id: cid, user_id: state.me.id, emoji: sealed });
    }
    if (res.error) return showErr(fail(res.error));
    await loadReactions(cid);
  }

  function openMsgActions(m) {
    if (m.deleted) return;
    const mine = m.senderId === state.me.id;
    const emojiRow = h('div', { class: 'react-row' }, ...REACTIONS.map((e) =>
      h('button', { class: 'react-btn', onclick: () => { closeModal(); toggleReaction(m, e); } }, e)));
    const foot = [
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); setReply(m); } }, T('Reply')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); openForwardPicker([m]); } }, T('Forward')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); startSelect(m.id); } }, T('Select')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); hideMessage(m.id); } }, T('Hide for me')),
    ];
    if (m.attachment && (m.kind === 'image' || m.kind === 'video' || m.kind === 'file')) {
      foot.push(h('button', { class: 'btn ghost', onclick: () => { closeModal(); downloadMedia(m); } }, T('Download')));
    }
    foot.push(h('button', { class: 'btn ghost', onclick: () => { closeModal(); toggleStar(m.id); } }, T(state.starred[m.id] ? 'Unstar' : 'Star')));
    if (mine && m.kind === 'text') foot.push(h('button', { class: 'btn ghost', onclick: () => { closeModal(); openEditModal(m); } }, T('Edit')));
    if (mine) foot.push(h('button', { class: 'btn danger', onclick: () => { closeModal(); deleteMessage(m.id); } }, T('Delete')));
    openModal('Message', [emojiRow], foot, 'glass');
  }

  // Edit my own text message (kept encrypted; the server only accepts ciphertext via edit_message).
  function openEditModal(m) {
    const box = h('textarea', { rows: 4, maxlength: 2000 });
    box.value = m.body || '';
    const save = async () => {
      const text = box.value.trim();
      if (!text) return toast(T('Message khali rakha jabe na'));
      if (text === (m.body || '')) return closeModal();
      try {
        const key = await chatKeyFor(m.conversationId);
        if (!key) throw new Error(LEGACY_CHAT);
        const sealed = await EC.sealJSON(key, { t: 'text', b: text }, m.conversationId);
        const { error } = await sb.rpc('edit_message', { mid: m.id, new_body: sealed });
        if (error) throw fail(error);
        const i = state.messages.findIndex((x) => x.id === m.id);
        if (i >= 0) state.messages[i] = { ...state.messages[i], body: text, edited: true };
        closeModal();
        renderMessageList();
        toast(T('Message edited ✔'));
      } catch (e) { toast(e.message); }
    };
    openModal('Edit message', [box], [
      h('button', { class: 'btn ghost', onclick: closeModal }, T('Cancel')),
      h('button', { class: 'btn primary', onclick: save }, T('Save')),
    ]);
    setTimeout(() => box.focus(), 50);
  }

  function downloadMedia(m) {
    const a = document.createElement('a');
    a.href = m.attachment;
    a.download = m.fileName || (m.kind + '-' + m.id + (m.kind === 'image' ? '.jpg' : ''));
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function startSelect(id) {
    state.selectMode = true;
    state.selected = new Set([id]);
    renderReplyBar();
    renderMessageList();
  }
  function toggleSelect(id) {
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    renderReplyBar();
    renderMessageList();
  }
  function endSelect() {
    state.selectMode = false;
    state.selected = new Set();
    renderReplyBar();
    renderMessageList();
  }

  async function deleteSelected() {
    const mine = state.messages.filter((m) => state.selected.has(m.id) && m.senderId === state.me.id && !m.deleted);
    if (!mine.length) return toast(T('Shudhu nijer message delete kora jay'));
    if (!confirm(T('{n}ta message delete korbe?', { n: mine.length }))) return;
    for (const m of mine) {
      const { data, error } = await sb.rpc('delete_message', { mid: m.id });
      if (error) { showErr(fail(error)); continue; }
      if (data) await removeObject(data);
      applyDeleted(m.id, state.activeId);
    }
    endSelect();
  }

  function openForwardPicker(msgs) {
    const texts = msgs.filter((m) => !m.deleted && (m.kind === 'text' || (m.attachment && !m.pendingMedia)));
    const skipped = msgs.length - texts.length;
    const rows = state.convos.filter((c) => !isChatHidden(c)).map((c) =>
      h('button', { class: 'convo', onclick: () => forwardTo(c.id, texts) },
        avatarEl({ name: c.title, avatar: c.avatar, seed: c.type === 'direct' ? c.otherUserId : c.id }, 40),
        h('div', { class: 'convo-text' }, h('b', { class: 'name' }, U(c.title)))));
    openModal('Forward to', [
      skipped ? h('p', { class: 'muted' }, T('Ei message forward kora jabe na (video ekhono load hoy ni).')) : null,
      ...rows,
    ], [h('button', { class: 'btn ghost', onclick: closeModal }, T('Cancel'))]);
  }

  async function forwardTo(cid, texts) {
    closeModal();
    if (!texts.length) return toast(T('Forward korar moto text message nei'));
    try {
      for (const m of texts) {
        if (m.kind === 'text') { await sendPayload(cid, { kind: 'text', body: m.body }); continue; }
        // media: read the decrypted bytes shown on screen and send them again as a new encrypted file
        const res = await fetch(m.attachment);
        const blob = await res.blob();
        const bytes = await blob.arrayBuffer();
        await sendPayload(cid, { kind: m.kind, body: m.body || '', media: bytes, mime: blob.type || null, duration: m.duration || null, name: m.fileName || null });
      }
      toast(T('Forward hoyeche'));
      if (cid === state.activeId) await loadMessages(cid, true);
    } catch (e) { showErr(e); }
    if (state.selectMode) endSelect();
  }

  async function fetchMessages(cid, before) {
    let q = sb.from('messages')
      .select('id,conversation_id,sender_id,kind,body,attachment_path,duration,deleted,created_at,edited_at,sender:profiles!sender_id(display_name,avatar_url)')
      .eq('conversation_id', cid)
      .order('id', { ascending: false })
      .limit(41);
    if (before) q = q.lt('id', before);
    const { data, error } = await q;
    if (error) throw fail(error);
    const rows = data || [];
    const hasMore = rows.length > 40;
    const key = await chatKeyFor(cid);
    const messages = await Promise.all(rows.slice(0, 40).reverse().map((r) => decodeMsg(r, r.sender
      ? { displayName: r.sender.display_name, avatar: r.sender.avatar_url }
      : null, key)));
    return { messages, hasMore };
  }

  async function loadMessages(cid, initial) {
    if (!initial) {
      if (state.loadingOlder) return;
      state.loadingOlder = true;
    }
    try {
      const before = initial ? null : state.messages[0] && state.messages[0].id;
      const data = await fetchMessages(cid, before);
      if (cid !== state.activeId) return;
      const list = $('#messages');
      const prevHeight = list ? list.scrollHeight : 0;
      state.messages = mergeMessages(state.messages, data.messages);
      state.hasMore = data.hasMore;
      renderMessageList();
      loadReactions(cid).catch(() => {});
      if (list) list.scrollTop = initial ? list.scrollHeight : list.scrollHeight - prevHeight;
      if (initial) markRead();
    } catch (e) {
      toast(e.message);
    } finally {
      if (!initial) state.loadingOlder = false;
    }
  }

  function loadOlder() {
    if (state.hasMore && !state.loadingOlder && state.activeId) loadMessages(state.activeId, false);
  }

  // Enter inserts a new line (like WhatsApp). Messages are sent with the send button only.
  function onComposerKey() { /* newline is the default */ }

  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
  }

  function insertEmoji(em) {
    const ta = $('#composer textarea');
    if (!ta) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    ta.value = ta.value.slice(0, start) + em + ta.value.slice(end);
    const pos = start + em.length;
    ta.setSelectionRange(pos, pos);
    ta.focus();
    autoGrow(ta);
    typingPing();
  }

  // Uploads encrypted bytes to storage. Returns the storage path.
  async function uploadCipher(bytes) {
    const path = `${state.me.id}/${randomHex(24)}.bin`;
    const { error } = await sb.storage.from(BUCKET).upload(path, new Blob([bytes], { type: 'application/octet-stream' }), {
      contentType: 'application/octet-stream',
      upsert: false,
    });
    if (error) throw fail(error);
    return path;
  }

  // Sends one message. Body and media are encrypted with the chat key; the server only sees ciphertext.
  // media: plain Uint8Array (optional). Returns the normalized message.
  async function sendPayload(cid, { kind = 'text', body = '', media = null, mime = null, duration = null, name = null }) {
    const key = await chatKeyFor(cid);
    if (!key) throw new Error(LEGACY_CHAT);
    const reply = state.replyTo && state.replyTo.conversationId === cid ? state.replyTo.payload : null;
    const payload = { t: kind, b: body, ...(reply ? { r: reply } : {}) };
    let path = null;
    let localUrl = null;
    if (media) {
      const f = await EC.sealFile(media);
      path = await uploadCipher(f.data);
      payload.k = f.key;
      payload.iv = f.iv;
      payload.m = mime;
      payload.s = media.byteLength;
      if (name) payload.n = String(name).slice(0, 180);
      if (duration) payload.d = duration;
      localUrl = URL.createObjectURL(new Blob([media], { type: mime || 'application/octet-stream' }));
      mediaUrls.set(path, localUrl);
    }
    const sealed = await EC.sealJSON(key, payload, cid);
    const { data, error } = await sb.from('messages')
      .insert({
        conversation_id: cid,
        sender_id: state.me.id,
        kind,
        body: sealed,
        attachment_path: path,
        duration: null,
      })
      .select('id,conversation_id,sender_id,kind,body,attachment_path,duration,deleted,created_at')
      .single();
    if (error) {
      if (path) sb.storage.from(BUCKET).remove([path]).catch(() => {});
      throw /row-level/i.test(error.message || '') ? new Error(T('Ei chat e message pathano jacche na')) : fail(error);
    }
    if (reply) { state.replyTo = null; renderReplyBar(); }
    if (kind !== 'call') pushNotify(cid, 'message');
    return decodeMsg(data, { displayName: state.me.displayName, avatar: state.me.avatar }, key);
  }

  function openChatActions(c) {
    const isGroup = c.type !== 'direct';
    const body = [
      h('p', { class: 'muted' }, U(c.title)),
      h('p', { class: 'muted' }, isGroup
        ? T('Group theke bairo hoye jabe. Ei device er chat data o mucha hobe.')
        : T('Ei chat ei device theke mucha hobe. Notun message ashle abar dekhabe.')),
    ];
    const foot = [
      h('button', { class: 'btn ghost', onclick: closeModal }, T('Cancel')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); openWallpaperPicker(c); } }, T('Wallpaper')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); openStarred(c); } }, T('Starred')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); exportChat(c); } }, T('Export chat')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); togglePin(c.id); } }, T(state.pinnedChats[c.id] ? 'Unpin' : 'Pin')),
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); toggleArchive(c.id); } }, T(isArchived(c) ? 'Unarchive' : 'Archive')),
      isGroup
        ? h('button', { class: 'btn danger', onclick: () => { closeModal(); deleteChat(c.id); } }, T('Group delete'))
        : h('button', { class: 'btn danger', onclick: () => { closeModal(); hideChat(c.id); } }, T('Chat delete')),
    ];
    openModal(isGroup ? 'Group options' : 'Chat options', body, foot);
  }

  // Direct chats: hide from this device until a newer message arrives.
  function hideChat(cid) {
    state.hiddenChats[cid] = Date.now();
    localStorage.setItem('ermoto_hidden_chats:' + state.me.id, JSON.stringify(state.hiddenChats));
    if (state.activeId === cid) closeChat();
    refreshSide();
    toast(T('Chat mucha hoyeche'));
  }
  function isArchived(c) { return !!state.archived[c.id]; }
  function togglePin(cid) {
    if (state.pinnedChats[cid]) delete state.pinnedChats[cid]; else state.pinnedChats[cid] = true;
    localStorage.setItem('ermoto_pinned_chats:' + state.me.id, JSON.stringify(state.pinnedChats));
    refreshSide();
  }
  function toggleArchive(cid) {
    if (state.archived[cid]) delete state.archived[cid]; else state.archived[cid] = true;
    localStorage.setItem('ermoto_archived:' + state.me.id, JSON.stringify(state.archived));
    refreshSide();
  }

  function isChatHidden(c) {
    const ts = state.hiddenChats[c.id];
    if (!ts) return false;
    const last = c.lastMessage && Date.parse(c.lastMessage.createdAt);
    return !(last && last > ts);
  }

  function deleteChat(cid) {
    const c = state.convos.find((x) => x.id === cid);
    if (!c) return;
    if (!confirm(T('"{c}" group theke tumi bairo hoye jabe. Ei device er chat data o mucha hobe. Continue?', { c: c.title }))) return;
    sb.rpc('leave_conversation', { cid }).then(({ error }) => {
      if (error) return toast(fail(error).message);
      chatKeys.delete(cid);
      state.convos = state.convos.filter((x) => x.id !== cid);
      closeChat();
      toast(T('Group delete hoyeche'));
    }, (e) => toast(e.message));
  }

  async function uploadBlob(blob, ext) {
    const path = `${state.me.id}/${randomHex(24)}.${ext}`;
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
      contentType: (blob.type || 'application/octet-stream').split(';')[0],
      upsert: false,
    });
    if (error) throw fail(error);
    return path;
  }

  async function sendMessage(cid) {
    const ta = $('#composer textarea');
    if (!ta) return;
    const body = ta.value.trim();
    if (!body) return;
    ta.value = '';
    autoGrow(ta);
    state.drafts[cid] = '';
    stopTyping(cid);
    try {
      const m = await sendPayload(cid, { kind: 'text', body });
      onNewMessage(m);
    } catch (e) {
      const again = $('#composer textarea');
      if (again && state.activeId === cid && !again.value) { again.value = body; autoGrow(again); }
      toast(e.message);
    }
  }

  async function onImagePicked(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) return toast(T('Shudhu image pathano jay'));
    const cid = state.activeId;
    const ta = $('#composer textarea');
    const caption = (ta && ta.value.trim()) || '';
    try {
      toast(T('Photo pathano hocche...'));
      const blob = await compressImage(f, 1600);
      if (blob.size > IMAGE_MAX_BYTES) throw new Error(T('Image khub boro'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const m = await sendPayload(cid, { kind: 'image', body: caption, media: bytes, mime: 'image/jpeg' });
      if (ta && state.activeId === cid && caption) { ta.value = ''; autoGrow(ta); state.drafts[cid] = ''; }
      onNewMessage(m);
    } catch (err) { toast(err.message); }
  }

  // Video: encrypted as one file. Max 25 MB (no in-browser re-encoding yet).
  function videoDuration(file) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(file);
      v.preload = 'metadata';
      v.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Math.round(v.duration) || null); };
      v.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      v.src = url;
    });
  }

  // Attach sheet (the + button). Closes on outside click.
  function toggleAttach(force) {
    const sheet = $('#attach-sheet');
    const plus = $('#plus-btn');
    if (!sheet) return;
    const open = force === undefined ? sheet.classList.contains('hidden') : !!force;
    sheet.classList.toggle('hidden', !open);
    if (plus) plus.classList.toggle('open', open);
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('#attach-sheet, #plus-btn')) toggleAttach(false);
  });

  function fmtBytes(b) {
    if (!b) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let n = b; let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
  }

  // Documents (kind 'file') and audio files: encrypted like photos. Max 25 MB.
  async function onFilePicked(e, kind) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const max = kind === 'audio' ? AUDIO_MAX_BYTES : VIDEO_MAX_BYTES;
    if (f.size > max) return toast(kind === 'audio' ? T('Audio 10MB er beshi hole na') : T('File 25MB er beshi hole na'));
    if (kind === 'audio' && !f.type.startsWith('audio/')) return toast(T('Shudhu audio file pathano jay'));
    const cid = state.activeId;
    const ta = $('#composer textarea');
    const caption = (ta && ta.value.trim()) || '';
    try {
      toast(T('Encrypt kore pathano hocche...'));
      const bytes = new Uint8Array(await f.arrayBuffer());
      const m = await sendPayload(cid, {
        kind, body: caption, media: bytes, mime: f.type || 'application/octet-stream', name: f.name,
      });
      if (ta && state.activeId === cid && caption) { ta.value = ''; autoGrow(ta); state.drafts[cid] = ''; }
      onNewMessage(m);
    } catch (err) { toast(err.message); }
  }

  async function onVideoPicked(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('video/')) return toast(T('Shudhu video pathano jay'));
    if (f.size > VIDEO_MAX_BYTES) return toast(T('Video 25MB er beshi hole na. Chhoto video pathao.'));
    const cid = state.activeId;
    const ta = $('#composer textarea');
    const caption = (ta && ta.value.trim()) || '';
    try {
      toast(T('Video encrypt kore pathano hocche...'));
      const duration = await videoDuration(f);
      const bytes = new Uint8Array(await f.arrayBuffer());
      const m = await sendPayload(cid, { kind: 'video', body: caption, media: bytes, mime: f.type || 'video/mp4', duration });
      if (ta && state.activeId === cid && caption) { ta.value = ''; autoGrow(ta); state.drafts[cid] = ''; }
      onNewMessage(m);
    } catch (err) { toast(err.message); }
  }

  /* ----- voice recording ----- */
  function setRecording(on) {
    if (on) toggleAttach(false);
    const form = $('#composer');
    if (form) form.classList.toggle('recording', on);
    if (!on) { const t = $('#rec-time'); if (t) t.textContent = '0:00'; }
  }

  async function startRecording(cid) {
    if (state.rec) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast(T('Ei browser e voice record support nai'));
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return toast(T('Microphone permission din'));
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
      .find((t) => MediaRecorder.isTypeSupported(t));
    const rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    const chunks = [];
    const r = { rec, stream, chunks, cid, start: Date.now(), send: false, timer: null };

    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      r.stream.getTracks().forEach((t) => t.stop());
      clearInterval(r.timer);
      state.rec = null;
      setRecording(false);
      if (!r.send) return;
      const dur = Math.max(1, Math.round((Date.now() - r.start) / 1000));
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      if (blob.size > AUDIO_MAX_BYTES) return toast(T('Voice 10MB er beshi hobe na'));
      try {
        toast(T('Voice pathano hocche...'));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const m = await sendPayload(r.cid, { kind: 'audio', media: bytes, mime: blob.type || 'audio/webm', duration: dur });
        onNewMessage(m);
      } catch (e) { toast(e.message); }
    };

    rec.start(250);
    state.rec = r;
    r.timer = setInterval(() => {
      const el = $('#rec-time');
      if (el) el.textContent = fmtDur((Date.now() - r.start) / 1000);
    }, 500);
    setRecording(true);
  }

  // send=true -> upload & send; send=false -> discard
  function stopRecording(send) {
    const r = state.rec;
    if (!r) return;
    r.send = send;
    if (r.rec.state !== 'inactive') r.rec.stop();
    else { r.stream.getTracks().forEach((t) => t.stop()); state.rec = null; setRecording(false); }
  }

  function markRead() {
    const c = activeConvo();
    if (!c || !state.messages.length || document.visibilityState !== 'visible') return;
    sb.from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', c.id)
      .eq('user_id', state.me.id)
      .then(() => refreshConvos(), () => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') markRead();
  });

  function notify(m) {
    if (!notifSupported() || Notification.permission !== 'granted') return;
    if (!state.me || m.senderId === state.me.id) return;
    if (document.visibilityState === 'visible' && m.conversationId === state.activeId) return;
    if (state.notified.has(m.id)) return;
    state.notified.add(m.id);
    const c = state.convos.find((x) => x.id === m.conversationId);
    const title = c ? c.title : m.senderName;
    let body;
    if (m.kind === 'image') body = '📷 Photo';
    else if (m.kind === 'audio') body = '🎤 Voice message';
    else if (m.kind === 'video') body = '🎥 Video';
    else if (m.kind === 'file') body = '📎 ' + (m.fileName || T('File'));
    else body = (c && c.type === 'group' ? m.senderName + ': ' : '') + (m.body || '');
    try {
      const n = new Notification(title, { body, icon: '/logo.svg', tag: 'ermoto-' + m.conversationId });
      n.onclick = () => { window.focus(); openConvo(m.conversationId); n.close(); };
    } catch { /* ignore */ }
  }

  // Adds one new message to the end of the list without re-rendering the whole chat (smoother, keeps scroll).
  function appendMessage(m) {
    const list = $('#messages');
    const c = activeConvo();
    if (!list || !c) return renderMessageList();
    const prev = state.messages[state.messages.length - 2] || null;
    list.querySelector('.empty-small')?.remove();
    if (!prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)) {
      list.append(h('div', { class: 'day' }, dayLabel(m.createdAt)));
    }
    const node = msgNode(m, prev, c.type === 'group');
    node.classList.add('enter');
    list.append(node);
  }

  function onNewMessage(m) {
    if (m.conversationId === state.activeId && !state.messages.some((x) => x.id === m.id)) {
      const list = $('#messages');
      const nearBottom = list ? list.scrollHeight - list.scrollTop - list.clientHeight < 160 : true;
      state.messages.push(m);
      appendMessage(m);
      if (list && (nearBottom || m.senderId === state.me.id)) list.scrollTop = list.scrollHeight;
      if (m.senderId !== state.me.id) markRead();
    }
    notify(m);
    refreshConvos();
  }

  async function deleteMessage(id) {
    if (!confirm(T('Ei message ta delete korbe?'))) return;
    const { data, error } = await sb.rpc('delete_message', { mid: id });
    if (error) return toast(fail(error).message);
    if (data) await removeObject(data);
    applyDeleted(id, state.activeId);
  }

  // Removes a storage object. Retries 3 times, because a silent failure would leave ciphertext behind.
  async function removeObject(path) {
    for (let i = 0; i < 3; i++) {
      const { error } = await sb.storage.from(BUCKET).remove([path]);
      if (!error) return true;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
    toast(T('File server theke mucha jay ni. Abar chesta koro.'));
    return false;
  }

  // Someone (me on another device, or the sender) edited a message: fetch and decrypt it again.
  async function reloadEdited(id, cid) {
    try {
      const key = await chatKeyFor(cid);
      const { data, error } = await sb.from('messages')
        .select('id,conversation_id,sender_id,kind,body,attachment_path,duration,deleted,created_at,edited_at')
        .eq('id', id).single();
      if (error || !data || !key) return;
      const fresh = await decodeMsg(data, null, key);
      const i = state.messages.findIndex((x) => x.id === id);
      if (i >= 0) state.messages[i] = { ...state.messages[i], body: fresh.body, edited: true };
      if (cid === state.activeId) renderMessageList();
      refreshConvos();
    } catch (e) { /* keep the old text if the reload fails */ }
  }

  function applyDeleted(id, cid) {
    const m = state.messages.find((x) => x.id === id);
    if (m && m.attachmentPath && mediaUrls.has(m.attachmentPath)) {
      URL.revokeObjectURL(mediaUrls.get(m.attachmentPath));
      mediaUrls.delete(m.attachmentPath);
    }
    if (m) { m.deleted = true; m.body = null; m.attachment = null; m.attachmentPath = null; }
    if (cid === state.activeId) renderMessageList();
    refreshConvos();
  }

  /* ================= typing ================= */
  let typingTimer = null;
  let typingOn = false;

  function sendTyping(cid, isTyping) {
    if (!state.chan || !state.chanReady || state.chan.state !== 'joined') return;
    // typing is best effort: never surface a send error (it appeared as a red "Promise error" box)
    try {
      Promise.resolve(state.chan.send({
        type: 'broadcast',
        event: 'typing',
        payload: { conversationId: cid, userId: state.me.id, displayName: state.me.displayName, isTyping },
      })).catch(() => {});
    } catch (e) { /* ignore */ }
  }

  function typingPing() {
    const cid = state.activeId;
    if (!cid || !state.chanReady) return;
    if (!typingOn) { typingOn = true; sendTyping(cid, true); }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => stopTyping(cid), 2000);
  }

  function stopTyping(cid) {
    clearTimeout(typingTimer);
    if (typingOn && cid) sendTyping(cid, false);
    typingOn = false;
  }

  function onTyping({ conversationId, userId, displayName, isTyping }) {
    if (!state.me || userId === state.me.id) return;
    const m = state.typing.get(conversationId) || new Map();
    const prev = m.get(userId);
    if (prev) clearTimeout(prev.timer);
    if (isTyping) {
      m.set(userId, {
        name: displayName,
        timer: setTimeout(() => onTyping({ conversationId, userId, displayName, isTyping: false }), 4000),
      });
    } else {
      m.delete(userId);
    }
    state.typing.set(conversationId, m);
    if (conversationId === state.activeId) renderSubtitle();
  }

  /* ================= realtime ================= */
  async function onRealtimeInsert(r) {
    const id = Number(r.id);
    if (r.conversation_id === state.activeId && state.messages.some((x) => x.id === id)) return;
    await ensureProfiles([r.sender_id]);
    const key = await chatKeyFor(r.conversation_id);
    onNewMessage(await decodeMsg(r, null, key));
  }

  async function onProfileChanged(r) {
    if (state.me && r.id === state.me.id) {
      state.me = toProfile({ ...r, id: r.id, username: state.me.username });
      cacheProfile(state.me);
      refreshSide();
    } else {
      state.profiles.set(r.id, { displayName: r.display_name, avatar: r.avatar_url });
    }
    refreshConvos().then(() => renderHeader());
  }

  function connectRealtime() {
    if (state.chan) sb.removeChannel(state.chan);
    const conn = $('#conn');
    const ch = sb.channel('ermoto-main', {
      config: { presence: { key: state.me.id }, broadcast: { self: false } },
    });
    state.chan = ch;

    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' },
        ({ new: r }) => onRealtimeInsert(r))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' },
        ({ new: r }) => { if (r.deleted) applyDeleted(Number(r.id), r.conversation_id); else if (r.edited_at) reloadEdited(Number(r.id), r.conversation_id); })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversation_members' },
        () => refreshConvos())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members' },
        ({ new: r }) => { if (r.conversation_id === state.activeId) loadReads(r.conversation_id); })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' },
        ({ new: r }) => onProfileChanged(r))
      .on('broadcast', { event: 'typing' }, ({ payload }) => onTyping(payload))
      .on('presence', { event: 'sync' }, () => {
        state.online = new Set(Object.keys(ch.presenceState()));
        refreshSide();
        renderSubtitle();
        refreshActiveLastSeen();
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          state.chanReady = true;
          conn.classList.add('hidden');
          await ch.track({ online_at: new Date().toISOString() });
          if (state.wasReady) resync();
          state.wasReady = true;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          state.chanReady = false;
          conn.classList.remove('hidden');
        }
      });
  }

  async function resync() {
    await refreshConvos();
    const c = activeConvo();
    if (c) loadMessages(c.id, true);
  }

  /* ================= modal ================= */
  function openModal(title, bodyNodes, footNodes, variant) {
    if (!navModal) { navModal = true; history.pushState({ er: 'modal' }, ''); }
    const glass = variant === 'glass';
    $('#modal-root').replaceChildren(h('div', {
      class: 'modal-bg' + (glass ? ' glass-bg' : ''),
      onclick: (e) => { if (e.target === e.currentTarget) closeModal(); },
    }, h('div', { class: 'modal' + (glass ? ' glass' : ''), role: 'dialog' },
      h('div', { class: 'modal-head' }, h('b', {}, T(title)), h('button', { class: 'icon-btn', onclick: closeModal, title: T('Close') }, '✕')),
      h('div', { class: 'modal-body' }, bodyNodes),
      footNodes ? h('div', { class: 'modal-foot' }, footNodes) : null)));
  }
  function closeModal(fromPop) {
    const root = $('#modal-root');
    if (root) root.replaceChildren();
    if (fromPop === true) return;
    if (navModal) { navModal = false; navIgnore++; history.back(); }
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // Image helpers: return a Blob (JPEG)
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error(T('Shudhu image file select koro')));
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(T('Ei image ta pora jacche na'))); };
      img.src = url;
    });
  }
  function canvasBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(T('Image process kora jacche na')))), 'image/jpeg', 0.85);
    });
  }
  // shrink a phone photo so its longest side is <= maxSide
  async function compressImage(file, maxSide = 1600) {
    const img = await loadImage(file);
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return canvasBlob(c);
  }
  // square center crop for profile photos
  async function squareAvatar(file) {
    const img = await loadImage(file);
    const S = 256;
    const side = Math.min(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
    return canvasBlob(c);
  }

  function openProfileModal() {
    const me = state.me;
    let avatarBlob; // undefined = unchanged, null = remove, Blob = new photo

    const nameInput = h('input', { value: me.displayName, maxlength: 40, required: true, placeholder: T('e.g. Rahim Ahmed') });
    const bioInput = h('textarea', { rows: 3, maxlength: 160, placeholder: T('Nijer somporke kichu likho...') });
    bioInput.value = me.bio || '';
    const preview = h('div', { class: 'pf-avatar' });
    const drawPreview = () => {
      let src = avatarBlob === undefined ? me.avatar : (avatarBlob ? URL.createObjectURL(avatarBlob) : null);
      preview.replaceChildren(avatarEl({ name: nameInput.value || me.displayName, avatar: src, seed: me.id }, 104));
    };
    const fileInput = h('input', {
      type: 'file', accept: 'image/*', class: 'hidden',
      onchange: async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        try { avatarBlob = await squareAvatar(f); drawPreview(); } catch (err) { toast(err.message); }
      },
    });
    nameInput.addEventListener('input', drawPreview);

    const save = async () => {
      const displayName = nameInput.value.trim();
      if (!displayName || displayName.length > 40) return toast(T('Display name must be 1-40 characters'));
      const payload = { display_name: displayName, bio: bioInput.value.trim() };
      try {
        if (avatarBlob !== undefined) {
          payload.avatar_url = avatarBlob ? attachUrl(await uploadBlob(avatarBlob, 'jpg')) : null;
        }
        const { data, error } = await sb.from('profiles').update(payload).eq('id', me.id).select().single();
        if (error) throw fail(error);
        state.me = toProfile(data);
        cacheProfile(state.me);
        closeModal();
        refreshSide();
        await refreshConvos();
        renderHeader();
        toast(T('Profile updated ✔'));
      } catch (e) { toast(e.message); }
    };

    // My current statuses (last 24 h) shown right on my profile.
    const myStatuses = (state.statuses || []).filter((x) => x.mine);
    const statusCard = h('div', { class: 'set-card pad pf-status' },
      myStatuses.length
        ? myStatuses.map((x) => h('div', { class: 'pf-status-item' },
            h('div', { class: 'status-text' }, U(x.text)),
            h('small', { class: 'muted' }, fmtTime(x.createdAt))))
        : h('small', { class: 'muted' }, T('Ekhon kono status nai')),
      h('button', { type: 'button', class: 'pill', style: 'margin-top:10px', onclick: () => { closeModal(); (myStatuses.length ? openStatusViewer(me.id) : openStatusComposer()); } },
        T(myStatuses.length ? 'View / manage status' : 'New status')));

    openModal('My profile', [
      h('div', { class: 'pf-hero' },
        preview,
        h('div', { class: 'pf-hero-actions' },
          h('button', { type: 'button', class: 'pill', onclick: () => fileInput.click() }, icon('camera', 16), h('span', {}, T('Change photo'))),
          h('button', { type: 'button', class: 'pill ghost', onclick: () => { avatarBlob = null; drawPreview(); } }, icon('trash', 16), h('span', {}, T('Remove photo'))),
          fileInput),
        h('div', { class: 'pf-name' }, h('b', {}, U(me.displayName)), h('small', {}, '@' + me.username))),
      h('div', { class: 'set-title' }, T('My status (24 h)')),
      statusCard,
      h('div', { class: 'set-title' }, T('Profile')),
      h('div', { class: 'set-card pad' },
        labelled('Display name', nameInput),
        labelled('Bio', bioInput),
        h('small', { class: 'muted set-hint' }, icon('lock', 13), h('span', {}, '@' + me.username + ' · ' + T('Username cannot be changed')))),
      h('div', { class: 'set-title' }, T('Account')),
      h('div', { class: 'set-card' },
        settingRow('shield', 'Security', 'Passphrase, recovery key, blocked users', () => openSecurityModal()),
        settingRow('settings', 'App settings', 'Notifications, language, ER Lock', () => openSettingsModal()),
        settingRow('trash', 'Delete my account', '', () => deleteOwnAccount(), 'danger')),
    ], [
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); logout(); } }, icon('logout', 16), h('span', {}, T('Logout'))),
      h('button', { class: 'btn primary', onclick: save }, T('Save')),
    ]);
    drawPreview();
  }

  // One tappable row inside a settings card.
  function settingRow(ic, label, sub, onclick, cls = '') {
    return h('button', { type: 'button', class: 'set-row' + (cls ? ' ' + cls : ''), onclick },
      h('span', { class: 'set-ic' }, icon(ic, 18)),
      h('span', { class: 'set-txt' }, h('b', {}, T(label)), sub ? h('small', {}, T(sub)) : null),
      h('span', { class: 'set-chev' }, icon('chevron', 18)));
  }

  // Read-only or toggle-like row (value shown on the right).
  function infoRow(ic, label, value) {
    return h('div', { class: 'set-row static' },
      h('span', { class: 'set-ic' }, icon(ic, 18)),
      h('span', { class: 'set-txt' }, h('b', {}, T(label))),
      h('span', { class: 'set-val' }, value));
  }

  /* ===== Status (24h). Text is sealed with a random key; that key is wrapped per viewer. ===== */
  async function loadStatuses() {
    if (!state.me || !myPriv) return;
    const { data, error } = await sb.from('statuses').select('id,user_id,body,created_at')
      .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(200);
    if (error || !data) return;
    const ids = data.map((r) => r.id);
    let grants = [];
    if (ids.length) {
      const g = await sb.from('status_grants').select('status_id,wrap').eq('viewer_id', state.me.id).in('status_id', ids);
      grants = g.data || [];
    }
    const wrapOf = new Map(grants.map((g) => [g.status_id, g.wrap]));
    const uids = Array.from(new Set(data.map((r) => r.user_id)));
    let profs = [];
    if (uids.length) profs = (await sb.from('profiles').select('id,display_name,avatar_url').in('id', uids)).data || [];
    const pmap = new Map(profs.map((p) => [p.id, p]));
    const out = [];
    for (const r of data) {
      const wrap = wrapOf.get(r.id);
      if (!wrap) continue;
      let text = '';
      try {
        const k = await EC.unwrapChatKey(wrap, myPriv);
        const o = await EC.openJSON(k, r.body, 'status');
        text = (o && o.t) || '';
      } catch (e) { continue; }
      const p = pmap.get(r.user_id) || {};
      out.push({ id: r.id, userId: r.user_id, name: p.display_name || '?', avatar: p.avatar_url || null, text, createdAt: r.created_at, mine: r.user_id === state.me.id });
    }
    state.statuses = out;
    refreshSide();
  }

  function statusStrip() {
    const mine = state.statuses.filter((x) => x.mine);
    const byUser = new Map();
    state.statuses.filter((x) => !x.mine).forEach((x) => { if (!byUser.has(x.userId)) byUser.set(x.userId, x); });
    return h('div', { class: 'status-strip' },
      h('button', { class: 'status-item', type: 'button', onclick: () => (mine.length ? openStatusViewer(state.me.id) : openStatusComposer()) },
        h('span', { class: 'status-ring add' }, avatarEl({ name: state.me.displayName, avatar: state.me.avatar, seed: state.me.id }, 54),
          h('span', { class: 'status-plus' }, '+')),
        h('small', {}, T('My status'))),
      ...Array.from(byUser.values()).map((x) => h('button', { class: 'status-item', type: 'button', onclick: () => openStatusViewer(x.userId) },
        h('span', { class: 'status-ring' }, avatarEl({ name: x.name, avatar: x.avatar, seed: x.userId }, 54)),
        h('small', {}, U(x.name)))));
  }

  function openStatusViewer(userId) {
    const list = state.statuses.filter((x) => x.userId === userId);
    if (!list.length) return openStatusComposer();
    const mine = userId === state.me.id;
    const cards = list.map((x) => h('div', { class: 'status-card' },
      h('div', { class: 'status-text' }, U(x.text)),
      h('div', { class: 'status-meta' }, h('small', {}, fmtTime(x.createdAt)),
        mine ? h('button', { class: 'btn danger', type: 'button', onclick: () => deleteStatus(x.id) }, T('Delete')) : null)));
    openModal(mine ? 'My status' : list[0].name, cards,
      mine ? [h('button', { class: 'btn primary', type: 'button', onclick: () => { closeModal(); openStatusComposer(); } }, T('New status'))] : null);
  }

  function openStatusComposer() {
    const ta = h('textarea', { rows: 4, maxlength: 500, placeholder: T('Ki bhabchho? (24 ghonta thakbe)') });
    const boxes = state.convos.filter((c) => c.type === 'direct' && !isChatHidden(c)).map((c) => {
      const cb = h('input', { type: 'checkbox', checked: true, 'data-uid': c.otherUserId });
      return h('label', { class: 'aud-row' }, cb, h('span', {}, U(c.title)));
    });
    openModal('New status', [
      ta,
      h('p', { class: 'muted' }, T('Ke dekhte parbe (untick korle oi jon dekhte parbe na):')),
      ...(boxes.length ? boxes : [h('p', { class: 'muted' }, T('Ekhono kono contact nei. Shudhu tumi dekhte parbe.'))]),
    ], [
      h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, T('Cancel')),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const text = ta.value.trim();
        if (!text) return toast(T('Kichu likho'));
        const aud = boxes.length ? Array.from(document.querySelectorAll('input[data-uid]')).filter((x) => x.checked).map((x) => x.getAttribute('data-uid')) : [];
        closeModal();
        try { await postStatus(text, aud); toast(T('Status upload hoyeche')); } catch (e) { showErr(e); }
      } }, T('Post')),
    ]);
  }

  async function postStatus(text, audienceIds) {
    const statusKey = await EC.newChatKey();
    const body = await EC.sealJSON(statusKey, { t: text }, 'status');
    const { data, error } = await sb.from('statuses').insert({ user_id: state.me.id, body }).select('id').single();
    if (error) throw fail(error);
    const ids = Array.from(new Set([state.me.id].concat(audienceIds)));
    const { data: profs } = await sb.from('profiles').select('id,pubkey').in('id', ids);
    const rows = [];
    for (const p of profs || []) {
      if (!p.pubkey) continue;
      rows.push({ status_id: data.id, viewer_id: p.id, wrap: await EC.wrapChatKey(statusKey, p.pubkey) });
    }
    const { error: gErr } = await sb.from('status_grants').insert(rows);
    if (gErr) { await sb.from('statuses').delete().eq('id', data.id); throw fail(gErr); }
    await loadStatuses();
  }

  async function deleteStatus(id) {
    if (!confirm(T('Ei status delete korbe?'))) return;
    const { error } = await sb.from('statuses').delete().eq('id', id);
    if (error) return showErr(fail(error));
    closeModal();
    await loadStatuses();
  }

  /* ===== Themes ===== */
  const THEMES = [
    { id: 'default', label: 'ER Purple' },
    { id: 'love', label: 'Sweet Love' },
    { id: 'sunset', label: 'Sunset' },
    { id: 'mint', label: 'Mint Fresh' },
    { id: 'ocean', label: 'Ocean' },
    { id: 'night', label: 'Midnight' },
  ];
  function currentTheme() {
    const t = localStorage.getItem('ermoto_theme');
    return THEMES.find((x) => x.id === t) ? THEMES.find((x) => x.id === t) : THEMES[0];
  }
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', currentTheme().id);
    document.documentElement.classList.toggle('light-ui', currentTheme().id === 'default');
  }
  function openThemePicker() {
    const cur = currentTheme().id;
    const cards = THEMES.map((t) => h('button', {
      class: 'theme-card t-' + t.id + (cur === t.id ? ' on' : ''),
      onclick: () => { localStorage.setItem('ermoto_theme', t.id); applyTheme(); closeModal(); openSettingsModal(); },
    }, h('span', { class: 'theme-swatch' }), h('b', {}, T(t.label))));
    openModal('Theme', [h('p', { class: 'muted' }, T('Ekta theme bachai koro. Ei device-e save hobe.')), h('div', { class: 'theme-grid' }, ...cards)],
      [h('button', { class: 'btn ghost', onclick: () => { closeModal(); openSettingsModal(); } }, T('Back'))]);
  }

  // Data saver (this device): photos wait for a tap, video/voice do not preload.
  function dataSaverOn() { return localStorage.getItem('ermoto_data_saver') === '1'; }
  function toggleDataSaver() {
    localStorage.setItem('ermoto_data_saver', dataSaverOn() ? '0' : '1');
    state.loadedMedia = new Set();
    renderMessageList();
    openSettingsModal();
  }

  function openSettingsModal() {
    const granted = notificationsOn();
    const cfg = getLockCfg();
    const lockRow = cfg
      ? settingRow('lock', 'ER Lock', cfg.mode === 'pin' ? 'PIN lock is on' : 'Password lock is on', () => lockNow())
      : settingRow('lock', 'ER Lock', 'Lock the app with a PIN or password', () => openLockSetup(false));
    const body = [
      h('div', { class: 'set-title' }, T('General')),
      h('div', { class: 'set-card' },
        settingRow('settings', 'Theme', currentTheme().label, () => openThemePicker()),
        settingRow('bell', 'Notifications', granted ? 'On' : 'Off', async () => {
          await enableNotifications();
          refreshSide();
          openSettingsModal();
        }),
        settingRow('settings', 'Data saver', dataSaverOn() ? 'On: photos load on tap' : 'Off', () => toggleDataSaver()),
        infoRow('globe', 'Language', T('Follows your phone language') + ' · ' + (window.ERi18n && window.ERi18n.lang === 'bn' ? T('Bangla') : T('English')))),
      h('div', { class: 'set-title' }, 'ER Lock'),
      h('div', { class: 'set-card' },
        lockRow,
        cfg ? h('div', { class: 'set-row static' },
          h('span', { class: 'set-ic' }, icon('settings', 18)),
          h('span', { class: 'set-txt' }, h('b', {}, T('Auto-lock'))),
          h('select', {
            class: 'set-select',
            onchange: (e) => { saveLockCfg({ ...getLockCfg(), timeout: Number(e.target.value) }); toast(T('ER Lock updated')); },
          }, [[0, 'Immediately'], [60000, 'After 1 minute'], [300000, 'After 5 minutes'], [900000, 'After 15 minutes']]
            .map(([v, l]) => h('option', { value: v, selected: cfg.timeout === v }, T(l))))) : null,
        cfg ? settingRow('settings', 'Change PIN or password', '', () => openLockSetup(true)) : null,
        cfg ? settingRow('trash', 'Turn off ER Lock', '', () => turnOffLock(), 'danger') : null),
      h('div', { class: 'set-title' }, T('Account')),
      h('div', { class: 'set-card' },
        settingRow('shield', 'Security', 'Passphrase, recovery key, blocked users', () => openSecurityModal())),
    ];
    openModal('Settings', body.filter(Boolean), [
      h('button', { class: 'btn ghost', onclick: () => openProfileModal() }, T('Back')),
    ]);
  }

  /* ================= ER Lock (app lock on this device) =================
     A local PIN or password gate. The PIN/password is never stored: only a
     PBKDF2-SHA-256 hash with a random salt is kept in localStorage. */
  const LOCK_KEY = 'ermoto_lock';
  const LOCK_FAIL_KEY = 'ermoto_lock_fail';
  const LOCK_BG_KEY = 'ermoto_lock_bg';
  const LOCK_ITER = 150000;
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  function getLockCfg() {
    try { return JSON.parse(localStorage.getItem(LOCK_KEY) || 'null'); } catch { return null; }
  }
  function saveLockCfg(cfg) { localStorage.setItem(LOCK_KEY, JSON.stringify(cfg)); }

  async function hashSecret(secret, saltB64, iter) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: unb64(saltB64), iterations: iter, hash: 'SHA-256' }, key, 256);
    return b64(bits);
  }

  async function makeLockCfg(mode, secret, timeout) {
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    return { v: 1, mode, len: secret.length, salt, iter: LOCK_ITER, hash: await hashSecret(secret, salt, LOCK_ITER), timeout };
  }

  async function checkSecret(cfg, secret) {
    return (await hashSecret(secret, cfg.salt, cfg.iter)) === cfg.hash;
  }

  function openLockSetup(existing) {
    const cfg = getLockCfg();
    let mode = existing && cfg ? cfg.mode : 'pin';
    const curIn = h('input', { type: 'password', autocomplete: 'off', inputmode: 'numeric' });
    const newIn = h('input', { type: 'password', autocomplete: 'new-password' });
    const newIn2 = h('input', { type: 'password', autocomplete: 'new-password' });
    const modeBtns = { pin: null, password: null };
    const hint = h('small', { class: 'muted' });
    const applyMode = () => {
      const pin = mode === 'pin';
      [newIn, newIn2, curIn].forEach((el) => {
        el.inputMode = pin ? 'numeric' : 'text';
        el.maxLength = pin ? 6 : 64;
      });
      hint.textContent = pin ? T('PIN must be 4 to 6 digits') : T('Password must be 6 to 64 characters');
      Object.entries(modeBtns).forEach(([k, b]) => b && b.classList.toggle('on', k === mode));
    };
    const pick = (m) => { mode = m; applyMode(); };
    modeBtns.pin = h('button', { type: 'button', class: 'seg', onclick: () => pick('pin') }, T('PIN (4-6 digits)'));
    modeBtns.password = h('button', { type: 'button', class: 'seg', onclick: () => pick('password') }, T('Password (6+ characters)'));
    applyMode();

    const save = async () => {
      try {
        const pin = mode === 'pin';
        const v = newIn.value;
        if (pin ? !/^\d{4,6}$/.test(v) : v.length < 6 || v.length > 64) throw new Error(T(pin ? 'PIN must be 4 to 6 digits' : 'Password must be 6 to 64 characters'));
        if (v !== newIn2.value) throw new Error(T(pin ? 'PIN and confirm PIN do not match' : 'Passwords do not match'));
        if (cfg && existing && !(await checkSecret(cfg, curIn.value))) throw new Error(T('Current PIN or password is wrong'));
        const timeout = cfg ? cfg.timeout : 60000;
        saveLockCfg(await makeLockCfg(mode, v, timeout));
        localStorage.removeItem(LOCK_FAIL_KEY);
        closeModal();
        toast(T(existing ? 'ER Lock updated' : 'ER Lock is now on'));
        openSettingsModal();
      } catch (e) { toast(e.message); }
    };

    const fields = [];
    if (existing && cfg) fields.push(labelled(cfg.mode === 'pin' ? 'Current PIN' : 'Current password', curIn));
    fields.push(labelled('New PIN', newIn), labelled('Confirm PIN', newIn2));
    // the labels follow the chosen type; both are updated by applyMode
    const labelEls = fields.map((f) => f.querySelector('span'));
    const refreshLabels = () => {
      const p = mode === 'pin';
      if (existing && cfg) labelEls[0].textContent = T(p ? 'Current PIN' : 'Current password');
      labelEls[existing && cfg ? 1 : 0].textContent = T(p ? 'New PIN' : 'New password');
      labelEls[existing && cfg ? 2 : 1].textContent = T(p ? 'Confirm PIN' : 'Confirm password');
    };
    const origPick = pick;
    modeBtns.pin.onclick = () => { origPick('pin'); refreshLabels(); };
    modeBtns.password.onclick = () => { origPick('password'); refreshLabels(); };
    refreshLabels();

    openModal(existing ? 'Change PIN or password' : 'Set up ER Lock', [
      h('div', { class: 'set-title' }, T('Lock type')),
      h('div', { class: 'seg-row' }, modeBtns.pin, modeBtns.password),
      hint,
      ...fields,
    ], [
      h('button', { class: 'btn ghost', onclick: () => openSettingsModal() }, T('Back')),
      h('button', { class: 'btn primary', onclick: save }, T('Save')),
    ]);
  }

  async function turnOffLock() {
    const cfg = getLockCfg();
    if (!cfg) return;
    const secret = prompt(T('Turn off ER Lock? Enter your current PIN or password.'));
    if (secret === null) return;
    if (!(await checkSecret(cfg, secret))) return toast(T('Current PIN or password is wrong'));
    localStorage.removeItem(LOCK_KEY);
    localStorage.removeItem(LOCK_FAIL_KEY);
    toast(T('ER Lock is now off'));
    openSettingsModal();
  }

  function lockNow() {
    if (!getLockCfg()) return;
    showLockScreen();
  }

  function showLockScreen() {
    const cfg = getLockCfg();
    if (!cfg) return;
    let lockEl = document.getElementById('er-lock');
    if (lockEl) return;
    let entered = '';
    const pinMode = cfg.mode === 'pin';
    const msg = h('div', { class: 'lock-msg' }, T(pinMode ? 'Enter your PIN to continue' : 'Enter your password to continue'));
    const dots = h('div', { class: 'lock-dots' });
    const drawDots = () => {
      const n = pinMode ? cfg.len : 0;
      dots.replaceChildren(...Array.from({ length: n }, (_, i) => h('span', { class: 'lock-dot' + (i < entered.length ? ' on' : '') })));
    };
    const pwIn = h('input', { type: 'password', autocomplete: 'off', placeholder: T('Password') });

    const failInfo = () => JSON.parse(localStorage.getItem(LOCK_FAIL_KEY) || '{"n":0,"until":0}');
    const attempt = async (secret) => {
      const f = failInfo();
      const wait = Math.ceil((f.until - Date.now()) / 1000);
      if (wait > 0) return msg.textContent = T('Too many wrong attempts. Wait {s} seconds.', { s: wait });
      if (await checkSecret(cfg, secret)) {
        localStorage.removeItem(LOCK_FAIL_KEY);
        lockEl.remove();
        return;
      }
      const n = f.n + 1;
      const until = n >= 5 ? Date.now() + 30000 : 0;
      localStorage.setItem(LOCK_FAIL_KEY, JSON.stringify({ n: n >= 5 ? 0 : n, until }));
      entered = '';
      pwIn.value = '';
      drawDots();
      msg.textContent = T(pinMode ? 'Wrong PIN. Try again.' : 'Wrong password. Try again.');
    };

    const press = (k) => {
      if (k === 'back') entered = entered.slice(0, -1);
      else if (entered.length < cfg.len) entered += k;
      drawDots();
      if (entered.length === cfg.len) attempt(entered);
    };
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'];
    const pad = h('div', { class: 'lock-pad' }, keys.map((k) => k === ''
      ? h('span', {})
      : h('button', { type: 'button', class: 'lock-key' + (k === 'back' ? ' back' : ''), onclick: () => press(k) }, k === 'back' ? icon('close', 20) : k)));

    const forgot = h('button', {
      type: 'button', class: 'lock-forgot',
      onclick: async () => {
        if (!confirm(T('Forgot it? Logging out also removes ER Lock on this device. Continue?'))) return;
        localStorage.removeItem(LOCK_KEY);
        localStorage.removeItem(LOCK_FAIL_KEY);
        document.getElementById('er-lock')?.remove();
        await logout();
      },
    }, T('Forgot? Log out'));

    const unlockBtn = h('button', { type: 'button', class: 'btn primary wide', onclick: () => attempt(pwIn.value) }, T('Unlock'));
    pwIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') attempt(pwIn.value); });

    lockEl = h('div', { id: 'er-lock', class: 'er-lock', role: 'dialog', 'aria-label': 'ER Lock' },
      h('div', { class: 'lock-card' },
        h('div', { class: 'lock-ic' }, icon('lock', 30)),
        h('h2', {}, T('ER Moto is locked')),
        msg,
        pinMode ? dots : h('div', { class: 'lock-pw' }, pwIn, unlockBtn),
        pinMode ? pad : null,
        forgot));
    document.body.appendChild(lockEl);
    drawDots();
    if (!pinMode) setTimeout(() => pwIn.focus(), 50);
  }

  // Lock the app after it has been in the background longer than the auto-lock time.
  document.addEventListener('visibilitychange', () => {
    const cfg = getLockCfg();
    if (!cfg) return;
    if (document.visibilityState === 'hidden') {
      localStorage.setItem(LOCK_BG_KEY, String(Date.now()));
    } else {
      const since = Number(localStorage.getItem(LOCK_BG_KEY) || 0);
      if (!since || Date.now() - since >= (cfg.timeout || 0)) lockNow();
    }
  });

  // Lets the signed-in user delete their own account. The username must be typed to confirm.
  async function deleteOwnAccount() {
    const u = state.me.username;
    const typed = prompt(T('Delete your account (@{u})?\n\nYour profile, chats, messages, reactions and uploaded files will be permanently deleted. This cannot be undone.\n\nType your username "{u}" to confirm:', { u }));
    if (typed === null) return;
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) throw new Error(T('Please sign in again.'));
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/delete-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_KEY, authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ confirm: typed.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || T('Could not delete the account. Please try again.'));
      chatKeys.clear();
      await sb.auth.signOut().catch(() => {});
      closeModal();
      toast(T('Your account has been deleted.'));
      renderAuth('login');
    } catch (e) { toast(e.message); }
  }

  async function openUserProfile(id) {
    try {
      const { data, error } = await sb.from('profiles').select('*').eq('id', id).single();
      if (error) throw fail(error);
      const user = toProfile(data);
      openModal('Profile', [
        h('div', { class: 'profile-view' },
          avatarEl({ name: user.displayName, avatar: user.avatar, seed: user.id }, 120),
          h('h2', {}, U(user.displayName)),
          h('div', { class: 'muted' }, '@' + user.username),
          h('p', { class: 'bio' }, user.bio ? U(user.bio) : T('Bio nai')),
          h('small', { class: 'muted' }, T('Joined: {d}', { d: new Date(user.createdAt).toLocaleDateString() })),
          h('div', { class: 'status' }, state.online.has(user.id) ? '● Online' : '○ Offline')),
      ], user.id !== state.me.id
        ? [h('button', { class: 'btn ghost', onclick: () => blockUser(user.id) }, T('Block')),
           h('button', { class: 'btn primary', onclick: () => startDirect(user.id) }, 'Message')]
        : null);
    } catch (e) { toast(e.message); }
  }

  function openGroupInfo(c) {
    openModal(c.title, [
      h('div', { class: 'muted', style: 'margin-bottom:8px' }, T('{n} jon member', { n: c.members.length })),
      ...c.members.map((m) => h('div', { class: 'member-row' },
        avatarEl({ name: m.displayName, avatar: m.avatar, seed: m.id }, 38),
        h('div', {},
          h('b', {}, U(m.displayName), m.id === state.me.id ? T(' (tumi)') : null),
          h('div', { class: 'muted' }, '@' + m.username)),
        h('span', { class: 'muted' }, state.online.has(m.id) ? '● online' : ''))),
    ]);
  }

  function openGroupModal() {
    const selected = new Map();
    let lastResults = [];
    const nameInput = h('input', { placeholder: 'jemon: Family, Office, Friends', maxlength: 50 });
    const search = h('input', { placeholder: 'Member khuj (naam ba username)', autocomplete: 'off' });
    const chips = h('div', { class: 'chips' });
    const results = h('div', { class: 'results' });

    const drawChips = () => chips.replaceChildren(...[...selected.values()].map((u) =>
      h('span', { class: 'chip' }, U(u.displayName),
        h('button', { type: 'button', title: 'Remove', onclick: () => { selected.delete(u.id); drawChips(); drawResults(lastResults); } }, '×'))));

    const drawResults = (users) => {
      lastResults = users;
      results.replaceChildren(...(users.length
        ? users.map((u) => h('button', {
            type: 'button', class: 'result' + (selected.has(u.id) ? ' on' : ''),
            onclick: () => {
              if (selected.has(u.id)) selected.delete(u.id); else selected.set(u.id, u);
              drawChips(); drawResults(lastResults);
            },
          },
          avatarEl({ name: u.displayName, avatar: u.avatar, seed: u.id }, 34),
          h('div', {}, h('b', {}, U(u.displayName)), h('small', {}, ' @' + u.username)),
          h('span', { class: 'tick' }, selected.has(u.id) ? '✓' : '+')))
        : [h('div', { class: 'empty-small' }, 'Kono user paoa jay ni')]));
    };

    let t;
    const runSearch = async () => {
      try { drawResults(await searchUsers(search.value.trim())); } catch (e) { toast(e.message); }
    };
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(runSearch, 250); });

    const create = async () => {
      const name = nameInput.value.trim();
      if (!name) { toast(T('Group er naam din')); return; }
      if (!selected.size) { toast(T('Antot 1 jon member select koro')); return; }
      try {
        const members = [...selected.values()];
        const missing = members.filter((u) => !u.pubkey).map((u) => u.displayName);
        if (missing.length) throw new Error(T('{names} ekhono secure hoy nai. Tar login kora dorkar.', { names: missing.join(', ') }));
        if (!state.me.pubkey) throw new Error(T('Tomar secure key nai. Logout kore abar login koro.'));
        const key = await EC.newChatKey();
        const wraps = { [state.me.id]: await EC.wrapChatKey(key, state.me.pubkey) };
        for (const u of members) wraps[u.id] = await EC.wrapChatKey(key, u.pubkey);
        // the group name is sealed with the chat key, so the server never sees it
        const sealedName = await EC.sealJSON(key, { n: name }, 'group-name');
        const { data, error } = await sb.rpc('create_group_conversation', {
          group_name: sealedName, member_ids: members.map((u) => u.id), wraps,
        });
        if (error) throw fail(error);
        chatKeys.set(data, key);
        closeModal();
        await loadConvos();
        openConvo(data);
      } catch (e) { toast(e.message); }
    };

    openModal('Notun Group', [
      labelled(T('Group naam'), nameInput),
      labelled('Member', search),
      chips,
      results,
    ], [h('button', { class: 'btn primary', onclick: create }, T('Group toiri koro'))]);
    runSearch();
  }

  /* ================= boot ================= */
  async function boot() {
    if (!history.state || history.state.er !== 'base') history.pushState({ er: 'base' }, '');
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return renderAuth();
      await startApp(session.user.id);
      if (getLockCfg()) showLockScreen();
    } catch (e) {
      // a broken session or missing profile: sign out and show login again
      if (/Profile paoa|JWT|refresh/i.test(e.message || '')) {
        await sb.auth.signOut().catch(() => {});
        return renderAuth('login', e.message);
      }
      toast(e.message + T(' Abar chesta hocche...'));
      setTimeout(boot, 3000);
    }
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  window.addEventListener('unhandledrejection', (e) => {
    if (e.reason && e.reason.message) toast(e.reason.message);
  });

  /* ================= last seen ================= */
  // Each signed-in device reports "I am here" every minute (only while the app is visible).
  // The server stores it on the profile; other people see "Last seen ..." when the peer is offline.
  const lastSeenCache = new Map();
  let lastSeenTimer = null;
  function startLastSeenHeartbeat() {
    const beat = () => { if (document.visibilityState === 'visible') Promise.resolve(sb.rpc('touch_last_seen')).catch(() => {}); };
    beat();
    if (!lastSeenTimer) lastSeenTimer = setInterval(beat, 60000);
  }
  async function loadLastSeen(uid) {
    lastSeenCache.set(uid, null); // avoid repeated requests while loading
    try {
      const { data } = await sb.from('profiles').select('last_seen').eq('id', uid).maybeSingle();
      lastSeenCache.set(uid, data && data.last_seen ? data.last_seen : null);
      renderSubtitle();
    } catch (e) { /* keep "Offline" */ }
  }
  function refreshActiveLastSeen() {
    const c = activeConvo();
    if (c && c.type === 'direct' && !state.online.has(c.otherUserId)) loadLastSeen(c.otherUserId);
  }
  function lastSeenText(iso) {
    if (!iso) return T('Offline');
    const secs = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (secs < 60) return T('Last seen just now');
    if (secs < 3600) return T('Last seen {n} min ago', { n: Math.floor(secs / 60) });
    if (secs < 86400) return T('Last seen {n} hour ago', { n: Math.floor(secs / 3600) });
    return T('Last seen {d}', { d: new Date(iso).toLocaleDateString() });
  }

  /* ================= app update popup ================= */
  // The APK checks version.json on the website. If a newer build exists, it shows a popup on every open
  // until the user installs the new APK. (Android does not allow silent updates; the user taps Download.)
  let lastUpdateCheck = 0;
  async function checkForUpdate() {
    const build = Number(window.ER_BUILD || 0);
    if (!build || !window.ER_UPDATE_URL) return; // web version updates itself; skip
    lastUpdateCheck = Date.now();
    try {
      const r = await fetch(window.ER_UPDATE_URL + '?t=' + Date.now(), { cache: 'no-store' });
      const info = await r.json();
      const mine = window.ER_LITE ? info.lite : info.full;
      if (!mine || !(Number(mine.build) > build)) return;
      notifyUpdate(mine);
      if (!$('#modal-root').hasChildNodes()) showUpdatePopup(mine);
    } catch (e) { /* offline: try again next time */ }
  }
  // System notification (only where the browser Notification API exists), once per new build
  function notifyUpdate(v) {
    try {
      const key = 'ermoto_update_notified';
      if (localStorage.getItem(key) === String(v.build)) return;
      if (!notifSupported() || Notification.permission !== 'granted') return;
      localStorage.setItem(key, String(v.build));
      new Notification(T('ER Moto update'), { body: T('Notun version ready: {v}. Download kore install koro.', { v: v.version || String(v.build) }) });
    } catch (e) { /* ignore */ }
  }
  function startUpdateWatch() {
    if (window.__erUpdateWatch) return;
    window.__erUpdateWatch = true;
    setInterval(() => { if (state.activeId && document.visibilityState === 'visible') loadReactions(state.activeId).catch(() => {}); }, 15000);
    setInterval(() => { if (document.visibilityState === 'visible') loadStatuses().catch(() => {}); }, 60000);
    setInterval(() => { if (document.visibilityState === 'visible') checkForUpdate(); }, 15 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastUpdateCheck > 5 * 60 * 1000) checkForUpdate();
    });
  }
  function showUpdatePopup(v) {
    openModal('Update ache', [
      h('p', {}, T('Notun version ready: {v}. Download kore install koro.', { v: v.version || String(v.build) })),
      h('p', { class: 'muted' }, T('Update na korle ei popup bar bar ashbe.')),
    ], [
      h('button', { class: 'btn ghost', onclick: closeModal }, T('Pore')),
      h('a', { class: 'btn primary', href: v.url, target: '_blank', rel: 'noopener' }, T('Download')),
    ]);
  }

  applyTheme();
  window.__erReady = true;
  $('#conn').textContent = T('Connection nai, abar connect hocche...');
  boot();
})();
