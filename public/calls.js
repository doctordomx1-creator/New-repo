// ER Moto 1-to-1 audio/video calls (WebRTC).
// Media flows peer-to-peer and is encrypted by WebRTC (DTLS-SRTP).
// Signalling (offer, answer, ICE, end) is encrypted with the chat key, so the server cannot read or change it.
window.ERCalls = (() => {
  'use strict';

  const RING_MS = 40000;
  const TAG = 'call';
  let deps = null;
  let cur = null;                 // the active call (or null)
  let inbox = null;               // my realtime channel: calls:<myId>
  const outgoing = new Map();     // peerId -> channel used to send signals to that peer
  let ui = null;

  /* ---------- helpers ---------- */
  const $ = (id) => document.getElementById(id);
  const T = (key, vars) => (deps && deps.t ? deps.t(key, vars) : (window.ERi18n ? window.ERi18n.t(key, vars) : key));
  const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

  function iceServers() {
    const cfg = window.ER_CONFIG || {};
    const list = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
    if (cfg.TURN_URL) list.push({ urls: cfg.TURN_URL, username: cfg.TURN_USERNAME, credential: cfg.TURN_CREDENTIAL });
    return list;
  }

  function friendly(err) {
    const n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return T('Mic/camera permission din (phone Settings e ER Moto er permission on koro)');
    if (n === 'NotFoundError') return T('Mic/camera paoa jay ni');
    return (err && err.message) || T('Call ta shuru hocche na');
  }

  /* ---------- realtime signalling ---------- */
  async function sendTo(peerId, cid, callId, obj) {
    const key = await deps.chatKeyFor(cid);
    if (!key) throw new Error(T('Ei chat er secure key nai'));
    const data = await deps.EC.sealJSON(key, obj, cid);
    // Reuse one channel per peer, but wait for the SAME subscribe promise before sending
    // (sending on a channel that is still joining throws "broadcast before joining").
    let entry = outgoing.get(peerId);
    if (!entry) {
      const ch = deps.sb.channel('calls:' + peerId);
      entry = { ch, ready: null };
      outgoing.set(peerId, entry);
      entry.ready = new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(T('Call server e connect hocche na'))), 8000);
        ch.subscribe((status) => {
          if (status === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            clearTimeout(t);
            if (outgoing.get(peerId) === entry) outgoing.delete(peerId);
            reject(new Error(T('Call server e connect hocche na')));
          }
        });
      });
      entry.ready.catch(() => {});
    }
    await entry.ready;
    const ch = entry.ch;
    await ch.send({
      type: 'broadcast', event: 'signal',
      payload: { from: deps.me().id, cid, call: callId, data },
    });
  }

  const signal = (call, obj) => sendTo(call.peer.id, call.cid, call.id, obj);

  function dropChannel(peerId) {
    const entry = outgoing.get(peerId);
    if (entry) { deps.sb.removeChannel(entry.ch); outgoing.delete(peerId); }
  }

  async function onSignal(p) {
    const me = deps.me();
    if (!me || p.from === me.id) return;
    const key = await deps.chatKeyFor(p.cid);
    if (!key) return;
    let m = null;
    try { m = await deps.EC.openJSON(key, p.data, p.cid); } catch { return; } // forged or wrong chat: ignore
    if (!m) return;

    if (m.t === 'offer') {
      if (cur) return sendTo(p.from, p.cid, p.call, { t: 'busy' }).catch(() => {});
      cur = newCall({ id: p.call, cid: p.cid, peer: { id: p.from, name: deps.nameOf(p.cid, p.from) }, video: !!m.video, role: 'callee' });
      cur.offerSdp = m.sdp;
      showRing();
      cur.ringTimer = setTimeout(() => endCall('missed', true), RING_MS);
      return;
    }
    if (!cur || cur.id !== p.call) return;

    switch (m.t) {
      case 'answer':
        await cur.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
        await flushPending(cur);
        break;
      case 'ice':
        if (cur.pc && cur.pc.remoteDescription) await cur.pc.addIceCandidate(m.c).catch(() => {});
        else cur.pending.push(m.c);
        break;
      case 'decline': endCall('declined', false); break;
      case 'busy': endCall('busy', false); break;
      case 'end': endCall('ended', false); break;
    }
  }

  /* ---------- call state ---------- */
  function newCall({ id, cid, peer, video, role }) {
    return {
      id, cid, peer, video, role,
      pc: null, local: null, remote: null,
      pending: [], connected: false, connectedAt: 0,
      ringTimer: null, timerId: null, accepted: false,
    };
  }

  async function getMedia(video) {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: video ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false,
    });
  }

  function makePc(call) {
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    pc.onicecandidate = (e) => {
      if (e.candidate) signal(call, { t: 'ice', c: e.candidate.toJSON() }).catch(() => {});
    };
    pc.ontrack = (e) => {
      call.remote = e.streams[0] || new MediaStream([e.track]);
      attachRemote(call);
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') onConnected(call);
      else if (s === 'disconnected') setStatus(T('Network slow... abar connect hocche'));
      else if (s === 'failed') endCall('failed', true);
    };
    return pc;
  }

  function addLocal(call) {
    call.local.getTracks().forEach((t) => call.pc.addTrack(t, call.local));
    ui.local.srcObject = call.local;
    ui.local.classList.toggle('hidden', !call.video);
  }

  async function flushPending(call) {
    const list = call.pending.splice(0);
    for (const c of list) await call.pc.addIceCandidate(c).catch(() => {});
  }

  function onConnected(call) {
    if (call.connected || cur !== call) return;
    call.connected = true;
    call.connectedAt = Date.now();
    clearTimeout(call.ringTimer);
    setStatus(T('Connected'));
    call.timerId = setInterval(() => {
      if (cur === call && call.connectedAt) setStatus(fmt((Date.now() - call.connectedAt) / 1000));
    }, 1000);
  }

  /* ---------- public actions ---------- */
  async function start(convo, video) {
    if (cur) return deps.toast(T('Ekta call already cholche'));
    if (!convo || !convo.otherUserId) return deps.toast(T('Shudhu 1-to-1 chat e call kora jay'));
    if (!(await deps.chatKeyFor(convo.id))) return deps.toast(T('Ei chat ta purono (encrypted na). Notun chat shuru koro.'));
    const call = newCall({ id: rnd(), cid: convo.id, peer: { id: convo.otherUserId, name: convo.title }, video, role: 'caller' });
    cur = call;
    showCall(call, T('Calling...'));
    try {
      call.local = await getMedia(video);
      call.pc = makePc(call);
      addLocal(call);
      const offer = await call.pc.createOffer();
      await call.pc.setLocalDescription(offer);
      await signal(call, { t: 'offer', sdp: call.pc.localDescription.sdp, video });
      if (deps.pushCall) deps.pushCall(call.cid); // rings the other phone even if the app is closed
      call.ringTimer = setTimeout(() => endCall('missed', true), RING_MS);
    } catch (e) {
      deps.toast(friendly(e));
      endCall('failed', true);
    }
  }

  async function accept() {
    const call = cur;
    if (!call || call.role !== 'callee' || call.accepted) return;
    call.accepted = true;
    clearTimeout(call.ringTimer);
    showCall(call, T('Connecting...'));
    try {
      call.local = await getMedia(call.video);
      call.pc = makePc(call);
      addLocal(call);
      await call.pc.setRemoteDescription({ type: 'offer', sdp: call.offerSdp });
      await flushPending(call);
      const answer = await call.pc.createAnswer();
      await call.pc.setLocalDescription(answer);
      await signal(call, { t: 'answer', sdp: call.pc.localDescription.sdp });
    } catch (e) {
      deps.toast(friendly(e));
      endCall('failed', true);
    }
  }

  function decline() {
    if (cur && cur.role === 'callee') endCall('declined', true);
  }

  function hangup() {
    if (cur) endCall(cur.connected ? 'ended' : 'cancelled', true);
  }

  // Ends the call on this device. notify=true tells the peer. Caller writes a call log line into the chat.
  async function endCall(reason, notify) {
    const call = cur;
    if (!call) return;
    cur = null;
    clearTimeout(call.ringTimer);
    if (notify) {
      const t = reason === 'declined' ? 'decline' : reason === 'busy' ? 'busy' : 'end';
      await sendTo(call.peer.id, call.cid, call.id, { t }).catch(() => {});
    }
    if (call.role === 'caller') {
      const v = !!call.video;
      let text;
      const d = fmt((Date.now() - call.connectedAt) / 1000);
      if (call.connected) text = T(v ? '📞 Video call · {d}' : '📞 Audio call · {d}', { d });
      else if (reason === 'declined') text = T(v ? '📵 Video call declined' : '📵 Audio call declined');
      else if (reason === 'busy') text = T(v ? '📵 Video call busy' : '📵 Audio call busy');
      else text = T(v ? '📵 Missed video call' : '📵 Missed audio call');
      deps.logCall(call.cid, text).catch(() => {});
    }
    cleanup(call);
    dropChannel(call.peer.id);
  }

  function cleanup(call) {
    clearTimeout(call.ringTimer);
    clearInterval(call.timerId);
    if (call.local) call.local.getTracks().forEach((t) => t.stop());
    if (call.pc) { call.pc.onicecandidate = null; call.pc.ontrack = null; call.pc.close(); }
    if (ui) {
      ui.root.classList.add('hidden');
      ui.remote.srcObject = null;
      ui.audio.srcObject = null;
      ui.local.srcObject = null;
    }
  }

  /* ---------- UI ---------- */
  function build() {
    if (ui) return;
    const root = document.createElement('div');
    root.id = 'call';
    root.className = 'call hidden';
    root.innerHTML = `
      <video id="call-remote" class="call-remote" autoplay playsinline></video>
      <video id="call-local" class="call-local hidden" autoplay playsinline muted></video>
      <audio id="call-audio" autoplay></audio>
      <div class="call-top">
        <b id="call-name"></b>
        <small id="call-status"></small>
      </div>
      <div class="call-ring hidden" id="call-ring">
        <button class="call-btn accept" id="call-accept" title="${T('Receive')}">✓</button>
        <button class="call-btn decline" id="call-decline" title="${T('Decline')}">✕</button>
      </div>
      <div class="call-controls" id="call-controls">
        <button class="call-btn" id="call-mute" title="${T('Mic on/off')}">🎤</button>
        <button class="call-btn" id="call-cam" title="${T('Camera on/off')}">📷</button>
        <button class="call-btn decline" id="call-hang" title="${T('Cut')}">⏹</button>
      </div>`;
    document.body.appendChild(root);
    ui = {
      root,
      remote: $('call-remote'), local: $('call-local'), audio: $('call-audio'),
      name: $('call-name'), status: $('call-status'),
      ring: $('call-ring'), controls: $('call-controls'),
    };
    $('call-accept').onclick = accept;
    $('call-decline').onclick = decline;
    $('call-hang').onclick = hangup;
    $('call-mute').onclick = () => {
      if (!cur || !cur.local) return;
      cur.local.getAudioTracks().forEach((t) => { t.enabled = !t.enabled; });
      $('call-mute').classList.toggle('off');
    };
    $('call-cam').onclick = () => {
      if (!cur || !cur.local) return;
      cur.local.getVideoTracks().forEach((t) => { t.enabled = !t.enabled; });
      $('call-cam').classList.toggle('off');
    };
  }

  function showRing() {
    build();
    ui.name.textContent = cur.peer.name || '';
    setStatus(T(cur.video ? 'Incoming video call' : 'Incoming audio call'));
    ui.ring.classList.remove('hidden');
    ui.controls.classList.add('hidden');
    ui.root.classList.remove('hidden');
  }

  function showCall(call, status) {
    build();
    ui.name.textContent = call.peer.name || '';
    setStatus(status);
    ui.ring.classList.add('hidden');
    ui.controls.classList.remove('hidden');
    ui.root.classList.remove('hidden');
    ui.remote.classList.toggle('hidden', !call.video);
    $('call-mute').classList.remove('off');
    $('call-cam').classList.remove('off');
    $('call-cam').classList.toggle('hidden', !call.video);
  }

  function setStatus(text) { if (ui) ui.status.textContent = text; }

  function attachRemote(call) {
    if (!ui || !call.remote) return;
    ui.audio.srcObject = call.remote;
    ui.remote.srcObject = call.remote;
    ui.audio.play().catch(() => {});
    ui.remote.play().catch(() => {});
  }

  /* ---------- init ---------- */
  function init(d) {
    deps = d;
    if (inbox) return;
    inbox = deps.sb.channel('calls:' + deps.me().id, { config: { broadcast: { self: false } } });
    inbox.on('broadcast', { event: 'signal' }, ({ payload }) => {
      onSignal(payload).catch(() => {});
    }).subscribe();
  }

  function stop() {
    if (cur) endCall('cancelled', false);
    if (inbox && deps) deps.sb.removeChannel(inbox);
    inbox = null;
    outgoing.forEach((entry) => deps && deps.sb.removeChannel(entry.ch));
    outgoing.clear();
  }

  return { init, stop, start, accept, decline, hangup, TAG };
})();
