// ER Moto: a user deletes their own account. The caller must be logged in and must type their username to confirm.
// Removes the uploaded files under the user's folder first, then the auth user (cascades to profile, chats, messages).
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
  if (!token) return json({ error: "Please sign in again." }, 401);
  let uid: string;
  try {
    const me = await call("/auth/v1/user", {}, { apikey: SERVICE_KEY, authorization: `Bearer ${token}` });
    uid = me.id;
  } catch { return json({ error: "Please sign in again." }, 401); }

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }

  try {
    const prof = await call(`/rest/v1/profiles?select=username&id=eq.${uid}`);
    const username = prof && prof[0] ? prof[0].username : null;
    if (!username) return json({ error: "Account not found." }, 404);
    if (String(body.confirm || "").trim().toLowerCase() !== username) {
      return json({ error: "The username you typed does not match. Nothing was deleted." }, 400);
    }
    const files = await removeAllFiles(uid);
    await call(`/auth/v1/admin/users/${uid}`, { method: "DELETE" });
    return json({ ok: true, files });
  } catch (e) {
    return json({ error: (e as Error).message || "Server error" }, 500);
  }
});
