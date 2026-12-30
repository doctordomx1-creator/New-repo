// ER Moto end-to-end encryption helpers.
// Everything here runs in the browser. The server only ever stores ciphertext.
//
// Keys:
//  - Identity key (ECDH P-256): one per user. Public half lives in profiles.pubkey.
//    Private half is encrypted with a key derived from the user's PIN (PBKDF2) and stored in user_keys.
//  - Chat key (AES-GCM 256): one per conversation. Each member gets a copy wrapped to their public key.
//  - Media key (AES-GCM 256): one per uploaded file. Stored inside the encrypted message payload.
(() => {
  'use strict';

  const subtle = crypto.subtle;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const PBKDF2_ITERATIONS = 600000; // OWASP 2023 minimum for PBKDF2-SHA256
  const PREFIX = 'e1:';            // legacy: plain AES-GCM
  const PREFIX_Z = 'e2:';          // current: deflate, then AES-GCM (saves space on text)
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
  const T = (key, vars) => (window.ERi18n ? window.ERi18n.t(key, vars) : key);

  /* ---------- bytes <-> base64 ---------- */
  function b64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function unb64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function concat(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }
  const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
  const isSealed = (s) => typeof s === 'string' && (s.startsWith(PREFIX) || s.startsWith('e2:'));

  /* ---------- PIN -> key ---------- */
  async function derivePinKey(pin, salt) {
    const base = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  /* ---------- identity ---------- */
  // Creates a new identity. Returns the public key and the PIN-protected private key for the server,
  // plus a non-extractable private CryptoKey for local use.
  async function createIdentity(pin) {
    const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
    const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
    const spki = new Uint8Array(await subtle.exportKey('spki', pair.publicKey));
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const wrapKey = await derivePinKey(pin, salt);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, pkcs8));
    const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits']);
    pkcs8.fill(0);
    return {
      pubkey: b64(spki),
      encPrivkey: b64(concat(iv, ct)),
      pinSalt: b64(salt),
      privateKey,
    };
  }

  // Restores the private key on a new device. Wrong PIN throws 'PIN bhul'.
  async function restoreIdentity(pin, encPrivkey, pinSalt) {
    const data = unb64(encPrivkey);
    const iv = data.slice(0, 12);
    const ct = data.slice(12);
    const wrapKey = await derivePinKey(pin, unb64(pinSalt));
    let pkcs8;
    try {
      pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv }, wrapKey, ct);
    } catch {
      throw new Error(T('PIN bhul. Abar chesta koro.'));
    }
    return subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits']);
  }

  /* ---------- re-wrapping the private key (passphrase change, recovery key) ---------- */
  // Returns the PKCS#8 private key bytes, unwrapped with the given secret. Wrong secret throws.
  async function unwrapPkcs8(secret, encPrivkey, saltB64) {
    const data = unb64(encPrivkey);
    const wrapKey = await derivePinKey(secret, unb64(saltB64));
    try {
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, wrapKey, data.slice(12)));
    } catch {
      throw new Error(T('Passphrase bhul. Abar chesta koro.'));
    }
  }

  // Wraps PKCS#8 bytes with a secret. Returns the stored encrypted blob and its salt.
  async function wrapPkcs8(secret, pkcs8) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const wrapKey = await derivePinKey(secret, salt);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, pkcs8));
    return { enc: b64(concat(iv, ct)), salt: b64(salt) };
  }

  async function importPkcs8(pkcs8) {
    return subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits']);
  }

  // Recovery phrase: 24 characters from a 32-letter alphabet (about 120 bits), shown once to the user.
  function newRecoveryPhrase() {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // 32 symbols: 256 % 32 === 0, no bias
    const bytes = randomBytes(24);
    let s = '';
    for (const x of bytes) s += alphabet[x % alphabet.length];
    return s.match(/.{1,6}/g).join('-');
  }

  /* ---------- chat key wrapping ---------- */
  async function ecdhWrapKey(privateKey, publicKey) {
    const bits = await subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
    const hkdfKey = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('er-moto-chat-key-v1') },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  async function newChatKey() {
    return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  }

  // Wraps a chat key so only the holder of recipientPubkey can open it.
  async function wrapChatKey(chatKey, recipientPubkeyB64) {
    const recipient = await subtle.importKey('spki', unb64(recipientPubkeyB64), ECDH, false, []);
    const eph = await subtle.generateKey(ECDH, false, ['deriveBits']);
    const wk = await ecdhWrapKey(eph.privateKey, recipient);
    const raw = new Uint8Array(await subtle.exportKey('raw', chatKey));
    const iv = randomBytes(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, wk, raw));
    const epk = new Uint8Array(await subtle.exportKey('spki', eph.publicKey));
    return JSON.stringify({ v: 1, epk: b64(epk), iv: b64(iv), ct: b64(ct) });
  }

  // Opens a wrapped chat key with my private identity key.
  async function unwrapChatKey(wrapStr, myPrivateKey) {
    const w = JSON.parse(wrapStr);
    const epk = await subtle.importKey('spki', unb64(w.epk), ECDH, false, []);
    const wk = await ecdhWrapKey(myPrivateKey, epk);
    const raw = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv) }, wk, unb64(w.ct));
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  /* ---------- compression (before encryption) ---------- */
  // Old WebViews (Android 4-7) have no CompressionStream; use the bundled pure-JS fflate (raw deflate, same bytes).
  const hasStreams = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  async function deflate(bytes) {
    if (!hasStreams) return window.fflate.deflateSync(bytes, { level: 6 });
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
  }
  async function inflate(bytes) {
    if (!hasStreams) return window.fflate.inflateSync(bytes);
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }

  /* ---------- message payloads ---------- */
  // aad binds the ciphertext to its conversation, so it cannot be moved to another chat.
  // Plaintext is deflated first, so text messages take less storage.
  async function sealJSON(chatKey, obj, aad) {
    const iv = randomBytes(12);
    const z = await deflate(enc.encode(JSON.stringify(obj)));
    const ct = new Uint8Array(await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      chatKey,
      z,
    ));
    return PREFIX_Z + b64(concat(iv, ct));
  }

  // Returns the object, or null when the stored value is legacy plaintext (not sealed).
  async function openJSON(chatKey, str, aad) {
    if (!isSealed(str)) return null;
    const compressed = str.startsWith(PREFIX_Z);
    const data = unb64(str.slice(PREFIX.length)); // both prefixes are 3 chars
    const pt = new Uint8Array(await subtle.decrypt(
      { name: 'AES-GCM', iv: data.slice(0, 12), additionalData: enc.encode(aad) },
      chatKey,
      data.slice(12),
    ));
    return JSON.parse(dec.decode(compressed ? await inflate(pt) : pt));
  }

  /* ---------- media files ---------- */
  // Encrypts file bytes with a fresh key. Returns the cipher bytes and the key/iv to store in the payload.
  async function sealFile(bytes) {
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const iv = randomBytes(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const jwk = await subtle.exportKey('jwk', key);
    return { data: ct, key: jwk, iv: b64(iv) };
  }

  async function openFile(cipherBuf, jwk, ivB64) {
    const key = await subtle.importKey('jwk', jwk, { name: 'AES-GCM' }, false, ['decrypt']);
    return subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, key, cipherBuf);
  }

  /* ---------- local (on-device) storage ---------- */
  // Everything stored here is either a non-extractable CryptoKey or ciphertext.
  const STORES = ['identity', 'chatkeys', 'msgcache'];
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('ermoto-local', 1);
        req.onupgradeneeded = () => {
          STORES.forEach((s) => { if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { dbPromise = null; reject(req.error); };
      });
    }
    return dbPromise;
  }
  async function run(store, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      let out;
      if (req) req.onsuccess = () => { out = req.result; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  const local = {
    get: (s, k) => run(s, 'readonly', (st) => st.get(k)),
    set: (s, k, v) => run(s, 'readwrite', (st) => st.put(v, k)),
    del: (s, k) => run(s, 'readwrite', (st) => st.delete(k)),
    // Logout / delete: wipe everything kept on this device.
    async clearAll() {
      for (const s of STORES) await run(s, 'readwrite', (st) => st.clear());
    },
  };

  window.ERCrypto = {
    b64, unb64, isSealed,
    createIdentity, restoreIdentity,
    newChatKey, wrapChatKey, unwrapChatKey,
    sealJSON, openJSON,
    sealFile, openFile,
    unwrapPkcs8, wrapPkcs8, importPkcs8, newRecoveryPhrase,
    local,
  };
})();
