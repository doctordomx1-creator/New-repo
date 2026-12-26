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

async function removeAllFiles(uid: string) {
  let removed = 0;
  for (let guard = 0; guard < 200; guard++) {
    const items = await call(`/storage/v1/object/list/${BUCKET}`, {
      method: "POST", body: JSON.stringify({ prefix: uid, limit: 1000, offset: 0 }),
    });
    const names = (items || []).filter((i: any) => i && i.name && i.id).map((i: any) => `${uid}/${i.name}`);
    if (!names.length) break;
    await call(`/storage/v1/object/${BUCKET}`, { method: "DELETE", body: JSON.stringify({ prefixes: names }) });
    removed += names.length;
  }
  return removed;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Login lagbe" }, 401);
  let adminId: string;
  try {
    const me = await call("/auth/v1/user", {}, { apikey: SERVICE_KEY, authorization: `Bearer ${token}` });
    adminId = me.id;
  } catch { return json({ error: "Login lagbe" }, 401); }

  const isAdmin = await call("/rest/v1/rpc/is_admin", { method: "POST", body: JSON.stringify({ uid: adminId }) });
  if (isAdmin !== true) return json({ error: "Admin nai" }, 403);

  const log = (action: string, target: string) => call("/rest/v1/admin_log", {
    method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ admin_id: adminId, action, target }),
  }).catch(() => {});

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const action = String(body.action || "");
  const uid = String(body.user_id || "");
  if (uid && !/^[0-9a-f-]{36}$/i.test(uid)) return json({ error: "Bad user id" }, 400);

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
      if (!uid) return json({ error: "user_id lagbe" }, 400);
      if (uid === adminId) return json({ error: "Nijeke block kora jabe na" }, 400);
      await call(`/auth/v1/admin/users/${uid}`, {
        method: "PUT", body: JSON.stringify({ ban_duration: action === "ban" ? "876000h" : "none" }),
      });
      await log(action, uid);
      return json({ ok: true });
    }

    if (action === "delete") {
      if (!uid) return json({ error: "user_id lagbe" }, 400);
      if (uid === adminId) return json({ error: "Nijeke delete kora jabe na" }, 400);
      const prof = await call(`/rest/v1/profiles?select=username&id=eq.${uid}`);
      const username = prof && prof[0] ? prof[0].username : null;
      if (!username) return json({ error: "User paoa jay ni" }, 404);
      if (String(body.confirm || "").toLowerCase() !== username) {
        return json({ error: "Confirm username mile nai" }, 400);
      }
      const files = await removeAllFiles(uid);
      // deleting the auth user cascades to profiles, keys, memberships, messages and reactions
      await call(`/auth/v1/admin/users/${uid}`, { method: "DELETE" });
      await log("delete", `${username} (${uid}), files removed: ${files}`);
      return json({ ok: true, files });
    }

    if (action === "log") {
      const rows = await call("/rest/v1/admin_log?select=action,target,created_at&order=created_at.desc&limit=100");
      return json({ log: rows || [] });
    }

    return json({ error: "Ei action ta jane na" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || "Server error" }, 500);
  }
});
