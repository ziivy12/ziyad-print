/* مسار احتياطي للنقل عندما تمنع الشبكة الاتصال المباشر (WebRTC).
   يمر عبر WebSocket على المنفذ 443، مشفّر من طرف لطرف (ECDH + AES-GCM)، ولا يُخزَّن أي ملف. */
(() => {
  'use strict';

  const SB_URL = 'https://ndivzngrcfqasrrnbqpc.supabase.co';
  const SB_KEY = 'sb_publishable_MTvYpnPzklb7ZXlTWj15VA_6vOChQQ0'; // مفتاح عام للمتصفح
  const PREFIX = 'zbmprint-';
  const WINDOW = 8; // عدد الحزم المرسلة قبل انتظار التأكيد
  const RESEND_MS = 4000;
  const PING_MS = 3000;
  const T = { JSON: 0, BIN: 1, ACK: 2, PING: 3, CLOSE: 4 };

  let client = null;
  const sb = () => (client ||= window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: false } }));
  const openChannel = (topic) => sb().channel(PREFIX + topic, { config: { broadcast: { self: false, ack: false } } });

  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  const newKeys = () => crypto.subtle.generateKey(EC, false, ['deriveKey']);
  const exportPub = async (keys) => b64(await crypto.subtle.exportKey('raw', keys.publicKey));
  async function sharedKey(keys, theirPub) {
    const pub = await crypto.subtle.importKey('raw', unb64(theirPub), EC, false, []);
    return crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, keys.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // اتصال موثوق ومرتّب، بنفس واجهة DataConnection في PeerJS
  class RelayConn {
    constructor(peerId, channel, key, side) {
      this.peer = peerId;
      this.isRelay = true;
      this.open = false;
      this.channel = channel;
      this.key = key;
      this.side = side; // 0 = الجوال، 1 = الكمبيوتر
      this.handlers = {};
      this.nextSeq = 0;
      this.unacked = new Map();
      this.expected = 0;
      this.early = new Map();
      this.waiters = [];
      this.lastHeard = this.lastTick = Date.now();
      channel.on('broadcast', { event: 'd' }, (m) => this.receive(m.payload));
    }
    on(evt, fn) { (this.handlers[evt] ||= []).push(fn); }
    emit(evt, arg) { (this.handlers[evt] || []).forEach((fn) => fn(arg)); }

    start() {
      if (this.open || this.closed) return;
      this.open = true;
      this.lastHeard = this.lastTick = Date.now();
      this.timer = setInterval(() => this.tick(), 1000);
      this.emit('open');
    }

    async transmit(type, seq, body = new Uint8Array(0)) {
      const plain = new Uint8Array(6 + body.byteLength);
      plain[0] = this.side;
      plain[1] = type;
      new DataView(plain.buffer).setUint32(2, seq);
      plain.set(body, 6);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, plain);
      const packet = new Uint8Array(12 + enc.byteLength);
      packet.set(iv);
      packet.set(new Uint8Array(enc), 12);
      // أثناء انقطاع القناة لا نرسل؛ إعادة الإرسال تتكفل بالباقي بعد عودتها
      if (this.channel.state === 'joined') this.channel.send({ type: 'broadcast', event: 'd', payload: packet.buffer });
    }

    send(data) {
      if (!this.open) throw new Error('الاتصال مغلق');
      const bin = data instanceof ArrayBuffer;
      const type = bin ? T.BIN : T.JSON;
      const body = bin ? new Uint8Array(data) : new TextEncoder().encode(JSON.stringify(data));
      const seq = this.nextSeq++;
      this.unacked.set(seq, { type, body, at: Date.now() });
      this.transmit(type, seq, body);
    }

    // ينتظر حتى يوجد متسع قبل إرسال الحزمة التالية
    async drain() {
      while (this.open && this.unacked.size >= WINDOW) await new Promise((r) => this.waiters.push(r));
    }
    wake() { this.waiters.splice(0).forEach((r) => r()); }

    async receive(payload) {
      let p;
      try {
        const u = new Uint8Array(payload);
        p = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, this.key, u.slice(12)));
      } catch { return; }
      if (this.closed || p[0] === this.side) return;
      this.lastHeard = Date.now();
      const type = p[1];
      const seq = new DataView(p.buffer).getUint32(2);
      if (type === T.ACK) {
        for (const s of [...this.unacked.keys()]) if (s < seq) this.unacked.delete(s);
        this.wake();
        return;
      }
      if (type === T.PING) { this.ackSoon(); return; }
      if (type === T.CLOSE) { this.close(false); return; }
      if (seq >= this.expected) this.early.set(seq, { type, body: p.slice(6) });
      while (this.early.has(this.expected)) {
        const m = this.early.get(this.expected);
        this.early.delete(this.expected++);
        this.emit('data', m.type === T.BIN ? m.body.buffer : JSON.parse(new TextDecoder().decode(m.body)));
      }
      this.ackSoon();
    }

    ackSoon() {
      this.ackTimer ||= setTimeout(() => {
        this.ackTimer = null;
        if (!this.closed) this.transmit(T.ACK, this.expected);
      }, 25);
    }

    tick() {
      const now = Date.now();
      // المتصفح يجمّد الصفحة عند فتح الكاميرا أو اختيار الملفات؛ لا نعدّ ذلك انقطاعاً
      if (now - this.lastTick > 4000) this.lastHeard = now;
      this.lastTick = now;
      if (now - this.lastHeard > (this.side === 0 ? 12000 : 180000)) { this.close(false); return; }
      if (this.side === 0 && now - (this.lastPing || 0) > PING_MS) { this.lastPing = now; this.transmit(T.PING, 0); }
      for (const [seq, m] of this.unacked) {
        if (now - m.at > RESEND_MS) { m.at = now; this.transmit(m.type, seq, m.body); }
      }
    }

    close(notify = true) {
      if (this.closed) return;
      const wasOpen = this.open;
      this.closed = true;
      this.open = false;
      clearInterval(this.timer);
      clearTimeout(this.ackTimer);
      this.unacked.clear();
      this.wake();
      const bye = notify && wasOpen ? this.transmit(T.CLOSE, 0).catch(() => {}) : Promise.resolve();
      bye.then(() => setTimeout(() => sb().removeChannel(this.channel), 200));
      if (wasOpen) this.emit('close');
    }
  }

  // الكمبيوتر: ينتظر طلبات الجوالات على قناة الرمز
  function listen(code, { onConnection, onStatus }) {
    const lobby = openChannel(code);
    const sessions = new Map(); // id -> Promise<welcome>
    let stopped = false;

    async function accept(id, theirPub) {
      const keys = await newKeys();
      const key = await sharedKey(keys, theirPub);
      const channel = openChannel(`${code}-${id}`);
      const conn = new RelayConn(`relay-${id}`, channel, key, 1);
      conn.on('close', () => sessions.delete(id));
      const pub = await exportPub(keys);
      await new Promise((resolve, reject) => channel.subscribe((s) => {
        if (s === 'SUBSCRIBED') resolve();
        else if (s === 'TIMED_OUT' || s === 'CLOSED') reject(new Error(s));
      }));
      if (stopped) { conn.close(false); throw new Error('stopped'); }
      onConnection(conn);
      conn.start();
      return { to: id, pub };
    }

    lobby.on('broadcast', { event: 'hello' }, async ({ payload }) => {
      const { id, pub } = payload || {};
      if (stopped || !/^[a-f0-9]{16}$/.test(id) || typeof pub !== 'string') return;
      if (!sessions.has(id)) sessions.set(id, accept(id, pub));
      try {
        const welcome = await sessions.get(id);
        if (!stopped) lobby.send({ type: 'broadcast', event: 'welcome', payload: welcome });
      } catch { sessions.delete(id); }
    });
    lobby.subscribe((s) => { if (!stopped) onStatus(s === 'SUBSCRIBED'); });
    return { close() { stopped = true; sb().removeChannel(lobby); } };
  }

  // الجوال: يطلب الاتصال بالكمبيوتر حتى يرد
  function dial(code, { onOpen }) {
    const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const lobby = openChannel(code);
    let cancelled = false;
    let answered = false;
    let timer = null;
    let conn = null;
    const cleanup = () => { clearInterval(timer); sb().removeChannel(lobby); };

    (async () => {
      const keys = await newKeys();
      const hello = { id, pub: await exportPub(keys) };
      if (cancelled) return;
      lobby.on('broadcast', { event: 'welcome' }, async ({ payload }) => {
        if (cancelled || answered || !payload || payload.to !== id) return;
        answered = true;
        clearInterval(timer);
        const key = await sharedKey(keys, payload.pub);
        if (cancelled) return;
        const channel = openChannel(`${code}-${id}`);
        conn = new RelayConn('relay-host', channel, key, 0);
        channel.subscribe((s) => {
          if (s !== 'SUBSCRIBED' || cancelled || conn.open || conn.closed) return;
          cleanup();
          onOpen(conn);
          conn.start();
        });
      });
      const knock = () => { if (lobby.state === 'joined') lobby.send({ type: 'broadcast', event: 'hello', payload: hello }); };
      lobby.subscribe((s) => { if (s === 'SUBSCRIBED') knock(); });
      timer = setInterval(knock, 2000);
    })().catch((e) => console.error('Relay dial error:', e));

    return { cancel() { if (cancelled) return; cancelled = true; cleanup(); if (conn && !conn.open) conn.close(false); } };
  }

  window.PrintRelay = { listen, dial, CHUNK_SIZE: 120 * 1024, MAX_FILE: 100 * 1024 * 1024 };
})();
