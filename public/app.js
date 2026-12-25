(() => {
  'use strict';

  /* ================= state ================= */
  const state = {
    token: localStorage.getItem('ermoto_token'),
    me: null,
    convos: [],
    activeId: null,
    messages: [],
    hasMore: false,
    loadingOlder: false,
    search: '',
    userResults: [],
    searchTimer: null,
    online: new Set(),
    typing: new Map(), // conversationId -> Map(userId -> {name, timer})
    socket: null,
    drafts: {},
    rec: null, // active voice recording
    notified: new Set(), // message ids we already showed a notification for
  };

  const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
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
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  function colorFor(seed) {
    // violet / pink / blue family so every avatar fits the theme
    const hues = [262, 292, 322, 340, 200, 230];
    return `hsl(${hues[Number(seed) % hues.length]} 65% 52%)`;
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
    if (avatar) el.append(h('img', { src: avatar, alt: '' }));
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
    if (d.toDateString() === today.toDateString()) return 'Aj';
    if (d.toDateString() === yest.toDateString()) return 'Gotokal';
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

  function readAsDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('File pora jacche na'));
      fr.readAsDataURL(blob);
    });
  }

  // Shrinks a phone photo to max side `maxSide` and returns a JPEG data URL.
  function compressImage(file, maxSide = 1600) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Ei image ta pora jacche na')); };
      img.src = url;
    });
  }

  /* ================= api ================= */
  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      const err = new Error('Server er shathe connection hocche na. Internet check koro.');
      err.status = 0;
      throw err;
    }
    let data = {};
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && state.token) {
      handleSignedOut();
      const err = new Error('Session shesh. Abar login koro.');
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(data.error || 'Kichu ekta vul hoyeche');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ================= auth ================= */
  function renderAuth(mode = 'login', error = '') {
    const isLogin = mode === 'login';
    const form = h('form', { class: 'auth-form', autocomplete: 'on' },
      h('div', { class: 'tabs' },
        h('button', { type: 'button', class: 'tab' + (isLogin ? ' active' : ''), onclick: () => renderAuth('login') }, 'Login'),
        h('button', { type: 'button', class: 'tab' + (!isLogin ? ' active' : ''), onclick: () => renderAuth('register') }, 'Notun Account')),
      !isLogin ? labelled('Tomar naam (display name)', h('input', { name: 'displayName', placeholder: 'jemon: Rahim Ahmed', maxlength: 40, required: true, autocomplete: 'name' })) : null,
      labelled('Username', h('input', { name: 'username', placeholder: 'a-z, 0-9, _ (jemon rahim_01)', maxlength: 20, required: true, autocomplete: 'username', autocapitalize: 'none' })),
      labelled('Password', h('input', { name: 'password', type: 'password', placeholder: 'kompokhe 6 character', maxlength: 100, required: true, autocomplete: isLogin ? 'current-password' : 'new-password' })),
      error ? h('div', { class: 'error' }, error) : null,
      h('button', { class: 'btn primary wide', type: 'submit' }, isLogin ? 'Login' : 'Account toiri koro'));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.username = String(data.username || '').trim();
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = 'Opekkha koro...';
      try {
        const out = await api('POST', isLogin ? '/api/auth/login' : '/api/auth/register', data);
        await setSession(out.token, out.user);
      } catch (err) {
        renderAuth(mode, err.message);
      }
    });

    $('#root').replaceChildren(h('div', { class: 'auth-wrap' },
      h('div', { class: 'brand-big' },
        logoImg('big'),
        h('h1', {}, 'ER Moto'),
        h('p', {}, 'Bondhu ar pariwarer shathe real-time chat koro')),
      form));
  }

  async function setSession(token, user) {
    state.token = token;
    localStorage.setItem('ermoto_token', token);
    state.me = user;
    await loadConvos();
    buildShell();
    connectSocket();
  }

  function handleSignedOut() {
    if (state.socket) { state.socket.disconnect(); state.socket = null; }
    stopRecording(false);
    localStorage.removeItem('ermoto_token');
    localStorage.removeItem('ermoto_active');
    Object.assign(state, {
      token: null, me: null, convos: [], activeId: null, messages: [], hasMore: false,
      online: new Set(), typing: new Map(), drafts: {}, userResults: [], search: '', notified: new Set(),
    });
    document.body.classList.remove('chat-open');
    $('#conn').classList.add('hidden');
    closeModal();
    renderAuth();
  }

  async function logout() {
    try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
    handleSignedOut();
  }

  /* ================= shell & sidebar ================= */
  function buildShell() {
    $('#root').replaceChildren(h('div', { class: 'app' },
      h('aside', { id: 'sidebar' },
        h('div', { id: 'side-head' }),
        h('div', { class: 'search-wrap' },
          h('input', { id: 'search', class: 'search', placeholder: 'Search user ba chat...', autocomplete: 'off', oninput: onSearchInput })),
        h('div', { id: 'side-body', class: 'side-body' })),
      h('section', { id: 'chat' })));

    const saved = Number(localStorage.getItem('ermoto_active'));
    if (saved && state.convos.some((c) => c.id === saved)) state.activeId = saved;
    refreshSide();
    renderChat();
    if (state.activeId) document.body.classList.add('chat-open');
  }

  function notifSupported() { return 'Notification' in window; }

  function notifButton() {
    const granted = notifSupported() && Notification.permission === 'granted';
    return h('button', {
      class: 'icon-btn', title: granted ? 'Notification on ache' : 'Notification chalu koro',
      onclick: async () => {
        if (!notifSupported()) return toast('Ei browser e notification support nai');
        if (Notification.permission === 'default') await Notification.requestPermission();
        toast(Notification.permission === 'granted' ? 'Notification on ache ✔' : 'Browser settings theke notification allow koro');
        refreshSide();
      },
    }, granted ? '🔔' : '🔕');
  }

  function refreshSide() {
    const head = $('#side-head');
    if (!head || !state.me) return;
    head.replaceChildren(h('div', { class: 'side-top' },
      h('button', { class: 'me-btn', title: 'Amar profile', onclick: openProfileModal },
        avatarEl({ name: state.me.displayName, avatar: state.me.avatar, seed: state.me.id }, 42),
        h('div', { class: 'me-text' }, h('b', {}, state.me.displayName), h('small', {}, '@' + state.me.username))),
      h('div', { class: 'side-actions' },
        notifButton(),
        h('button', { class: 'icon-btn', title: 'Group toiri koro', onclick: openGroupModal }, '👥'),
        h('button', { class: 'icon-btn', title: 'Profile edit', onclick: openProfileModal }, '⚙'))));

    const body = $('#side-body');
    if (!body) return;
    const q = state.search.trim().toLowerCase();
    const filtered = state.convos.filter((c) => !q || c.title.toLowerCase().includes(q));
    const nodes = [];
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
    filtered.forEach((c) => nodes.push(convoItem(c)));
    body.replaceChildren(...nodes);
  }

  function previewText(last, c) {
    if (!last) return 'Message nai';
    const who = last.senderId === state.me.id ? 'Tumi: ' : (c.type === 'group' ? last.senderName + ': ' : '');
    if (last.deleted) return who + 'Message delete kora hoyeche';
    if (last.kind === 'image') return who + '📷 ' + (last.body || 'Photo');
    if (last.kind === 'audio') return who + '🎤 Voice message';
    return who + last.body;
  }

  function convoItem(c) {
    const last = c.lastMessage;
    const isOnline = c.type === 'direct' && state.online.has(c.otherUserId);
    const unread = c.id !== state.activeId ? c.unread : 0;
    return h('button', { class: 'convo' + (c.id === state.activeId ? ' active' : ''), onclick: () => openConvo(c.id) },
      h('div', { class: 'av-wrap' },
        avatarEl({ name: c.title, avatar: c.avatar, seed: c.type === 'direct' ? c.otherUserId : c.id }, 48),
        isOnline ? h('span', { class: 'dot' }) : null),
      h('div', { class: 'convo-text' },
        h('div', { class: 'row' }, h('b', { class: 'name' }, c.title), h('small', { class: 'time' }, last ? fmtShort(last.createdAt) : '')),
        h('div', { class: 'row' }, h('span', { class: 'preview' }, previewText(last, c)),
          unread ? h('span', { class: 'badge' }, unread > 99 ? '99+' : String(unread)) : null)));
  }

  function userRow(u) {
    return h('button', { class: 'convo', onclick: () => startDirect(u.id) },
      h('div', { class: 'av-wrap' },
        avatarEl({ name: u.displayName, avatar: u.avatar, seed: u.id }, 48),
        state.online.has(u.id) ? h('span', { class: 'dot' }) : null),
      h('div', { class: 'convo-text' },
        h('div', { class: 'row' }, h('b', { class: 'name' }, u.displayName)),
        h('div', { class: 'row' }, h('span', { class: 'preview' }, '@' + u.username))));
  }

  function onSearchInput(e) {
    state.search = e.target.value;
    clearTimeout(state.searchTimer);
    const q = state.search.trim();
    if (!q) { state.userResults = []; refreshSide(); return; }
    refreshSide();
    state.searchTimer = setTimeout(async () => {
      try {
        const d = await api('GET', '/api/users?q=' + encodeURIComponent(q));
        if (state.search.trim() === q) { state.userResults = d.users; refreshSide(); }
      } catch (err) { toast(err.message); }
    }, 250);
  }

  async function loadConvos() {
    const d = await api('GET', '/api/conversations');
    state.convos = d.conversations;
  }
  async function refreshConvos() {
    try { await loadConvos(); refreshSide(); renderSubtitle(); } catch { /* next event will retry */ }
  }

  async function startDirect(userId) {
    try {
      const { conversation } = await api('POST', '/api/conversations', { type: 'direct', userId });
      closeModal();
      await loadConvos();
      openConvo(conversation.id);
    } catch (e) { toast(e.message); }
  }

  /* ================= chat ================= */
  function saveDraft() {
    const ta = $('#composer textarea');
    if (ta && state.activeId) state.drafts[state.activeId] = ta.value;
  }

  function openConvo(id) {
    if (state.activeId === id) { document.body.classList.add('chat-open'); return; }
    if (state.rec) return toast('Voice pathano ba cancel koro age');
    stopTyping(state.activeId);
    saveDraft();
    state.activeId = id;
    localStorage.setItem('ermoto_active', String(id));
    state.messages = [];
    state.hasMore = false;
    state.search = '';
    state.userResults = [];
    const s = $('#search'); if (s) s.value = '';
    document.body.classList.add('chat-open');
    refreshSide();
    renderChat();
  }

  function closeChat() {
    if (state.rec) return toast('Voice pathano ba cancel koro age');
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
        h('h2', {}, 'Welcome, ' + state.me.displayName + '!'),
        h('p', {}, 'Kono chat select koro, othoba search kore notun bondhu khuje message pathao.'),
        h('button', { class: 'btn primary', onclick: openGroupModal }, 'Group toiri koro')));
      return;
    }

    const ta = h('textarea', {
      rows: 1, placeholder: 'Message likho...', maxlength: 4000,
      oninput: (e) => { autoGrow(e.target); typingPing(); },
      onkeydown: onComposerKey,
    });
    ta.value = state.drafts[c.id] || '';

    const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: onImagePicked });
    const emojiPanel = h('div', { class: 'emoji-panel hidden' },
      EMOJIS.map((em) => h('button', { type: 'button', title: em, onclick: () => insertEmoji(em) }, em)));
    const list = h('div', { id: 'messages', class: 'messages' });
    list.addEventListener('scroll', () => { if (list.scrollTop < 80) loadOlder(); });

    const form = h('form', {
      id: 'composer', class: 'composer',
      onsubmit: (e) => {
        e.preventDefault();
        if (state.rec) stopRecording(true);
        else sendMessage(c.id);
      },
    },
      h('button', { type: 'button', class: 'tool', title: 'Photo pathao', onclick: () => fileInput.click() }, '📎'),
      h('button', { type: 'button', class: 'tool', title: 'Emoji', onclick: () => emojiPanel.classList.toggle('hidden') }, '😊'),
      ta,
      h('div', { class: 'rec-info' }, h('span', { class: 'rec-dot' }), h('span', { id: 'rec-time' }, '0:00')),
      h('button', { type: 'button', class: 'tool mic', title: 'Voice message (click chapo shuru, abar chapo pathate)', onclick: () => startRecording(c.id) }, '🎤'),
      h('button', { type: 'button', class: 'tool cancel', title: 'Cancel', onclick: () => stopRecording(false) }, '✕'),
      h('button', { class: 'btn primary send', type: 'submit', title: 'Pathao' }, '➤'),
      fileInput);

    box.replaceChildren(
      h('header', { id: 'chat-head', class: 'chat-head' }),
      list,
      emojiPanel,
      form);
    autoGrow(ta);
    renderHeader();
    renderMessageList();
    loadMessages(c.id, true);
  }

  function renderHeader() {
    const head = $('#chat-head');
    const c = activeConvo();
    if (!head || !c) return;
    head.replaceChildren(
      h('button', { class: 'back-btn', title: 'Back', onclick: closeChat }, '←'),
      avatarEl({ name: c.title, avatar: c.avatar, seed: c.type === 'direct' ? c.otherUserId : c.id }, 42),
      h('div', {
        class: 'chat-title',
        onclick: () => (c.type === 'direct' ? openUserProfile(c.otherUserId) : openGroupInfo(c)),
      }, h('b', {}, c.title), h('small', { id: 'chat-sub' }, subtitleText(c))));
  }

  function subtitleText(c) {
    const t = state.typing.get(c.id);
    if (t && t.size) {
      const names = [...t.values()].map((x) => x.name);
      return names.join(', ') + ' typing...';
    }
    if (c.type === 'direct') return state.online.has(c.otherUserId) ? 'Online' : 'Offline';
    const online = c.members.filter((m) => state.online.has(m.id)).length;
    return `${c.members.length} jon member · ${online} jon online`;
  }

  function renderSubtitle() {
    const el = $('#chat-sub');
    const c = activeConvo();
    if (el && c) el.textContent = subtitleText(c);
  }

  function renderMessageList() {
    const list = $('#messages');
    const c = activeConvo();
    if (!list || !c) return;
    const isGroup = c.type === 'group';
    const nodes = [];
    if (state.hasMore) nodes.push(h('button', { class: 'load-more', onclick: () => loadOlder() }, 'Aro purono message dekho'));
    let prev = null;
    for (const m of state.messages) {
      if (!prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)) {
        nodes.push(h('div', { class: 'day' }, dayLabel(m.createdAt)));
      }
      nodes.push(msgNode(m, prev, isGroup));
      prev = m;
    }
    if (!state.messages.length) nodes.push(h('div', { class: 'empty-small' }, 'Ekhono kono message nai. Hi bolo! 👋'));
    list.replaceChildren(...nodes);
  }

  function contentNode(m) {
    if (m.deleted) return h('div', { class: 'text' }, 'Ei message ta delete kora hoyeche');
    if (m.kind === 'image') {
      return h('div', { class: 'media' },
        h('a', { href: m.attachment, target: '_blank', rel: 'noopener' },
          h('img', { src: m.attachment, alt: 'Photo', loading: 'lazy' })),
        m.body ? h('div', { class: 'text' }, m.body) : null);
    }
    if (m.kind === 'audio') {
      return h('div', { class: 'audio' },
        h('audio', { controls: true, preload: 'metadata', src: m.attachment }),
        m.duration ? h('small', { class: 'muted' }, fmtDur(m.duration)) : null);
    }
    return h('div', { class: 'text' }, m.body);
  }

  function msgNode(m, prev, isGroup) {
    const mine = m.senderId === state.me.id;
    const sameSender = !!prev && prev.senderId === m.senderId && dayKey(prev.createdAt) === dayKey(m.createdAt);
    const showName = isGroup && !mine && !sameSender;
    return h('div', { class: 'msg-row ' + (mine ? 'mine' : 'theirs') + (sameSender ? ' grouped' : ''), 'data-id': m.id },
      !mine ? (showName
        ? avatarEl({ name: m.senderName, avatar: m.senderAvatar, seed: m.senderId }, 30)
        : h('div', { class: 'av-spacer' })) : null,
      h('div', { class: 'bubble' + (m.deleted ? ' deleted' : '') },
        showName ? h('div', { class: 'sender' }, m.senderName) : null,
        contentNode(m),
        h('div', { class: 'meta' },
          h('span', {}, fmtTime(m.createdAt)),
          mine && !m.deleted ? h('button', { class: 'del', onclick: () => deleteMessage(m.id) }, 'Delete') : null)));
  }

  async function loadMessages(cid, initial) {
    if (!initial) {
      if (state.loadingOlder) return;
      state.loadingOlder = true;
    }
    try {
      const before = initial ? null : state.messages[0] && state.messages[0].id;
      const q = `?limit=40${before ? '&before=' + before : ''}`;
      const data = await api('GET', `/api/conversations/${cid}/messages${q}`);
      if (cid !== state.activeId) return;
      const list = $('#messages');
      const prevHeight = list ? list.scrollHeight : 0;
      state.messages = mergeMessages(state.messages, data.messages);
      state.hasMore = data.hasMore;
      renderMessageList();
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

  function onComposerKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  }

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
      const m = await api('POST', `/api/conversations/${cid}/messages`, { kind: 'text', body });
      onNewMessage(m);
    } catch (e) {
      const again = $('#composer textarea');
      if (again && state.activeId === cid && !again.value) { again.value = body; autoGrow(again); }
      toast(e.message);
    }
  }

  // uploads a data URL, then posts a message that references it
  async function uploadAndSend(cid, dataUrl, kind, extra = {}) {
    const up = await api('POST', '/api/uploads', { data: dataUrl });
    const m = await api('POST', `/api/conversations/${cid}/messages`, {
      kind,
      attachment: up.url,
      duration: extra.duration || null,
      body: extra.caption || '',
    });
    onNewMessage(m);
  }

  async function onImagePicked(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) return toast('Shudhu image pathano jay');
    const cid = state.activeId;
    const ta = $('#composer textarea');
    const caption = (ta && ta.value.trim()) || '';
    try {
      toast('Photo pathano hocche...');
      const dataUrl = await compressImage(f, 1600);
      if (dataUrl.length * 0.75 > IMAGE_MAX_BYTES) throw new Error('Image khub boro');
      await uploadAndSend(cid, dataUrl, 'image', { caption });
      if (ta && state.activeId === cid && caption) { ta.value = ''; autoGrow(ta); state.drafts[cid] = ''; }
    } catch (err) { toast(err.message); }
  }

  /* ----- voice recording ----- */
  function setRecording(on) {
    const form = $('#composer');
    if (form) form.classList.toggle('recording', on);
    if (!on) { const t = $('#rec-time'); if (t) t.textContent = '0:00'; }
  }

  async function startRecording(cid) {
    if (state.rec) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Ei browser e voice record support nai');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return toast('Microphone permission din');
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
      if (blob.size > AUDIO_MAX_BYTES) return toast('Voice 10MB er beshi hobe na');
      try {
        toast('Voice pathano hocche...');
        await uploadAndSend(r.cid, await readAsDataURL(blob), 'audio', { duration: dur });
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
    const last = state.messages[state.messages.length - 1].id;
    api('POST', `/api/conversations/${c.id}/read`, { messageId: last })
      .then(refreshConvos)
      .catch(() => {});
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
    else body = (c && c.type === 'group' ? m.senderName + ': ' : '') + (m.body || '');
    try {
      const n = new Notification(title, { body, icon: '/icon-192.png', tag: 'ermoto-' + m.conversationId });
      n.onclick = () => { window.focus(); openConvo(m.conversationId); n.close(); };
    } catch { /* some browsers need a service worker; ignore */ }
  }

  function onNewMessage(m) {
    if (m.conversationId === state.activeId && !state.messages.some((x) => x.id === m.id)) {
      const list = $('#messages');
      const nearBottom = list ? list.scrollHeight - list.scrollTop - list.clientHeight < 160 : true;
      state.messages.push(m);
      renderMessageList();
      if (list && (nearBottom || m.senderId === state.me.id)) list.scrollTop = list.scrollHeight;
      if (m.senderId !== state.me.id) markRead();
    }
    notify(m);
    refreshConvos();
  }

  async function deleteMessage(id) {
    if (!confirm('Ei message ta delete korbe?')) return;
    try {
      await api('DELETE', `/api/messages/${id}`);
      applyDeleted(id, state.activeId);
    } catch (e) { toast(e.message); }
  }

  function applyDeleted(id, cid) {
    const m = state.messages.find((x) => x.id === id);
    if (m) { m.deleted = true; m.body = null; m.attachment = null; }
    if (cid === state.activeId) renderMessageList();
    refreshConvos();
  }

  /* ================= typing ================= */
  let typingTimer = null;
  let typingOn = false;

  function typingPing() {
    const cid = state.activeId;
    if (!cid || !state.socket) return;
    if (!typingOn) {
      typingOn = true;
      state.socket.emit('typing', { conversationId: cid, isTyping: true });
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => stopTyping(cid), 2000);
  }

  function stopTyping(cid) {
    clearTimeout(typingTimer);
    if (typingOn && cid && state.socket) {
      state.socket.emit('typing', { conversationId: cid, isTyping: false });
    }
    typingOn = false;
  }

  function onTyping({ conversationId, userId, displayName, isTyping }) {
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
  function connectSocket() {
    if (state.socket) state.socket.disconnect();
    const conn = $('#conn');
    const s = io({ auth: { token: state.token }, reconnectionDelayMax: 5000 });
    state.socket = s;
    let wasConnected = false;

    s.on('connect', () => {
      conn.classList.add('hidden');
      if (wasConnected) resync();
      wasConnected = true;
    });
    s.on('disconnect', () => conn.classList.remove('hidden'));
    s.on('connect_error', (e) => {
      if (e.message === 'unauthorized') handleSignedOut();
      else conn.classList.remove('hidden');
    });
    s.on('presence', (ids) => {
      state.online = new Set(ids);
      refreshSide();
      renderSubtitle();
    });
    s.on('message:new', onNewMessage);
    s.on('message:deleted', ({ id, conversationId }) => applyDeleted(id, conversationId));
    s.on('typing', onTyping);
    s.on('conversation:new', () => refreshConvos());
    s.on('user:updated', (u) => {
      if (state.me && u.id === state.me.id) state.me = u;
      refreshConvos();
      renderHeader();
    });
  }

  async function resync() {
    await refreshConvos();
    const c = activeConvo();
    if (c) loadMessages(c.id, true);
  }

  /* ================= modal ================= */
  function openModal(title, bodyNodes, footNodes) {
    $('#modal-root').replaceChildren(h('div', {
      class: 'modal-bg',
      onclick: (e) => { if (e.target === e.currentTarget) closeModal(); },
    }, h('div', { class: 'modal', role: 'dialog' },
      h('div', { class: 'modal-head' }, h('b', {}, title), h('button', { class: 'icon-btn', onclick: closeModal, title: 'Bondho koro' }, '✕')),
      h('div', { class: 'modal-body' }, bodyNodes),
      footNodes ? h('div', { class: 'modal-foot' }, footNodes) : null)));
  }
  function closeModal() {
    const root = $('#modal-root');
    if (root) root.replaceChildren();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // square crop for profile photo
  function resizeAvatar(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('Shudhu image file select koro'));
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const S = 256;
        const side = Math.min(img.width, img.height);
        const c = document.createElement('canvas');
        c.width = S; c.height = S;
        c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Ei image ta pora jacche na')); };
      img.src = url;
    });
  }

  function openProfileModal() {
    const me = state.me;
    let avatar; // undefined = unchanged, null = remove, string = new data URL

    const nameInput = h('input', { value: me.displayName, maxlength: 40, required: true });
    const bioInput = h('textarea', { rows: 3, maxlength: 160, placeholder: 'Nijer somporke kichu likho...' });
    bioInput.value = me.bio || '';
    const preview = h('div', {});
    const drawPreview = () => preview.replaceChildren(avatarEl({
      name: nameInput.value || me.displayName,
      avatar: avatar === undefined ? me.avatar : avatar,
      seed: me.id,
    }, 110));
    const fileInput = h('input', {
      type: 'file', accept: 'image/*', class: 'hidden',
      onchange: async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        try { avatar = await resizeAvatar(f); drawPreview(); } catch (err) { toast(err.message); }
      },
    });
    nameInput.addEventListener('input', drawPreview);

    const save = async () => {
      const payload = { displayName: nameInput.value.trim(), bio: bioInput.value.trim() };
      if (avatar !== undefined) payload.avatar = avatar;
      try {
        const out = await api('PUT', '/api/me', payload);
        state.me = out.user;
        closeModal();
        refreshSide();
        renderHeader();
        toast('Profile update hoyeche ✔');
      } catch (e) { toast(e.message); }
    };

    openModal('Amar Profile', [
      h('div', { class: 'profile-top' },
        preview,
        h('div', { class: 'avatar-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, 'Photo change'),
          h('button', { type: 'button', class: 'btn ghost', onclick: () => { avatar = null; drawPreview(); } }, 'Photo remove'),
          fileInput)),
      labelled('Display name', nameInput),
      labelled('Bio', bioInput),
      h('div', { class: 'muted' }, 'Username: @' + me.username + ' (ei ta change kora jay na)'),
    ], [
      h('button', { class: 'btn ghost', onclick: () => { closeModal(); logout(); } }, 'Logout'),
      h('button', { class: 'btn primary', onclick: save }, 'Save'),
    ]);
    drawPreview();
  }

  async function openUserProfile(id) {
    try {
      const { user } = await api('GET', `/api/users/${id}`);
      openModal('Profile', [
        h('div', { class: 'profile-view' },
          avatarEl({ name: user.displayName, avatar: user.avatar, seed: user.id }, 120),
          h('h2', {}, user.displayName),
          h('div', { class: 'muted' }, '@' + user.username),
          h('p', { class: 'bio' }, user.bio || 'Bio nai'),
          h('small', { class: 'muted' }, 'Joined: ' + new Date(user.createdAt).toLocaleDateString()),
          h('div', { class: 'status' }, state.online.has(user.id) ? '● Online' : '○ Offline')),
      ], user.id !== state.me.id
        ? [h('button', { class: 'btn primary', onclick: () => startDirect(user.id) }, 'Message')]
        : null);
    } catch (e) { toast(e.message); }
  }

  function openGroupInfo(c) {
    openModal(c.title, [
      h('div', { class: 'muted', style: 'margin-bottom:8px' }, c.members.length + ' jon member'),
      ...c.members.map((m) => h('div', { class: 'member-row' },
        avatarEl({ name: m.displayName, avatar: m.avatar, seed: m.id }, 38),
        h('div', {},
          h('b', {}, m.displayName + (m.id === state.me.id ? ' (tumi)' : '')),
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
      h('span', { class: 'chip' }, u.displayName,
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
          h('div', {}, h('b', {}, u.displayName), h('small', {}, ' @' + u.username)),
          h('span', { class: 'tick' }, selected.has(u.id) ? '✓' : '+')))
        : [h('div', { class: 'empty-small' }, 'Kono user paoa jay ni')]));
    };

    let t;
    const runSearch = async () => {
      try {
        const d = await api('GET', '/api/users?q=' + encodeURIComponent(search.value.trim()));
        drawResults(d.users);
      } catch (e) { toast(e.message); }
    };
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(runSearch, 250); });

    const create = async () => {
      const name = nameInput.value.trim();
      if (!name) { toast('Group er naam din'); return; }
      if (!selected.size) { toast('Antot 1 jon member select koro'); return; }
      try {
        const { conversation } = await api('POST', '/api/conversations', {
          type: 'group', name, memberIds: [...selected.keys()],
        });
        closeModal();
        await loadConvos();
        openConvo(conversation.id);
      } catch (e) { toast(e.message); }
    };

    openModal('Notun Group', [
      labelled('Group naam', nameInput),
      labelled('Member', search),
      chips,
      results,
    ], [h('button', { class: 'btn primary', onclick: create }, 'Group toiri koro')]);
    runSearch();
  }

  /* ================= boot ================= */
  async function boot() {
    if (!state.token) return renderAuth();
    try {
      const d = await api('GET', '/api/me');
      state.me = d.user;
      await loadConvos();
      buildShell();
      connectSocket();
    } catch (e) {
      if (e.status === 401) return; // handleSignedOut already showed login
      if (e.status === 0 || e.status >= 500) {
        toast(e.message + ' Abar chesta hocche...');
        setTimeout(boot, 3000);
        return;
      }
      renderAuth();
    }
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  window.addEventListener('unhandledrejection', (e) => {
    if (e.reason && e.reason.message) toast(e.reason.message);
  });

  boot();
})();
