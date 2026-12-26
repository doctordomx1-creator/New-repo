// ER Moto: sends an empty Web Push ("someone sent a message") to the other members of a chat.
// The server never sees message text: the push carries no payload, the browser shows a generic notice.
// Needs secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (base64url, P-256), VAPID_SUBJECT (mailto:...).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@ermoto.app";

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s: string) => {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
};

async function vapidKey() {
  const pub = fromB64url(VAPID_PUBLIC);
  return crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256", d: VAPID_PRIVATE,
    x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true,
  }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

async function vapidAuth(endpoint: string, key: CryptoKey) {
  const aud = new URL(endpoint).origin;
  const head = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64url(enc.encode(JSON.stringify({
    aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT,
  })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64url(sig)}, k=${VAPID_PUBLIC}`;
}

const rest = (path: string, init: RequestInit = {}) => fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
  ...init,
  headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) },
});

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const who = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_KEY, authorization: `Bearer ${token}` } });
  if (!who.ok) return new Response("Login lagbe", { status: 401 });
  const me = (await who.json()).id as string;

  let cid = "";
  try { cid = String((await req.json()).cid || ""); } catch { /* handled below */ }
  if (!/^[0-9a-f-]{36}$/i.test(cid)) return new Response("Bad chat id", { status: 400 });

  const members = await (await rest(`conversation_members?select=user_id&conversation_id=eq.${cid}`)).json();
  if (!Array.isArray(members) || !members.some((m) => m.user_id === me)) {
    return new Response("Forbidden", { status: 403 });
  }
  const others = members.map((m) => m.user_id).filter((u) => u !== me);
  if (!others.length) return Response.json({ sent: 0 });

  const subs = await (await rest(`push_subscriptions?select=endpoint&user_id=in.(${others.join(",")})`)).json();
  if (!Array.isArray(subs) || !subs.length) return Response.json({ sent: 0 });

  const key = await vapidKey();
  let sent = 0;
  const dead: string[] = [];
  await Promise.all(subs.map(async (s: { endpoint: string }) => {
    try {
      const res = await fetch(s.endpoint, {
        method: "POST",
        headers: { authorization: await vapidAuth(s.endpoint, key), ttl: "3600", urgency: "normal", "content-length": "0" },
      });
      if (res.status === 404 || res.status === 410) dead.push(s.endpoint);
      else if (res.ok) sent++;
    } catch { /* one bad endpoint must not stop the rest */ }
  }));
  if (dead.length) {
    await rest(`push_subscriptions?endpoint=in.(${dead.map((d) => `"${d.replace(/"/g, "")}"`).join(",")})`, { method: "DELETE" });
  }
  return Response.json({ sent });
});
