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
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun3.l.google.com:19302' },
        { urls: 'stun:stun4.l.google.com:19302' },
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
  let receivedFiles = []; // { id, name, size, mime, senderName, url, time }
  let incomingStates = new Map(); // peerId -> { meta, chunks, receivedBytes, startTime, cardEl }

  // حالة المرسل
  let senderConn = null;
  let targetRoomCode = '';
  let selectedFiles = [];
  let isSending = false;
  let pendingAckResolver = null;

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
    if (senderConn) {
      try { senderConn.close(); } catch {}
      senderConn = null;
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

    peer = new Peer(PEER_PREFIX + currentRoomCode, PEER_CONFIG);

    peer.on('open', () => {
      setHeaderStatus('connected', 'متصل وجاهز للاستقبال');
    });

    peer.on('connection', (conn) => {
      handleIncomingConnection(conn);
    });

    peer.on('disconnected', () => {
      setHeaderStatus('connecting', 'إعادة الاتصال بالخادم...');
      setTimeout(() => {
        if (peer && !peer.destroyed) peer.reconnect();
      }, 1500);
    });

    peer.on('error', (err) => {
      console.error('Peer error:', err);
      if (err.type === 'unavailable-id') {
        startReceiverMode(true);
        return;
      }
      setHeaderStatus('error', 'تعذر الاتصال — تحقق من الإنترنت');
    });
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
    activeConnections.set(conn.peer, conn);
    updatePeersCount();

    conn.on('open', () => {
      updatePeersCount();
      showToast('تم اتصال جوال جديد بمحطة الطباعة', 'success');
    });

    conn.on('data', (data) => {
      handleReceiverData(conn, data);
    });

    conn.on('close', () => {
      activeConnections.delete(conn.peer);
      cleanupIncomingState(conn.peer);
      updatePeersCount();
    });

    conn.on('error', () => {
      activeConnections.delete(conn.peer);
      cleanupIncomingState(conn.peer);
      updatePeersCount();
    });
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

    peer = new Peer(PEER_CONFIG);

    peer.on('open', () => {
      senderConn = peer.connect(PEER_PREFIX + targetRoomCode, {
        reliable: true,
        serialization: 'binary'
      });

      const timeoutId = setTimeout(() => {
        if (!senderConn || !senderConn.open) {
          setHeaderStatus('error', 'لم يتم العثور على الكمبيوتر');
          setSenderStatus('error', 'تأكد أن صفحة الاستقبال مفتوحة على كمبيوتر المدرسة وأن الرمز صحيح', true);
        }
      }, 12000);

      senderConn.on('open', () => {
        clearTimeout(timeoutId);
        setHeaderStatus('connected', 'متصل بكمبيوتر المدرسة');
        setSenderStatus('connected', 'متصل بكمبيوتر المدرسة وجاهز للإرسال ✓');
        els.manualRoomBox.classList.add('hidden');
        updateSendButtonState();
      });

      senderConn.on('data', (msg) => {
        if (msg && msg.type === 'file-ack' && pendingAckResolver) {
          pendingAckResolver();
          pendingAckResolver = null;
        }
      });

      senderConn.on('close', () => {
        clearTimeout(timeoutId);
        setHeaderStatus('error', 'انقطع الاتصال بالكمبيوتر');
        setSenderStatus('error', 'انقطع الاتصال بكمبيوتر المدرسة', true);
        updateSendButtonState();
      });

      senderConn.on('error', () => {
        clearTimeout(timeoutId);
        setHeaderStatus('error', 'خطأ في الاتصال');
        setSenderStatus('error', 'تعذر الاتصال بكمبيوتر المدرسة، حاول مجدداً', true);
        updateSendButtonState();
      });
    });

    peer.on('error', (err) => {
      console.error('Sender peer error:', err);
      setHeaderStatus('error', 'تعذر الاتصال');
      setSenderStatus('error', 'تعذر الاتصال بمحطة الطباعة — تأكد من الرمز والإنترنت', true);
    });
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

  async function waitForBufferDrain(conn) {
    const dc = conn.dataChannel;
    if (!dc || dc.bufferedAmount <= MAX_BUFFERED_AMOUNT) return;
    await new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        dc.removeEventListener('bufferedamountlow', done);
        resolve();
      };
      dc.bufferedAmountLowThreshold = 512 * 1024;
      dc.addEventListener('bufferedamountlow', done);
      setTimeout(done, 120);
    });
  }

  async function sendSingleFile(file, fileIndex, totalFiles, senderName) {
    const id = `${Date.now()}-${fileIndex}`;
    senderConn.send({
      type: 'file-meta',
      id,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      senderName
    });

    const startTime = performance.now();
    let offset = 0;

    els.senderProgressFilename.textContent = `(${fileIndex + 1}/${totalFiles}) ${file.name}`;

    while (offset < file.size) {
      if (!senderConn || !senderConn.open) {
        throw new Error('انقطع الاتصال أثناء الإرسال');
      }

      await waitForBufferDrain(senderConn);

      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buffer = await slice.arrayBuffer();
      senderConn.send(buffer);

      offset += buffer.byteLength;
      const pct = file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100;
      const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
      const speed = offset / elapsedSec;

      els.senderProgressPercent.textContent = `${pct}%`;
      els.senderProgressBar.style.width = `${pct}%`;
      els.senderProgressBytes.textContent = `${formatBytes(offset)} / ${formatBytes(file.size)}`;
      els.senderProgressSpeed.textContent = `${formatBytes(speed)}/s`;
    }

    // انتظار تأكيد الاستلام من اللابتوب
    const ackPromise = new Promise((resolve) => {
      pendingAckResolver = resolve;
      setTimeout(resolve, 6000); // مهلة أمان
    });
    senderConn.send({ type: 'file-done', id });
    await ackPromise;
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
        await sendSingleFile(queue[i], i, queue.length, senderName);
      }

      selectedFiles = [];
      els.fileInput.value = '';
      renderSelectedFiles();
      els.senderProgressBox.classList.add('hidden');
      els.senderSuccessBox.classList.remove('hidden');
      showToast('تم إرسال جميع الملفات بنجاح!', 'success');
    } catch (err) {
      console.error(err);
      showToast(err.message || 'حدث خطأ أثناء الإرسال', 'error');
    } finally {
      isSending = false;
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
