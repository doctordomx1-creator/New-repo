// ER Moto admin API. Every request is checked: the caller must be logged in AND listed in public.admins.
// Admins can see account metadata and counts. They cannot read message or media content (it is encrypted in the browser).
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUCKET = "chat-media";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

const svc = { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json" };

async function call(path: string, init: RequestInit = {}, headers: Record<string, string> = svc) {
  const res = await fetch(`${SUPABASE_URL}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> || {}) } });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error((data && (data.msg || data.message || data.error_description || data.error)) || `HTTP ${res.status}`);
  return data;
}

// Lists the files directly under a folder (the folder name is the user's ER ID).
async function listFolder(prefix: string): Promise<any[]> {
  return (await call(`/storage/v1/object/list/${BUCKET}`, {
    method: "POST", body: JSON.stringify({ prefix, limit: 1000, offset: 0 }),
  })) || [];
}

// Removes every file under uid/. Accepts names with or without the folder prefix.
// Throws if anything is left behind, so the account is never deleted while its files still exist.
async function removeAllFiles(uid: string) {
  let removed = 0;
  for (let guard = 0; guard < 500; guard++) {
    const items = await listFolder(uid);
    const paths = items
      .filter((i: any) => i && i.name && i.id)
      .map((i: any) => (i.name.startsWith(uid + "/") ? i.name : `${uid}/${i.name}`));
    if (!paths.length) break;
    await call(`/storage/v1/object/${BUCKET}`, { method: "DELETE", body: JSON.stringify({ prefixes: paths }) });
    removed += paths.length;
  }
  const left = (await listFolder(uid)).filter((i: any) => i && i.id);
  if (left.length) throw new Error(`Could not remove ${left.length} uploaded file(s). Nothing was deleted; try again.`);
  return removed;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Please sign in again." }, 401);
  let adminId: string;
  try {
    const me = await call("/auth/v1/user", {}, { apikey: SERVICE_KEY, authorization: `Bearer ${token}` });
    adminId = me.id;
  } catch { return json({ error: "Please sign in again." }, 401); }

  const isAdmin = await call("/rest/v1/rpc/is_admin", { method: "POST", body: JSON.stringify({ uid: adminId }) });
  if (isAdmin !== true) return json({ error: "This account is not an admin." }, 403);

  const log = (action: string, target: string) => call("/rest/v1/admin_log", {
    method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ admin_id: adminId, action, target }),
  }).catch(() => {});

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const action = String(body.action || "");
  const uid = String(body.user_id || "");
  if (uid && !/^[0-9a-f-]{36}$/i.test(uid)) return json({ error: "Invalid user ID." }, 400);

  try {
    if (action === "list") {
      const [profiles, authList, stats] = await Promise.all([
        call("/rest/v1/profiles?select=id,username,display_name,created_at&order=created_at.desc"),
        call("/auth/v1/admin/users?per_page=1000"),
        // stats use the admin's own token, so the SQL check (is_admin) passes
        call("/rest/v1/rpc/admin_user_stats", { method: "POST", body: "{}" }, { apikey: SERVICE_KEY, authorization: `Bearer ${token}`, "content-type": "application/json" }),
      ]);
      const authById = new Map((authList.users || []).map((u: any) => [u.id, u]));
      const statById = new Map((stats || []).map((s: any) => [s.user_id, s]));
      const now = Date.now();
      const users = (profiles || []).map((p: any) => {
        const a: any = authById.get(p.id) || {};
        const s: any = statById.get(p.id) || {};
        const banned = !!a.banned_until && Date.parse(a.banned_until) > now;
        return {
          id: p.id, username: p.username, displayName: p.display_name, createdAt: p.created_at,
          lastSignIn: a.last_sign_in_at || null, banned, isAdmin: false,
          chats: Number(s.chats || 0), messages: Number(s.messages || 0),
        };
      });
      const adminRows = await call("/rest/v1/admins?select=user_id");
      const adminSet = new Set((adminRows || []).map((r: any) => r.user_id));
      users.forEach((u: any) => { u.isAdmin = adminSet.has(u.id); });
      return json({
        users,
        totals: {
          users: users.length,
          banned: users.filter((u: any) => u.banned).length,
          messages: users.reduce((n: number, u: any) => n + u.messages, 0),
        },
        me: adminId,
      });
    }

    if (action === "ban" || action === "unban") {
      if (!uid) return json({ error: "Missing user id." }, 400);
      if (uid === adminId) return json({ error: "You cannot block your own account." }, 400);
      await call(`/auth/v1/admin/users/${uid}`, {
        method: "PUT", body: JSON.stringify({ ban_duration: action === "ban" ? "876000h" : "none" }),
      });
      await log(action, uid);
      return json({ ok: true });
    }

    if (action === "delete") {
      if (!uid) return json({ error: "Missing user id." }, 400);
      if (uid === adminId) return json({ error: "You cannot delete your own account here." }, 400);
      const prof = await call(`/rest/v1/profiles?select=username&id=eq.${uid}`);
      const username = prof && prof[0] ? prof[0].username : null;
      if (!username) return json({ error: "User not found." }, 404);
      if (String(body.confirm || "").toLowerCase() !== username) {
        return json({ error: "The username you typed does not match. Nothing was deleted." }, 400);
      }
      const files = await removeAllFiles(uid);
      // deleting the auth user cascades to profiles, keys, memberships, messages and reactions
      await call(`/auth/v1/admin/users/${uid}`, { method: "DELETE" });
      await log("delete", `${username} (${uid}), files removed: ${files}`);
      return json({ ok: true, files });
    }

    if (action === "detail") {
      if (!uid) return json({ error: "Missing user id." }, 400);
      const prof = await call(`/rest/v1/profiles?select=id,username,display_name,bio,created_at,pubkey&id=eq.${uid}`);
      const p = prof && prof[0];
      if (!p) return json({ error: "User not found." }, 404);
      const authUser: any = await call(`/auth/v1/admin/users/${uid}`);
      const keys = await call(`/rest/v1/user_keys?select=rec_enc&user_id=eq.${uid}`);
      const memberships = await call(`/rest/v1/conversation_members?select=conversation_id,last_read_at,conversations(type,created_at)&user_id=eq.${uid}`);
      const convoIds = (memberships || []).map((m: any) => m.conversation_id);
      const others = convoIds.length
        ? await call(`/rest/v1/conversation_members?select=conversation_id,user_id,profiles(username,display_name)&conversation_id=in.(${convoIds.join(",")})`)
        : [];
      const counts = new Map<string, number>();
      (others || []).forEach((r: any) => counts.set(r.conversation_id, (counts.get(r.conversation_id) || 0) + 1));
      const chats = (memberships || []).map((m: any) => {
        const peers = (others || []).filter((r: any) => r.conversation_id === m.conversation_id && r.user_id !== uid)
          .map((r: any) => (r.profiles && r.profiles.username) || "?");
        return {
          id: m.conversation_id,
          type: m.conversations ? m.conversations.type : "?",
          createdAt: m.conversations ? m.conversations.created_at : null,
          members: counts.get(m.conversation_id) || 0,
          peers,
          lastRead: m.last_read_at || null,
        };
      });
      const msgs = await call(`/rest/v1/messages?select=kind,created_at,deleted,attachment_path&sender_id=eq.${uid}&order=created_at.desc&limit=5000`);
      const byKind: Record<string, number> = {};
      let deleted = 0;
      let mediaFiles = 0;
      for (const m of msgs || []) {
        byKind[m.kind] = (byKind[m.kind] || 0) + 1;
        if (m.deleted) deleted++;
        if (m.attachment_path) mediaFiles++;
      }
      const storage = await call(`/storage/v1/object/list/${BUCKET}`, {
        method: "POST", body: JSON.stringify({ prefix: uid, limit: 1000, offset: 0 }),
      }).catch(() => []);
      let bytes = 0;
      for (const f of storage || []) bytes += Number(f && f.metadata && f.metadata.size) || 0;
      const blocksOut = await call(`/rest/v1/blocks?select=blocked&blocker=eq.${uid}`);
      const blocksIn = await call(`/rest/v1/blocks?select=blocker&blocked=eq.${uid}`);
      const push = await call(`/rest/v1/push_subscriptions?select=endpoint&user_id=eq.${uid}`);
      const banned = !!authUser.banned_until && Date.parse(authUser.banned_until) > Date.now();
      await log("view", p.username + " (" + uid + ")");
      return json({
        profile: {
          id: p.id, username: p.username, displayName: p.display_name, bio: p.bio || "",
          createdAt: p.created_at, email: authUser.email || null,
          lastSignIn: authUser.last_sign_in_at || null, emailConfirmed: !!authUser.email_confirmed_at,
          banned, bannedUntil: banned ? authUser.banned_until : null,
          encryptionKey: !!p.pubkey, recoveryKey: !!(keys && keys[0] && keys[0].rec_enc),
          isAdmin: await call(`/rest/v1/admins?select=user_id&user_id=eq.${uid}`).then((r: any) => (r || []).length > 0),
        },
        activity: {
          messages: (msgs || []).length, messagesCapped: (msgs || []).length >= 5000,
          byKind, deleted, mediaFiles,
          pushDevices: (push || []).length,
        },
        storage: { files: (storage || []).length, bytes },
        blocks: { blocked: (blocksOut || []).length, blockedBy: (blocksIn || []).length },
        chats,
      });
    }

    if (action === "purge_orphans") {
      // Deletes uploaded files whose owner no longer exists (no profile, no auth user).
      if (String(body.confirm || "") !== "DELETE ORPHANS") return json({ error: "Type DELETE ORPHANS to confirm." }, 400);
      const folders = (await listFolder("")).filter((f: any) => f && f.name && !f.id && /^[0-9a-f-]{36}$/i.test(f.name));
      const profs = await call("/rest/v1/profiles?select=id");
      const known = new Set((profs || []).map((r: any) => r.id));
      let folderCount = 0;
      let fileCount = 0;
      for (const f of folders) {
        if (known.has(f.name)) continue;
        const authOne = await call(`/auth/v1/admin/users/${f.name}`).catch(() => null);
        if (authOne && authOne.id) continue;
        fileCount += await removeAllFiles(f.name);
        folderCount++;
      }
      await log("purge_orphans", `${folderCount} folder(s), ${fileCount} file(s)`);
      return json({ ok: true, folders: folderCount, files: fileCount });
    }

    if (action === "log") {
      const rows = await call("/rest/v1/admin_log?select=action,target,created_at&order=created_at.desc&limit=100");
      return json({ log: rows || [] });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || "Server error" }, 500);
  }
});
