// Networking. The host's phone is the "server": other phones connect straight to it.
// - Online mode: PeerJS (WebRTC). The free PeerJS cloud only introduces the phones; game data flows device-to-device.
// - Local mode (?local=1): BroadcastChannel between tabs of one browser — for testing on a single computer.

const PREFIX = 'kemps-home-v1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export function makeCode() {
  let s = '';
  for (let i = 0; i < 4; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

export function normalizeCode(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

function rid() { return Math.random().toString(36).slice(2, 10); }

// A connection wrapper with the same shape everywhere: send / onData / onClose / close.
function makeConn(id, sendFn, closeFn) {
  const dataH = [], closeH = [];
  let closed = false;
  return {
    id,
    send(obj) { if (!closed) try { sendFn(obj); } catch (e) { console.warn('send failed', e); } },
    onData(cb) { dataH.push(cb); },
    onClose(cb) { closeH.push(cb); },
    _data(obj) { if (!closed) dataH.forEach(h => h(obj)); },
    _close() { if (closed) return; closed = true; closeH.forEach(h => h()); },
    close() { try { closeFn && closeFn(); } catch {} this._close(); },
    get closed() { return closed; },
  };
}

// In-page pair, used for the host's own player.
export function loopbackPair() {
  let a, b;
  a = makeConn('local-host-player', obj => queueMicrotask(() => b._data(structuredClone(obj))));
  b = makeConn('local-host-player', obj => queueMicrotask(() => a._data(structuredClone(obj))));
  return [a, b]; // a = client side, b = host side
}

// ---------------- PeerJS ----------------

function peerOptions() {
  return {
    debug: 1,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    },
  };
}

function openPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = id ? new window.Peer(id, peerOptions()) : new window.Peer(peerOptions());
    const t = setTimeout(() => { reject(Object.assign(new Error('Could not reach the PeerJS server. Check your internet connection.'), { type: 'timeout' })); try { peer.destroy(); } catch {} }, 15000);
    peer.once('open', () => { clearTimeout(t); resolve(peer); });
    peer.once('error', e => { clearTimeout(t); reject(e); try { peer.destroy(); } catch {} });
  });
}

function wrapPeerConn(c) {
  const conn = makeConn(c.peer, obj => c.send(obj), () => c.close());
  c.on('data', d => conn._data(d));
  c.on('close', () => conn._close());
  c.on('error', () => conn._close());
  // ICE failure detection (phone went to sleep, left Wi-Fi, ...)
  const pc = c.peerConnection;
  if (pc) pc.addEventListener('iceconnectionstatechange', () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.iceConnectionState)) setTimeout(() => {
      if (['failed', 'closed', 'disconnected'].includes(pc.iceConnectionState)) conn._close();
    }, 4000);
  });
  return conn;
}

async function hostPeer(code) {
  const peer = await openPeer(PREFIX + code);
  const handlers = [];
  peer.on('connection', c => {
    c.on('open', () => { const conn = wrapPeerConn(c); handlers.forEach(h => h(conn)); });
  });
  peer.on('disconnected', () => { setTimeout(() => { if (!peer.destroyed) try { peer.reconnect(); } catch {} }, 1500); });
  peer.on('error', e => console.warn('host peer error', e.type, e));
  return {
    code,
    onConnection(cb) { handlers.push(cb); },
    destroy() { try { peer.destroy(); } catch {} },
  };
}

async function clientPeer(code) {
  const peer = await openPeer(null);
  return new Promise((resolve, reject) => {
    const c = peer.connect(PREFIX + code, { reliable: true });
    const t = setTimeout(() => { reject(new Error('Could not connect to that room. Is the host\'s phone awake?')); try { peer.destroy(); } catch {} }, 15000);
    peer.on('error', e => {
      clearTimeout(t);
      const msg = e.type === 'peer-unavailable' ? `Room ${code} not found. Check the code, and make sure the host has the game open.` : (e.message || String(e));
      reject(new Error(msg));
      try { peer.destroy(); } catch {}
    });
    c.on('open', () => {
      clearTimeout(t);
      const conn = wrapPeerConn(c);
      const origClose = conn.close.bind(conn);
      conn.close = () => { origClose(); try { peer.destroy(); } catch {} };
      conn.onClose(() => { try { peer.destroy(); } catch {} });
      resolve(conn);
    });
  });
}

// ---------------- BroadcastChannel (local testing) ----------------

async function hostLocal(code) {
  const ch = new BroadcastChannel('kemps-local-' + code);
  const conns = new Map();
  const handlers = [];
  ch.onmessage = ({ data: m }) => {
    if (m.to !== 'host') return;
    if (m.kind === 'hello') {
      let conn = conns.get(m.from);
      if (conn) conn._close();
      conn = makeConn(m.from, obj => ch.postMessage({ kind: 'data', from: 'host', to: m.from, data: obj }));
      conns.set(m.from, conn);
      ch.postMessage({ kind: 'hello-ack', from: 'host', to: m.from });
      handlers.forEach(h => h(conn));
    } else if (m.kind === 'data') conns.get(m.from)?._data(m.data);
    else if (m.kind === 'bye') { conns.get(m.from)?._close(); conns.delete(m.from); }
  };
  return {
    code,
    onConnection(cb) { handlers.push(cb); },
    destroy() { ch.close(); },
  };
}

async function clientLocal(code) {
  const ch = new BroadcastChannel('kemps-local-' + code);
  const me = 'c-' + rid();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ch.close(); reject(new Error(`Room ${code} not found (local mode).`)); }, 2500);
    let conn = null;
    ch.onmessage = ({ data: m }) => {
      if (m.to !== me) return;
      if (m.kind === 'hello-ack' && !conn) {
        clearTimeout(t);
        conn = makeConn(me, obj => ch.postMessage({ kind: 'data', from: me, to: 'host', data: obj }),
          () => { ch.postMessage({ kind: 'bye', from: me, to: 'host' }); ch.close(); });
        resolve(conn);
      } else if (m.kind === 'data') conn?._data(m.data);
    };
    ch.postMessage({ kind: 'hello', from: me, to: 'host' });
  });
}

export function hostRoom(code, { local = false } = {}) { return local ? hostLocal(code) : hostPeer(code); }
export function joinRoom(code, { local = false } = {}) { return local ? clientLocal(code) : clientPeer(code); }
