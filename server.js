const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30 days
const AVATAR_MAX_CHARS = 300 * 1024;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, 'data', 'ermoto.db')), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const UPLOAD_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3',
};
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const AUDIO_MAX_BYTES = 10 * 1024 * 1024;
const ATTACH_RE = /^\/uploads\/[a-f0-9]{32}\.(jpg|png|webp|gif|webm|ogg|m4a|mp3)$/;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR, { dotfiles: 'deny', index: false, maxAge: '7d' }));

const now = () => Date.now();
const fail = (res, code, error) => res.status(code).json({ error });

// ---------- password ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === test.length && crypto.timingSafeEqual(test, expected);
}

// ---------- users & sessions ----------
function toUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    bio: u.bio || '',
    avatar: u.avatar || null,
    createdAt: u.created_at,
  };
}
const getUserRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, now());
  return token;
}

function userFromToken(token) {
  if (typeof token !== 'string' || !token) return null;
  const row = db
    .prepare(`SELECT u.*, s.created_at AS session_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`)
    .get(token);
  if (!row) return null;
  if (now() - row.session_at > SESSION_TTL) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  const user = userFromToken(token);
  if (!user) return fail(res, 401, 'Age login koro');
  req.user = user;
  req.token = token;
  next();
}

// ---------- conversations & messages ----------
const isMember = (cid, uid) =>
  !!db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(cid, uid);

function membersOf(cid) {
  return db
    .prepare(
      `SELECT u.* FROM conversation_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id = ? ORDER BY u.display_name COLLATE NOCASE`
    )
    .all(cid)
    .map(toUser);
}

const MSG_SELECT = `SELECT m.*, u.display_name AS sender_name, u.avatar AS sender_avatar
                    FROM messages m JOIN users u ON u.id = m.sender_id`;

function toMessage(r) {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    senderId: r.sender_id,
    senderName: r.sender_name,
    senderAvatar: r.sender_avatar || null,
    kind: r.kind || 'text',
    body: r.deleted ? null : r.body,
    attachment: r.deleted ? null : r.attachment || null,
    duration: r.duration || null,
    deleted: !!r.deleted,
    createdAt: r.created_at,
  };
}

function convoForUser(cid, uid) {
  const c = db
    .prepare(
      `SELECT c.*, cm.last_read_id FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
       WHERE c.id = ?`
    )
    .get(uid, cid);
  if (!c) return null;

  const members = membersOf(cid);
  const lastRow = db.prepare(`${MSG_SELECT} WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 1`).get(cid);
  const unread = db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages
       WHERE conversation_id = ? AND id > ? AND sender_id <> ? AND deleted = 0`
    )
    .get(cid, c.last_read_id, uid).n;

  let title = c.name;
  let avatar = null;
  let otherUserId = null;
  if (c.type === 'direct') {
    const other = members.find((m) => m.id !== uid);
    title = other ? other.displayName : 'Unknown user';
    avatar = other ? other.avatar : null;
    otherUserId = other ? other.id : null;
  }

  return {
    id: c.id,
    type: c.type,
    title,
    avatar,
    otherUserId,
    members,
    createdBy: c.created_by,
    lastMessage: lastRow ? toMessage(lastRow) : null,
    unread,
    updatedAt: lastRow ? lastRow.created_at : c.created_at,
  };
}

function listConversations(uid) {
  return db
    .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
    .all(uid)
    .map((r) => convoForUser(r.conversation_id, uid))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function createConversation(type, name, creatorId, memberIds) {
  let cid;
  db.exec('BEGIN');
  try {
    const t = now();
    const r = db
      .prepare('INSERT INTO conversations (type, name, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run(type, name, creatorId, t);
    cid = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)');
    for (const uid of memberIds) ins.run(cid, uid, t);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  for (const uid of memberIds) {
    io.in(`user:${uid}`).socketsJoin(`conv:${cid}`);
    io.to(`user:${uid}`).emit('conversation:new', { conversationId: cid });
  }
  return cid;
}

// simple spam protection: max 15 messages per 10 seconds per user
const msgHits = new Map();
function rateOk(uid) {
  const t = now();
  const arr = (msgHits.get(uid) || []).filter((x) => t - x < 10000);
  if (arr.length >= 15) {
    msgHits.set(uid, arr);
    return false;
  }
  arr.push(t);
  msgHits.set(uid, arr);
  return true;
}

// ---------- auth routes ----------
app.post('/api/auth/register', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const displayName = String(req.body.displayName || '').trim();
  const password = String(req.body.password || '');

  if (!/^[a-z0-9_]{3,20}$/.test(username)) return fail(res, 400, 'Username 3-20 character, shudhu a-z, 0-9 ar _ ');
  if (displayName.length < 1 || displayName.length > 40) return fail(res, 400, 'Naam 1-40 character hote hobe');
  if (password.length < 6 || password.length > 100) return fail(res, 400, 'Password kompokhe 6 character hote hobe');
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    return fail(res, 409, 'Ei username ta already ache, arekta din');
  }

  const r = db
    .prepare('INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(username, displayName, hashPassword(password), now());
  const uid = Number(r.lastInsertRowid);
  const token = createSession(uid);
  res.json({ token, user: toUser(getUserRow(uid)) });
});

app.post('/api/auth/login', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!row || !verifyPassword(password, row.password_hash)) {
    return fail(res, 401, 'Username ba password bhul');
  }
  const token = createSession(row.id);
  res.json({ token, user: toUser(row) });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token);
  res.json({ ok: true });
});

// ---------- profile ----------
app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: toUser(getUserRow(req.user.id)) });
});

app.put('/api/me', requireAuth, (req, res) => {
  const u = getUserRow(req.user.id);
  let displayName = u.display_name;
  let bio = u.bio;
  let avatar = u.avatar;

  if (req.body.displayName !== undefined) {
    displayName = String(req.body.displayName).trim();
    if (displayName.length < 1 || displayName.length > 40) return fail(res, 400, 'Naam 1-40 character hote hobe');
  }
  if (req.body.bio !== undefined) {
    bio = String(req.body.bio).trim();
    if (bio.length > 160) return fail(res, 400, 'Bio 160 character er beshi hobe na');
  }
  if (req.body.avatar !== undefined) {
    if (req.body.avatar === null) {
      avatar = null;
    } else {
      const a = String(req.body.avatar);
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(a) || a.length > AVATAR_MAX_CHARS) {
        return fail(res, 400, 'Avatar valid image hote hobe (max 300KB)');
      }
      avatar = a;
    }
  }

  db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar = ? WHERE id = ?').run(displayName, bio, avatar, u.id);
  const out = toUser(getUserRow(u.id));
  io.emit('user:updated', out);
  res.json({ user: out });
});

// ---------- users ----------
app.get('/api/users', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 50);
  const rows = q
    ? db
        .prepare(
          `SELECT * FROM users WHERE id <> ? AND (username LIKE ? OR lower(display_name) LIKE ?)
           ORDER BY display_name COLLATE NOCASE LIMIT 20`
        )
        .all(req.user.id, `%${q}%`, `%${q}%`)
    : db.prepare('SELECT * FROM users WHERE id <> ? ORDER BY created_at DESC LIMIT 20').all(req.user.id);
  res.json({ users: rows.map(toUser) });
});

app.get('/api/users/:id', requireAuth, (req, res) => {
  const row = getUserRow(Number(req.params.id));
  if (!row) return fail(res, 404, 'User paoa jay ni');
  res.json({ user: toUser(row) });
});

// ---------- conversations ----------
app.get('/api/conversations', requireAuth, (req, res) => {
  res.json({ conversations: listConversations(req.user.id) });
});

app.post('/api/conversations', requireAuth, (req, res) => {
  const type = req.body.type;

  if (type === 'direct') {
    const otherId = Number(req.body.userId);
    if (!otherId || otherId === req.user.id) return fail(res, 400, 'Valid user select koro');
    if (!getUserRow(otherId)) return fail(res, 404, 'User paoa jay ni');

    const existing = db
      .prepare(
        `SELECT c.id FROM conversations c
         JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
         JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
         WHERE c.type = 'direct' LIMIT 1`
      )
      .get(req.user.id, otherId);
    if (existing) {
      return res.json({ conversation: convoForUser(existing.id, req.user.id), created: false });
    }
    const cid = createConversation('direct', null, req.user.id, [req.user.id, otherId]);
    return res.json({ conversation: convoForUser(cid, req.user.id), created: true });
  }

  if (type === 'group') {
    const name = String(req.body.name || '').trim();
    if (!name || name.length > 50) return fail(res, 400, 'Group naam 1-50 character hote hobe');
    const ids = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(Number).filter(Boolean) : [];
    const members = [...new Set([req.user.id, ...ids])].filter((id) => getUserRow(id));
    if (members.length < 2) return fail(res, 400, 'Antot 1 jon member select koro');
    if (members.length > 50) return fail(res, 400, 'Ekta group e max 50 jon');
    const cid = createConversation('group', name, req.user.id, members);
    return res.json({ conversation: convoForUser(cid, req.user.id), created: true });
  }

  fail(res, 400, 'Invalid conversation type');
});

// upload an image or voice message (base64 data URL) -> returns public file URL
app.post('/api/uploads', requireAuth, (req, res) => {
  const m = /^data:([\w\/+.-]+)(?:;[\w=.,-]+)*;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.data || ''));
  if (!m || !UPLOAD_TYPES[m[1]]) return fail(res, 400, 'Ei file type support kore na');
  const buf = Buffer.from(m[2], 'base64');
  const limit = m[1].startsWith('audio/') ? AUDIO_MAX_BYTES : IMAGE_MAX_BYTES;
  if (buf.length > limit) return fail(res, 413, m[1].startsWith('audio/') ? 'Voice 10MB er beshi hobe na' : 'Image 5MB er beshi hobe na');
  const name = crypto.randomBytes(16).toString('hex') + '.' + UPLOAD_TYPES[m[1]];
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  res.json({ url: '/uploads/' + name });
});

app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
  const cid = Number(req.params.id);
  if (!isMember(cid, req.user.id)) return fail(res, 403, 'Ei conversation e tumi nai');

  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const rows = db
    .prepare(`${MSG_SELECT} WHERE m.conversation_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`)
    .all(cid, before, limit + 1);
  const hasMore = rows.length > limit;
  const messages = rows.slice(0, limit).reverse().map(toMessage);
  res.json({ messages, hasMore });
});

app.post('/api/conversations/:id/messages', requireAuth, (req, res) => {
  const cid = Number(req.params.id);
  if (!isMember(cid, req.user.id)) return fail(res, 403, 'Ei conversation e tumi nai');

  const kind = req.body.kind || 'text';
  if (!['text', 'image', 'audio'].includes(kind)) return fail(res, 400, 'Invalid message type');

  const body = String(req.body.body ?? '').trim();
  if (body.length > 4000) return fail(res, 400, 'Message 4000 character er beshi hobe na');

  let attachment = null;
  let duration = null;
  if (kind === 'text') {
    if (!body) return fail(res, 400, 'Message khali rakha jabe na');
  } else {
    attachment = String(req.body.attachment || '');
    if (!ATTACH_RE.test(attachment)) return fail(res, 400, 'Attachment invalid');
    if (kind === 'image' && !/\.(jpg|png|webp|gif)$/.test(attachment)) return fail(res, 400, 'Image file lagbe');
    if (kind === 'audio') {
      if (!/\.(webm|ogg|m4a|mp3)$/.test(attachment)) return fail(res, 400, 'Audio file lagbe');
      duration = Math.min(Math.max(Math.round(Number(req.body.duration) || 0), 0), 3600);
    }
  }
  if (!rateOk(req.user.id)) return fail(res, 429, 'Ektu dhire dhire pathao (10 second e onek message)');

  const r = db
    .prepare('INSERT INTO messages (conversation_id, sender_id, body, kind, attachment, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(cid, req.user.id, body, kind, attachment, duration, now());
  const out = toMessage(db.prepare(`${MSG_SELECT} WHERE m.id = ?`).get(Number(r.lastInsertRowid)));
  io.to(`conv:${cid}`).emit('message:new', out);
  res.json(out);
});

app.post('/api/conversations/:id/read', requireAuth, (req, res) => {
  const cid = Number(req.params.id);
  if (!isMember(cid, req.user.id)) return fail(res, 403, 'Ei conversation e tumi nai');
  const mid = Number(req.body.messageId) || 0;
  db.prepare(
    'UPDATE conversation_members SET last_read_id = MAX(last_read_id, ?) WHERE conversation_id = ? AND user_id = ?'
  ).run(mid, cid, req.user.id);
  res.json({ ok: true });
});

app.delete('/api/messages/:id', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(req.params.id));
  if (!m) return fail(res, 404, 'Message paoa jay ni');
  if (m.sender_id !== req.user.id) return fail(res, 403, 'Shudhu nijer message delete korte parba');
  db.prepare("UPDATE messages SET deleted = 1, body = '', attachment = NULL WHERE id = ?").run(m.id);
  if (m.attachment && ATTACH_RE.test(m.attachment)) {
    fs.unlink(path.join(UPLOAD_DIR, path.basename(m.attachment)), () => {});
  }
  io.to(`conv:${m.conversation_id}`).emit('message:deleted', { id: m.id, conversationId: m.conversation_id });
  res.json({ ok: true });
});

// ---------- fallbacks & errors ----------
app.use('/api', (req, res) => fail(res, 404, 'Not found'));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return fail(res, 400, 'Invalid JSON');
  if (err.type === 'entity.too.large') return fail(res, 413, 'Data onek boro');
  console.error(err);
  fail(res, 500, 'Server e somossa hoyeche');
});

// ---------- realtime ----------
io.use((socket, next) => {
  const user = userFromToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!user) return next(new Error('unauthorized'));
  socket.data.userId = user.id;
  next();
});

const online = new Map(); // userId -> open socket count
const broadcastPresence = () => io.emit('presence', [...online.keys()]);

io.on('connection', (socket) => {
  const uid = socket.data.userId;
  socket.join(`user:${uid}`);
  db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?')
    .all(uid)
    .forEach((r) => socket.join(`conv:${r.conversation_id}`));

  online.set(uid, (online.get(uid) || 0) + 1);
  broadcastPresence();

  socket.on('typing', (p) => {
    const cid = Number(p && p.conversationId);
    if (!cid || !isMember(cid, uid)) return;
    const u = getUserRow(uid);
    socket.to(`conv:${cid}`).emit('typing', {
      conversationId: cid,
      userId: uid,
      displayName: u.display_name,
      isTyping: !!(p && p.isTyping),
    });
  });

  socket.on('disconnect', () => {
    const c = (online.get(uid) || 1) - 1;
    if (c <= 0) online.delete(uid);
    else online.set(uid, c);
    broadcastPresence();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ER Moto running on http://0.0.0.0:${PORT}`);
});
