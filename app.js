(() => {
  'use strict';

  // ==================== الإعدادات والثوابت ====================
  const PEER_PREFIX = 'zbm-print-school-';
  const CHUNK_SIZE = 64 * 1024; // 64 KB لكل حزمة لضمان استقرار نقل الملفات الضخمة
  const MAX_BUFFERED_AMOUNT = 2 * 1024 * 1024; // 2 MB حد التوقف المؤقت لمنع امتلاء الذاكرة

  const PEER_CONFIG = {
    debug: 1,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:global.stun.twilio.com:3478' }
      ]
    }
  };

  // ==================== عناصر الواجهة ====================
  const els = {
    connectionBadge: document.getElementById('connection-badge'),
    connectionText: document.getElementById('connection-text'),
    switchModeBtn: document.getElementById('switch-mode-btn'),

    receiverView: document.getElementById('receiver-view'),
    qrContainer: document.getElementById('qrcode'),
    qrLoading: document.getElementById('qr-loading'),
    roomCodeDisplay: document.getElementById('room-code-display'),
    copyLinkBtn: document.getElementById('copy-link-btn'),
    refreshCodeBtn: document.getElementById('refresh-code-btn'),
    autoDownloadToggle: document.getElementById('auto-download-toggle'),
    soundToggle: document.getElementById('sound-toggle'),
    connectedPeersCount: document.getElementById('connected-peers-count'),
    filesCountBadge: document.getElementById('files-count-badge'),
    clearAllBtn: document.getElementById('clear-all-btn'),
    incomingTransfers: document.getElementById('incoming-transfers'),
    filesList: document.getElementById('files-list'),
    emptyFilesState: document.getElementById('empty-files-state'),

    senderView: document.getElementById('sender-view'),
    manualRoomBox: document.getElementById('manual-room-box'),
    manualRoomInput: document.getElementById('manual-room-input'),
    connectRoomBtn: document.getElementById('connect-room-btn'),
    senderStatusBox: document.getElementById('sender-status-box'),
    senderStatusText: document.getElementById('sender-status-text'),
    senderReconnectBtn: document.getElementById('sender-reconnect-btn'),
    senderNameInput: document.getElementById('sender-name-input'),
    dropZone: document.getElementById('drop-zone'),
    fileInput: document.getElementById('file-input'),
    selectedFilesContainer: document.getElementById('selected-files-container'),
    selectedCount: document.getElementById('selected-count'),
    selectedFilesList: document.getElementById('selected-files-list'),
    clearSelectedBtn: document.getElementById('clear-selected-btn'),
    senderProgressBox: document.getElementById('sender-progress-box'),
    senderProgressFilename: document.getElementById('sender-progress-filename'),
    senderProgressPercent: document.getElementById('sender-progress-percent'),
    senderProgressBar: document.getElementById('sender-progress-bar'),
    senderProgressBytes: document.getElementById('sender-progress-bytes'),
    senderProgressSpeed: document.getElementById('sender-progress-speed'),
    senderSuccessBox: document.getElementById('sender-success-box'),
    sendFilesBtn: document.getElementById('send-files-btn'),

    toastContainer: document.getElementById('toast-container')
  };

  // ==================== حالة التطبيق ====================
  let mode = 'receiver'; // 'receiver' | 'sender'
  let peer = null;
  let currentRoomCode = '';
  let activeConnections = new Map(); // receiver: peerId -> conn
  const receivedIds = new Set();
  let receivedFiles = []; // { id, name, size, mime, senderName, url, time }
  let incomingStates = new Map(); // peerId -> { meta, chunks, receivedBytes, startTime, cardEl }

  // حالة المرسل
  let senderConn = null;
  let targetRoomCode = '';
  let selectedFiles = [];
  let isSending = false;
  let pendingAck = null; // { id, resolve, reject }
  let relayListener = null; // الكمبيوتر: مستمع المسار الاحتياطي
  let relayReady = false;
  let receiverRetries = 0;
  let dialAttempt = null; // الجوال: محاولة الاتصال الجارية
  let reconnectTimer = null;
  let reconnectCount = 0;
  let preferRelay = false; // بعد انقطاع الاتصال المباشر نبدأ بالمسار الاحتياطي فوراً

  // ==================== أدوات مساعدة ====================
  function generateRoomCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 2)} ${sizes[i]}`;
  }

  function formatTime(date = new Date()) {
    return date.toLocaleTimeString('ar-OM', { hour: '2-digit', minute: '2-digit' });
  }

  function getFileTypeInfo(name, mime) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (ext === 'pdf' || mime === 'application/pdf') return { label: 'PDF', cls: 'type-pdf', printable: 'pdf' };
    if (['doc', 'docx', 'rtf', 'odt'].includes(ext)) return { label: 'WORD', cls: 'type-doc', printable: false };
    if (['xls', 'xlsx', 'csv'].includes(ext)) return { label: 'EXCEL', cls: 'type-xls', printable: false };
    if (['ppt', 'pptx'].includes(ext)) return { label: 'PPT', cls: 'type-ppt', printable: false };
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext) || (mime && mime.startsWith('image/'))) {
      return { label: 'صورة', cls: 'type-img', printable: 'image' };
    }
    if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext) || (mime && mime.startsWith('video/'))) {
      return { label: 'فيديو', cls: 'type-vid', printable: false };
    }
    if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return { label: 'مضغوط', cls: 'type-zip', printable: false };
    return { label: ext ? ext.slice(0, 4).toUpperCase() : 'ملف', cls: 'type-other', printable: false };
  }

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s';
      setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  function playNotificationChime() {
    if (!els.soundToggle.checked) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [587.33, 880]; // D5 -> A5
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.001, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.3);
      });
    } catch {
      // تجاهل إذا منع المتصفح الصوت قبل تفاعل المستخدم
    }
  }

  function setHeaderStatus(state, text) {
    els.connectionBadge.className = `status-badge ${state}`;
    els.connectionText.textContent = text;
  }

  function setSenderStatus(state, text, showRetry = false) {
    els.senderStatusBox.className = `sender-status ${state}`;
    els.senderStatusText.textContent = text;
    els.senderReconnectBtn.classList.toggle('hidden', !showRetry);
  }

  function getShareUrl(code) {
    const url = new URL(window.location.href);
    url.search = `?room=${encodeURIComponent(code)}`;
    url.hash = '';
    return url.toString();
  }

  function destroyPeer() {
    clearTimeout(reconnectTimer);
    if (dialAttempt) {
      dialAttempt.cancel();
      dialAttempt = null;
    }
    if (relayListener) {
      relayListener.close();
      relayListener = null;
      relayReady = false;
    }
    if (senderConn) {
      const old = senderConn;
      senderConn = null;
      try { old.close(); } catch {}
    }
    activeConnections.forEach((c) => {
      try { c.close(); } catch {}
    });
    activeConnections.clear();
    if (peer) {
      try { peer.destroy(); } catch {}
      peer = null;
    }
  }

  // ==================== وضع الاستقبال (لابتوب المدرسة) ====================
  function startReceiverMode(forceNewCode = false) {
    mode = 'receiver';
    destroyPeer();

    els.receiverView.classList.remove('hidden');
    els.senderView.classList.add('hidden');
    els.switchModeBtn.textContent = 'إرسال ملف برمز';

    let savedCode = sessionStorage.getItem('zbm_room_code');
    if (!savedCode || forceNewCode) {
      savedCode = generateRoomCode();
      sessionStorage.setItem('zbm_room_code', savedCode);
    }
    currentRoomCode = savedCode;
    els.roomCodeDisplay.textContent = currentRoomCode;
    els.connectedPeersCount.textContent = '0';

    renderQRCode(currentRoomCode);
    setHeaderStatus('connecting', 'جاري تجهيز محطة الاستقبال...');

    receiverRetries = 0;
    relayListener = PrintRelay.listen(currentRoomCode, {
      onConnection: handleIncomingConnection,
      onStatus: (ok) => {
        relayReady = ok;
        updateReceiverStatus();
      }
    });
    openReceiverPeer();
  }

  function updateReceiverStatus() {
    if (mode !== 'receiver') return;
    if (relayReady || (peer && peer.open)) setHeaderStatus('connected', 'متصل وجاهز للاستقبال');
    else if (navigator.onLine === false) setHeaderStatus('error', 'لا يوجد إنترنت — سيعود الاتصال تلقائياً');
    else setHeaderStatus('connecting', 'جاري إعادة الاتصال...');
  }

  function openReceiverPeer() {
    if (peer) {
      const old = peer;
      peer = null;
      try { old.destroy(); } catch {}
    }
    const p = new Peer(PEER_PREFIX + currentRoomCode, PEER_CONFIG);
    peer = p;

    p.on('open', () => {
      receiverRetries = 0;
      updateReceiverStatus();
    });
    p.on('connection', handleIncomingConnection);
    p.on('disconnected', () => { if (p === peer) updateReceiverStatus(); });
    p.on('error', (err) => {
      if (p !== peer) return;
      console.error('Peer error:', err);
      // الرمز محجوز مؤقتاً من الجلسة السابقة: نبقيه كما هو (المسار الاحتياطي يعمل به) ويعيد الحارس المحاولة
      updateReceiverStatus();
    });
  }

  // حارس الاتصال: يعيد الربط بعد سكون الكمبيوتر أو انقطاع الإنترنت مع بقاء نفس الرمز
  function receiverWatchdog() {
    if (mode !== 'receiver' || !peer) return;
    if (peer.destroyed) {
      // تباعد المحاولات عند تكرار الفشل
      receiverRetries += 1;
      if (receiverRetries <= 6 || receiverRetries % 6 === 0) openReceiverPeer();
    } else if (peer.disconnected) {
      try { peer.reconnect(); } catch { openReceiverPeer(); }
    }
    updateReceiverStatus();
  }

  function renderQRCode(code) {
    els.qrContainer.innerHTML = '';
    els.qrLoading.classList.add('hidden');
    const url = getShareUrl(code);
    new QRCode(els.qrContainer, {
      text: url,
      width: 210,
      height: 210,
      colorDark: '#0b1f65',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  function handleIncomingConnection(conn) {
    conn.on('open', () => {
      activeConnections.set(conn.peer, conn);
      updatePeersCount();
      showToast('تم اتصال جوال جديد بمحطة الطباعة', 'success');
    });

    conn.on('data', (data) => {
      handleReceiverData(conn, data);
    });

    const drop = () => {
      if (activeConnections.get(conn.peer) !== conn) return;
      activeConnections.delete(conn.peer);
      cleanupIncomingState(conn.peer);
      updatePeersCount();
    };
    conn.on('close', drop);
    conn.on('error', drop);
  }

  function updatePeersCount() {
    els.connectedPeersCount.textContent = String(activeConnections.size);
  }

  function cleanupIncomingState(peerId) {
    const state = incomingStates.get(peerId);
    if (state && state.cardEl) {
      state.cardEl.remove();
    }
    incomingStates.delete(peerId);
  }

  function handleReceiverData(conn, data) {
    // 1. بيانات وصفية أو رسائل تحكم
    if (data && typeof data === 'object' && !(data instanceof ArrayBuffer) && !(data instanceof Uint8Array) && !(data instanceof Blob)) {
      if (data.type === 'file-meta') {
        cleanupIncomingState(conn.peer);
        const cardEl = createIncomingProgressCard(data.name, data.size, data.senderName);
        els.incomingTransfers.prepend(cardEl);
        incomingStates.set(conn.peer, {
          meta: data,
          chunks: [],
          receivedBytes: 0,
          startTime: performance.now(),
          cardEl
        });
      } else if (data.type === 'file-done') {
        const state = incomingStates.get(conn.peer);
        if (!state) return;
        // ملف أعيد إرساله لأن تأكيده ضاع مع الانقطاع: نؤكد دون تكراره
        if (receivedIds.has(state.meta.id)) {
          cleanupIncomingState(conn.peer);
          try { conn.send({ type: 'file-ack', id: state.meta.id }); } catch {}
          return;
        }
        // لا نقبل ملفاً ناقصاً
        if (state.receivedBytes !== state.meta.size) {
          cleanupIncomingState(conn.peer);
          try { conn.send({ type: 'file-nack', id: state.meta.id }); } catch {}
          return;
        }
        receivedIds.add(state.meta.id);
        const blob = new Blob(state.chunks, { type: state.meta.mime || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const fileRecord = {
          id: state.meta.id || String(Date.now()),
          name: state.meta.name,
          size: state.meta.size,
          mime: state.meta.mime,
          senderName: state.meta.senderName || '',
          url,
          time: formatTime()
        };

        cleanupIncomingState(conn.peer);
        addReceivedFile(fileRecord);
        playNotificationChime();

        // إرسال تأكيد الاستلام للجوال
        try {
          conn.send({ type: 'file-ack', id: fileRecord.id });
        } catch {}

        if (els.autoDownloadToggle.checked) {
          triggerDownload(fileRecord);
        }
      }
      return;
    }

    // 2. حزمة بيانات ثنائية (Chunk)
    const state = incomingStates.get(conn.peer);
    if (!state) return;

    let byteLength = 0;
    if (data instanceof ArrayBuffer) {
      byteLength = data.byteLength;
      state.chunks.push(data);
    } else if (data instanceof Uint8Array) {
      byteLength = data.byteLength;
      state.chunks.push(data);
    } else if (data instanceof Blob) {
      byteLength = data.size;
      state.chunks.push(data);
    }

    state.receivedBytes += byteLength;
    updateIncomingProgressCard(state);
  }

  function createIncomingProgressCard(name, size, senderName) {
    const div = document.createElement('div');
    div.className = 'progress-card';
    div.innerHTML = `
      <div class="progress-info">
        <span class="truncate">⬇️ جاري استلام: <strong>${escapeHtml(name)}</strong> ${senderName ? `(${escapeHtml(senderName)})` : ''}</span>
        <strong class="inc-pct" dir="ltr">0%</strong>
      </div>
      <div class="progress-track">
        <div class="progress-fill inc-bar" style="width: 0%"></div>
      </div>
      <div class="progress-meta">
        <span class="inc-bytes" dir="ltr">0 B / ${formatBytes(size)}</span>
        <span class="inc-speed" dir="ltr"></span>
      </div>
    `;
    return div;
  }

  function updateIncomingProgressCard(state) {
    const pct = state.meta.size > 0 ? Math.min(100, Math.round((state.receivedBytes / state.meta.size) * 100)) : 100;
    const elapsedSec = Math.max(0.1, (performance.now() - state.startTime) / 1000);
    const speed = state.receivedBytes / elapsedSec;

    state.cardEl.querySelector('.inc-pct').textContent = `${pct}%`;
    state.cardEl.querySelector('.inc-bar').style.width = `${pct}%`;
    state.cardEl.querySelector('.inc-bytes').textContent = `${formatBytes(state.receivedBytes)} / ${formatBytes(state.meta.size)}`;
    state.cardEl.querySelector('.inc-speed').textContent = `${formatBytes(speed)}/s`;
  }

  function addReceivedFile(file) {
    receivedFiles.unshift(file);
    renderReceivedFiles();
    showToast(`وصل ملف جديد: ${file.name}`, 'success');
  }

  function renderReceivedFiles() {
    els.filesCountBadge.textContent = String(receivedFiles.length);
    els.clearAllBtn.disabled = receivedFiles.length === 0;

    if (receivedFiles.length === 0) {
      els.filesList.innerHTML = '';
      els.filesList.appendChild(els.emptyFilesState);
      els.emptyFilesState.classList.remove('hidden');
      return;
    }

    els.emptyFilesState.classList.add('hidden');
    els.filesList.innerHTML = '';

    receivedFiles.forEach((file) => {
      const typeInfo = getFileTypeInfo(file.name, file.mime);
      const item = document.createElement('div');
      item.className = 'file-item';

      item.innerHTML = `
        <div class="file-main">
          <div class="file-type-badge ${typeInfo.cls}">${typeInfo.label}</div>
          <div class="file-details">
            <div class="file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
            <div class="file-meta">
              ${file.senderName ? `<span class="sender-tag">👤 ${escapeHtml(file.senderName)}</span>` : ''}
              <span dir="ltr">${formatBytes(file.size)}</span>
              <span>🕒 ${file.time}</span>
            </div>
          </div>
        </div>
        <div class="file-actions">
          <button class="btn btn-navy btn-sm print-btn" type="button">🖨️ طباعة</button>
          <button class="btn btn-outline btn-sm download-btn" type="button">⬇️ حفظ</button>
          <button class="btn btn-danger-outline btn-sm delete-btn" type="button" title="حذف">✕</button>
        </div>
      `;

      item.querySelector('.print-btn').addEventListener('click', () => handlePrintFile(file, typeInfo));
      item.querySelector('.download-btn').addEventListener('click', () => triggerDownload(file));
      item.querySelector('.delete-btn').addEventListener('click', () => removeReceivedFile(file.id));

      els.filesList.appendChild(item);
    });
  }

  function triggerDownload(file) {
    const a = document.createElement('a');
    a.href = file.url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function handlePrintFile(file, typeInfo) {
    if (typeInfo.printable === 'image') {
      const win = window.open('', '_blank');
      if (!win) {
        triggerDownload(file);
        showToast('تم تحميل الصورة للطباعة (اسمح بالنوافذ المنبثقة للطباعة المباشرة)');
        return;
      }
      win.document.write(`
        <!DOCTYPE html>
        <html lang="ar" dir="rtl"><head><title>${escapeHtml(file.name)}</title>
        <style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;}img{max-width:100%;max-height:100vh;object-fit:contain;}</style>
        </head><body><img src="${file.url}" onload="setTimeout(()=>{window.print();},200)" /></body></html>
      `);
      win.document.close();
    } else if (typeInfo.printable === 'pdf') {
      const win = window.open(file.url, '_blank');
      if (!win) {
        triggerDownload(file);
        showToast('تم تحميل ملف PDF — افتحه للطباعة');
        return;
      }
      win.addEventListener('load', () => {
        try { win.print(); } catch {}
      });
    } else {
      triggerDownload(file);
      showToast('تم حفظ الملف في التنزيلات — افتحه بالبرنامج المناسب للطباعة');
    }
  }

  function removeReceivedFile(id) {
    const idx = receivedFiles.findIndex((f) => f.id === id);
    if (idx !== -1) {
      URL.revokeObjectURL(receivedFiles[idx].url);
      receivedFiles.splice(idx, 1);
      renderReceivedFiles();
    }
  }

  // ==================== وضع الإرسال (الجوال) ====================
  function startSenderMode(roomCode = '') {
    mode = 'sender';
    destroyPeer();

    els.receiverView.classList.add('hidden');
    els.senderView.classList.remove('hidden');
    els.switchModeBtn.textContent = 'شاشة الاستقبال (للكمبيوتر)';

    // استرجاع اسم المرسل المحفوظ على جواله
    const savedName = localStorage.getItem('zbm_sender_name') || '';
    els.senderNameInput.value = savedName;

    targetRoomCode = (roomCode || '').trim();
    if (targetRoomCode) {
      els.manualRoomBox.classList.add('hidden');
      connectToSchoolLaptop(targetRoomCode);
    } else {
      els.manualRoomBox.classList.remove('hidden');
      setHeaderStatus('connecting', 'أدخل رمز الكمبيوتر');
      setSenderStatus('connecting', 'أدخل رمز الاتصال الظاهر على كمبيوتر المدرسة ثم اضغط اتصال');
    }
    updateSendButtonState();
  }

  function connectToSchoolLaptop(code) {
    targetRoomCode = code.replace(/\D/g, '');
    if (!targetRoomCode) {
      showToast('يرجى إدخال رمز اتصال صحيح', 'error');
      return;
    }

    destroyPeer();
    setHeaderStatus('connecting', 'جاري الاتصال بالكمبيوتر...');
    setSenderStatus('connecting', `جاري الاتصال بمحطة الطباعة (${targetRoomCode})...`);
    updateSendButtonState();

    // نجرب الاتصال المباشر، وإن تأخر أو فشل نبدأ المسار الاحتياطي؛ أول مسار ينجح يُعتمد
    let settled = false;
    let relayDial = null;
    const p = new Peer(PEER_CONFIG);
    peer = p;

    const stopDirect = () => {
      if (peer === p) peer = null;
      try { p.destroy(); } catch {}
    };
    const startRelay = () => {
      if (settled || relayDial) return;
      relayDial = PrintRelay.dial(targetRoomCode, {
        onOpen: (conn) => {
          if (settled) { conn.close(); return; }
          settle(conn);
          stopDirect();
        }
      });
    };
    const relayTimer = setTimeout(startRelay, preferRelay ? 0 : 3500);
    const failTimer = setTimeout(() => {
      attempt.cancel();
      stopDirect();
      setHeaderStatus('error', 'لم يتم العثور على الكمبيوتر');
      setSenderStatus('error', 'تأكد أن صفحة الاستقبال مفتوحة على كمبيوتر المدرسة وأن الرمز صحيح', true);
      scheduleReconnect();
    }, 25000);
    const attempt = {
      cancel() {
        settled = true;
        clearTimeout(relayTimer);
        clearTimeout(failTimer);
        if (relayDial) relayDial.cancel();
      }
    };
    dialAttempt = attempt;

    function settle(conn) {
      settled = true;
      clearTimeout(relayTimer);
      clearTimeout(failTimer);
      if (relayDial && !conn.isRelay) relayDial.cancel();
      dialAttempt = null;
      attachSenderConn(conn);
    }

    p.on('open', () => {
      if (settled) return;
      const conn = p.connect(PEER_PREFIX + targetRoomCode, { reliable: true, serialization: 'binary' });
      conn.on('open', () => {
        if (settled) { conn.close(); return; }
        settle(conn);
      });
    });

    p.on('error', (err) => {
      console.error('Sender peer error:', err);
      startRelay();
    });
  }

  function attachSenderConn(conn) {
    senderConn = conn;
    reconnectCount = 0;
    setHeaderStatus('connected', 'متصل بكمبيوتر المدرسة');
    setSenderStatus('connected', 'متصل بكمبيوتر المدرسة وجاهز للإرسال ✓');
    els.manualRoomBox.classList.add('hidden');
    updateSendButtonState();

    conn.on('data', (msg) => {
      if (!pendingAck || !msg || msg.id !== pendingAck.id) return;
      if (msg.type === 'file-ack') pendingAck.resolve();
      else if (msg.type === 'file-nack') pendingAck.reject(new Error('وصل الملف ناقصاً'));
    });

    const lost = () => {
      if (senderConn !== conn) return;
      senderConn = null;
      if (!conn.isRelay) preferRelay = true;
      if (pendingAck) pendingAck.reject(new Error('انقطع الاتصال'));
      setHeaderStatus('connecting', 'جاري إعادة الاتصال...');
      setSenderStatus('connecting', 'انقطع الاتصال — جاري إعادة الاتصال تلقائياً...');
      updateSendButtonState();
      scheduleReconnect();
    };
    conn.on('close', lost);
    conn.on('error', () => { lost(); try { conn.close(); } catch {} });
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (mode !== 'sender' || reconnectCount >= 5) return;
    reconnectCount += 1;
    reconnectTimer = setTimeout(() => connectToSchoolLaptop(targetRoomCode), 1000 * reconnectCount);
  }

  function dropSenderConn() {
    const conn = senderConn;
    if (conn) { try { conn.close(); } catch {} }
  }

  // ينتظر عودة الاتصال أثناء الإرسال
  async function waitForConnection(ms = 90000) {
    const end = Date.now() + ms;
    while (!(senderConn && senderConn.open)) {
      if (Date.now() > end) throw new Error('تعذر الاتصال بكمبيوتر المدرسة');
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  function addSelectedFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    selectedFiles.push(...incoming);
    els.senderSuccessBox.classList.add('hidden');
    renderSelectedFiles();
    updateSendButtonState();
  }

  function renderSelectedFiles() {
    els.selectedCount.textContent = String(selectedFiles.length);
    els.selectedFilesContainer.classList.toggle('hidden', selectedFiles.length === 0);
    els.selectedFilesList.innerHTML = '';

    selectedFiles.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'selected-item';
      row.innerHTML = `
        <div class="selected-item-info">
          <div class="selected-item-name">${escapeHtml(file.name)}</div>
          <div class="selected-item-size" dir="ltr">${formatBytes(file.size)}</div>
        </div>
        <button class="btn btn-ghost btn-xs remove-sel-btn" type="button" ${isSending ? 'disabled' : ''}>✕</button>
      `;
      row.querySelector('.remove-sel-btn').addEventListener('click', () => {
        selectedFiles.splice(index, 1);
        renderSelectedFiles();
        updateSendButtonState();
      });
      els.selectedFilesList.appendChild(row);
    });
  }

  function updateSendButtonState() {
    const connected = Boolean(senderConn && senderConn.open);
    els.sendFilesBtn.disabled = isSending || !connected || selectedFiles.length === 0;
    els.sendFilesBtn.textContent = isSending
      ? 'جاري إرسال الملفات...'
      : selectedFiles.length > 0
        ? `إرسال (${selectedFiles.length}) ${selectedFiles.length === 1 ? 'ملف' : 'ملفات'} للطباعة`
        : 'إرسال الملفات للطباعة';
  }

  // ينتظر تفريغ الذاكرة المؤقتة فعلياً حتى لا يسبق شريط التقدم ما وصل للكمبيوتر
  async function waitForBufferDrain(conn, limit = MAX_BUFFERED_AMOUNT) {
    if (conn.isRelay) return conn.drain();
    const pending = () => (conn.dataChannel ? conn.dataChannel.bufferedAmount : 0) + (conn.bufferSize || 0) * CHUNK_SIZE;
    let last = pending();
    let lastProgress = Date.now();
    while (conn.open && pending() > limit) {
      await new Promise((r) => setTimeout(r, 40));
      const now = pending();
      if (now !== last) {
        last = now;
        lastProgress = Date.now();
      } else if (Date.now() - lastProgress > 15000) {
        throw new Error('توقف نقل البيانات');
      }
    }
  }

  async function sendSingleFile(file, id, fileIndex, totalFiles, senderName) {
    const conn = senderConn;
    if (conn.isRelay && file.size > PrintRelay.MAX_FILE) {
      const err = new Error(`شبكتك لا تسمح بالاتصال المباشر، والحد الأقصى للملف حينها ${formatBytes(PrintRelay.MAX_FILE)}. اتصل بواي فاي المدرسة للملفات الأكبر`);
      err.fatal = true;
      throw err;
    }
    conn.send({
      type: 'file-meta',
      id,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      senderName
    });

    const chunkSize = conn.isRelay ? PrintRelay.CHUNK_SIZE : CHUNK_SIZE;
    const startTime = performance.now();
    let offset = 0;

    els.senderProgressFilename.textContent = `(${fileIndex + 1}/${totalFiles}) ${file.name}`;

    while (offset < file.size) {
      await waitForBufferDrain(conn);
      if (!conn.open) throw new Error('انقطع الاتصال أثناء الإرسال');

      let buffer;
      try {
        buffer = await file.slice(offset, offset + chunkSize).arrayBuffer();
      } catch {
        const err = new Error(`تعذرت قراءة الملف: ${file.name}`);
        err.fatal = true;
        throw err;
      }
      if (!conn.open) throw new Error('انقطع الاتصال أثناء الإرسال');
      conn.send(buffer);

      offset += buffer.byteLength;
      const pct = Math.min(100, Math.round((offset / file.size) * 100));
      const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);

      els.senderProgressPercent.textContent = `${pct}%`;
      els.senderProgressBar.style.width = `${pct}%`;
      els.senderProgressBytes.textContent = `${formatBytes(offset)} / ${formatBytes(file.size)}`;
      els.senderProgressSpeed.textContent = `${formatBytes(offset / elapsedSec)}/s`;
    }

    await waitForBufferDrain(conn, 0);
    if (!conn.open) throw new Error('انقطع الاتصال أثناء الإرسال');

    // لا يُعدّ الملف مُرسلاً إلا بعد تأكيد الكمبيوتر
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('لم يصل تأكيد الاستلام')), 30000);
      pendingAck = {
        id,
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      };
      conn.send({ type: 'file-done', id });
    }).finally(() => { pendingAck = null; });
  }

  // يعيد إرسال الملف تلقائياً إذا انقطع الاتصال في منتصفه
  async function sendFileWithRetry(file, id, index, total, senderName) {
    for (let attempt = 1; ; attempt++) {
      try {
        await waitForConnection();
        await sendSingleFile(file, id, index, total, senderName);
        return;
      } catch (err) {
        console.error(err);
        if (err.fatal || attempt >= 4) throw err;
        dropSenderConn(); // يبدأ اتصالاً جديداً
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  async function handleSendAllFiles() {
    if (isSending || !senderConn || !senderConn.open || selectedFiles.length === 0) return;

    const senderName = els.senderNameInput.value.trim();
    if (senderName) {
      localStorage.setItem('zbm_sender_name', senderName);
    }

    isSending = true;
    els.senderSuccessBox.classList.add('hidden');
    els.senderProgressBox.classList.remove('hidden');
    renderSelectedFiles();
    updateSendButtonState();

    try {
      const queue = [...selectedFiles];
      for (let i = 0; i < queue.length; i++) {
        const id = `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`;
        await sendFileWithRetry(queue[i], id, i, queue.length, senderName);
        // نزيل ما تأكد وصوله حتى لا يتكرر عند إعادة المحاولة
        selectedFiles = selectedFiles.filter((f) => f !== queue[i]);
        renderSelectedFiles();
      }

      els.fileInput.value = '';
      renderSelectedFiles();
      els.senderProgressBox.classList.add('hidden');
      els.senderSuccessBox.classList.remove('hidden');
      showToast('تم إرسال جميع الملفات بنجاح!', 'success');
    } catch (err) {
      console.error(err);
      showToast(err.message || 'حدث خطأ أثناء الإرسال', 'error');
      els.senderProgressBox.classList.add('hidden');
    } finally {
      isSending = false;
      renderSelectedFiles();
      updateSendButtonState();
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  // ==================== ربط الأحداث ====================
  function bindEvents() {
    // تحميل الإعدادات المحفوظة
    els.autoDownloadToggle.checked = localStorage.getItem('zbm_auto_download') === '1';
    els.autoDownloadToggle.addEventListener('change', () => {
      localStorage.setItem('zbm_auto_download', els.autoDownloadToggle.checked ? '1' : '0');
    });

    els.copyLinkBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(getShareUrl(currentRoomCode));
        showToast('تم نسخ رابط الإرسال', 'success');
      } catch {
        showToast('لم يتم النسخ، يمكنك مشاركة الرمز مباشرة');
      }
    });

    els.refreshCodeBtn.addEventListener('click', () => {
      startReceiverMode(true);
      showToast('تم تجديد رمز الاتصال والباركود');
    });

    els.clearAllBtn.addEventListener('click', () => {
      receivedFiles.forEach((f) => URL.revokeObjectURL(f.url));
      receivedFiles = [];
      renderReceivedFiles();
      showToast('تم مسح جميع الملفات');
    });

    els.switchModeBtn.addEventListener('click', () => {
      if (mode === 'receiver') {
        startSenderMode('');
      } else {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.search = '';
        window.history.replaceState({}, '', cleanUrl.toString());
        startReceiverMode(false);
      }
    });

    els.connectRoomBtn.addEventListener('click', () => {
      connectToSchoolLaptop(els.manualRoomInput.value);
    });

    els.manualRoomInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connectToSchoolLaptop(els.manualRoomInput.value);
    });

    els.senderReconnectBtn.addEventListener('click', () => {
      reconnectCount = 0;
      if (targetRoomCode) connectToSchoolLaptop(targetRoomCode);
    });

    els.fileInput.addEventListener('change', (e) => {
      addSelectedFiles(e.target.files);
    });

    els.clearSelectedBtn.addEventListener('click', () => {
      if (isSending) return;
      selectedFiles = [];
      els.fileInput.value = '';
      renderSelectedFiles();
      updateSendButtonState();
    });

    els.sendFilesBtn.addEventListener('click', handleSendAllFiles);

    // السحب والإفلات
    ['dragenter', 'dragover'].forEach((evt) => {
      els.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropZone.classList.add('drag-over');
      });
    });

    ['dragleave', 'drop'].forEach((evt) => {
      els.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropZone.classList.remove('drag-over');
      });
    });

    els.dropZone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) {
        addSelectedFiles(e.dataTransfer.files);
      }
    });
  }

  // ==================== بدء التشغيل ====================
  function init() {
    bindEvents();
    setInterval(receiverWatchdog, 5000);
    window.addEventListener('online', receiverWatchdog);
    window.addEventListener('offline', updateReceiverStatus);
    // عند الرجوع للصفحة من الكاميرا أو تطبيق آخر نعيد الاتصال إن كان قد انقطع
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      receiverWatchdog();
      if (mode === 'sender' && targetRoomCode && !senderConn && !dialAttempt) {
        reconnectCount = 0;
        connectToSchoolLaptop(targetRoomCode);
      }
    });
    const params = new URLSearchParams(window.location.search);
    const roomFromUrl = params.get('room');
    if (roomFromUrl) {
      startSenderMode(roomFromUrl);
    } else {
      startReceiverMode(false);
    }
  }

  init();
})();
