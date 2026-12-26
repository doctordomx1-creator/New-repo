// ER Moto push sender.
// POST { cid, kind: "message" | "call" } with the user's JWT.
// Sends to the other members of the chat:
//   - Android app: FCM HTTP v1 (needs secret FCM_SERVICE_ACCOUNT = Firebase service account JSON)
//   - Browser: Web Push (needs VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT)
// The push carries NO message text, no sender name: only "New message" / "Incoming call".

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") || "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") || "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@ermoto.app";
const FCM_SA_RAW = Deno.env.get("FCM_SERVICE_ACCOUNT") || "";

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof buf === "string" ? enc.encode(buf) : buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s: string) => {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
};

// ---------- Web Push (browser) ----------
async function vapidKey() {
  const pub = fromB64url(VAPID_PUBLIC);
  return crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256", d: VAPID_PRIVATE,
    x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true,
  }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}
async function vapidAuth(endpoint: string, key: CryptoKey) {
  const aud = new URL(endpoint).origin;
  const head = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const body = b64url(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64url(sig)}, k=${VAPID_PUBLIC}`;
}

// ---------- FCM HTTP v1 (Android) ----------
type Sa = { project_id: string; client_email: string; private_key: string };
let fcmCache: { token: string; exp: number } | null = null;
async function fcmAccessToken(sa: Sa): Promise<string> {
  if (fcmCache && fcmCache.exp > Date.now() + 60000) return fcmCache.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", fromB64url(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${b64url(sig)}` }),
  });
  const j = await res.json();
  if (!res.ok || !j.access_token) throw new Error("FCM auth failed");
  fcmCache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

function fcmMessage(token: string, kind: string, cid: string) {
  const isCall = kind === "call";
  return {
    message: {
      token,
      // notification payload: Android shows it in the tray even when the app is closed
      notification: isCall
        ? { title: "Incoming call", body: "Open ER Moto to answer" }
        : { title: "ER Moto", body: "New message" },
      data: { kind, cid },
      android: isCall
        ? { priority: "HIGH", ttl: "45s", notification: { channel_id: "calls", sound: "default", notification_priority: "PRIORITY_MAX", default_vibrate_timings: true } }
        : { priority: "HIGH", ttl: "3600s", notification: { channel_id: "messages", sound: "default", default_vibrate_timings: true } },
    },
  };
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
  let kind = "message";
  try {
    const j = await req.json();
    cid = String(j.cid || "");
    if (j.kind === "call") kind = "call";
  } catch { /* handled below */ }
  if (!/^[0-9a-f-]{36}$/i.test(cid)) return new Response("Bad chat id", { status: 400 });

  const members = await (await rest(`conversation_members?select=user_id&conversation_id=eq.${cid}`)).json();
  if (!Array.isArray(members) || !members.some((m) => m.user_id === me)) {
    return new Response("Forbidden", { status: 403 });
  }
  const others = members.map((m) => m.user_id).filter((u) => u !== me);
  if (!others.length) return Response.json({ sent: 0 });
  const ids = others.join(",");

  // ---- Android (FCM) ----
  let fcmSent = 0;
  const deadTokens: string[] = [];
  if (FCM_SA_RAW) {
    try {
      const sa: Sa = JSON.parse(FCM_SA_RAW);
      const devices = await (await rest(`device_tokens?select=token&user_id=in.(${ids})`)).json();
      if (Array.isArray(devices) && devices.length) {
        const access = await fcmAccessToken(sa);
        await Promise.all(devices.map(async (d: { token: string }) => {
          try {
            const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
              method: "POST",
              headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
              body: JSON.stringify(fcmMessage(d.token, kind, cid)),
            });
            if (res.ok) fcmSent++;
            else if (res.status === 404 || res.status === 400) {
              const txt = await res.text();
              if (/UNREGISTERED|INVALID_ARGUMENT|NOT_FOUND/.test(txt)) deadTokens.push(d.token);
            }
          } catch { /* keep going */ }
        }));
      }
    } catch { /* FCM misconfigured: web push still runs */ }
  }
  if (deadTokens.length) {
    await rest(`device_tokens?token=in.(${deadTokens.map((t) => `"${t}"`).join(",")})`, { method: "DELETE" }).catch(() => {});
  }

  // ---- Browser (Web Push) ----
  let webSent = 0;
  if (VAPID_PUBLIC && VAPID_PRIVATE) {
    const subs = await (await rest(`push_subscriptions?select=endpoint&user_id=in.(${ids})`)).json();
    if (Array.isArray(subs) && subs.length) {
      const key = await vapidKey();
      const dead: string[] = [];
      await Promise.all(subs.map(async (s: { endpoint: string }) => {
        try {
          const res = await fetch(s.endpoint, {
            method: "POST",
            headers: { authorization: await vapidAuth(s.endpoint, key), ttl: "3600", urgency: kind === "call" ? "high" : "normal", "content-length": "0" },
          });
          if (res.status === 404 || res.status === 410) dead.push(s.endpoint);
          else if (res.ok) webSent++;
        } catch { /* one bad endpoint must not stop the rest */ }
      }));
      if (dead.length) {
        await rest(`push_subscriptions?endpoint=in.(${dead.map((e) => `"${e.replace(/"/g, "")}"`).join(",")})`, { method: "DELETE" }).catch(() => {});
      }
    }
  }

  return Response.json({ sent: fcmSent + webSent, android: fcmSent, web: webSent });
});
