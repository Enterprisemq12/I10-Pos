/**
 * I10-Pos — Web App Kasir POS & Operasional Usaha MQ12
 * - Gerbang Quick PIN 2 Level (`KASIR` / `ADMIN`) dengan Numpad Sentuh
 * - Antrean CO Online Live (`/usaha_mq12/orders_live` + `getPosDashboard`), APPROVE/REJECT, Update Status & WA Notif
 * - Kasir Langsung Walk-In (`createPosDirectSale`), Cetak Struk Thermal, Manajemen Shift (`manageShiftPos`)
 * - Inbox Chat 4 Kategori (`/usaha_mq12/chats`) dengan balas teks & foto
 * - Prefix localStorage terisolasi: `i10_pos_`
 */
(function (global) {
  'use strict';

  const USAHA_API_URL = 'https://script.google.com/macros/s/AKfycbw5YCQqmrFsBWRXKu77JqeeKj92dtMVY8_HxIajkFoCWfAFyt8ZaYs0_F2t4azc1bcM/exec';
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyDfw52YdBs73tVGZG7H5ii5M48fz6HMFhM',
    authDomain: 'datebasement.firebaseapp.com',
    databaseURL: 'https://datebasement-default-rtdb.asia-southeast1.firebasedatabase.app',
    projectId: 'datebasement',
    storageBucket: 'datebasement.firebasestorage.app',
    messagingSenderId: '387412484553',
    appId: '1:387412484553:web:08a24630e0de9158eac818'
  };

  const LS = {
    KASIR_NAME: 'i10_pos_kasir_name',
    LAST_SHIFT: 'i10_pos_last_shift',
    LAST_RECEIPT: 'i10_pos_last_receipt'
  };
  const SS_PIN = 'i10_pos_session_pin';
  const SS_ROLE = 'i10_pos_session_role';
  const SS_ID_STAF = 'i10_pos_session_id_staf';
  const SS_NAMA_STAF = 'i10_pos_session_nama_staf';
  const SS_PERMS = 'i10_pos_session_perms';
  const SS_RBAC_VER = 'i10_pos_session_rbac_ver';

  const PERM_LABELS = {
    POS_ACCESS: 'Akses POS',
    POS_CATALOG_COURIER: 'Katalog & Kurir',
    POS_STORE_THEME_FLOW: 'Tema & Alur Store',
    POS_FINANCE_BAROKAHAN: 'Keuangan & Barokahan',
    POS_DELETE_SENSITIVE: 'Hapus Sensitif'
  };

  const CHAT_CATS = ['Jasa', 'F&B', 'Fashion', 'Produk Digital'];

  const state = {
    authenticated: false,
    role: '', // KASIR | ADMIN
    idStaf: '',
    namaStaf: '',
    permissions: [],
    rbacVersion: 0,
    rbacChecking: false,
    pinInput: '',
    pinLoading: false,
    pinError: '',
    kasirNama: '',
    presenceRef: null,
    tab: 'queue', // queue | pos | shift | chat | admin
    fbConnected: false,
    config: {},
    activeShift: null,
    todayStats: { total_transaksi: 0, omzet_murni: 0, dana_titipan_ongkir: 0, total_tunai: 0, total_nontunai: 0 },
    queues: { menunggu_verifikasi: [], menunggu_bayar: [], diproses: [], dikirim_siap: [], bukti_ditolak: [], selesai_hari_ini: [] },
    liveOrdersMap: {},
    skuCatalog: [],
    lowStockAlerts: [],
    dashLoading: false,
    // Walk-in POS
    posSearch: '',
    posCat: 'ALL',
    posCart: [],
    posPaymentMethod: 'TUNAI',
    posDiskon: 0,
    posCashReceived: 0,
    posCustomerName: '',
    posSubmitting: false,
    lastReceipt: null,
    // Chat Inbox
    chatTree: {},
    activeChatCat: 'F&B',
    activeChatWa: '',
    // Pelanggan Eksternal (Mitra Lapak)
    pendingMitraCount: 0,
    mitraList: [],
    mitraCounts: { PENDING: 0, AKTIF: 0, DITOLAK: 0, SUSPEND: 0 },
    mitraFilter: 'PENDING',
    mitraLoading: false,
    // Notifikasi Realtime POS_ADMIN
    notifItems: [],
    notifUnread: 0,
    notifDrawerOpen: false,
    swRegistration: null
  };

  let db = null;

  /* ==================== HELPERS ==================== */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function getCategoryDisplayName(slug) {
    const raw = String(slug == null ? '' : slug).trim();
    const low = raw.toLowerCase();
    if (!low || low === 'all' || low === 'semua' || low === 'semua kategori') return 'Semua';
    if (low === 'fnb' || low === 'f&b' || low.indexOf('kuliner') !== -1 || low.indexOf('makan') !== -1) return 'Makanan';
    if (low === 'fashion' || low.indexOf('busana') !== -1 || low.indexOf('pakaian') !== -1) return 'Fashion';
    if (low === 'jasa' || low.indexOf('service') !== -1 || low.indexOf('layanan') !== -1) return 'Jasa';
    if (low === 'digital' || low.indexOf('digital') !== -1 || low.indexOf('ppob') !== -1) return 'Produk Digital';
    return raw;
  }
  global.getCategoryDisplayName = getCategoryDisplayName;
  function formatRupiah(n) {
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));
  }
  function parseRupiah(val) {
    return Number(String(val || '').replace(/[^\d-]/g, '')) || 0;
  }
  function formatThousands(val) {
    const num = Math.max(0, Math.round(parseRupiah(val)));
    return num === 0 ? '0' : num.toLocaleString('id-ID');
  }
  function formatRpInputLive(inputEl) {
    if (!inputEl) return 0;
    const raw = String(inputEl.value || '');
    const selStart = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : raw.length;
    const digitsBeforeCursor = raw.slice(0, selStart).replace(/[^\d]/g, '').length;
    const allDigits = raw.replace(/[^\d]/g, '');
    const numericVal = allDigits ? Number(allDigits) : 0;
    const formatted = allDigits ? numericVal.toLocaleString('id-ID') : '';
    if (inputEl.value !== formatted) {
      inputEl.value = formatted;
      let newPos = 0;
      let seenDigits = 0;
      while (newPos < formatted.length && seenDigits < digitsBeforeCursor) {
        if (/\d/.test(formatted[newPos])) seenDigits++;
        newPos++;
      }
      try { inputEl.setSelectionRange(newPos, newPos); } catch (e) {}
    }
    return numericVal;
  }
  function rpInputHtml(id, val, opts) {
    const o = opts || {};
    const formatted = (Number(val) || 0) > 0 ? Math.round(Number(val)).toLocaleString('id-ID') : (o.zeroEmpty ? '' : '0');
    const extraOnInput = o.oninput ? (';' + o.oninput) : '';
    return `<div class="flex items-center rounded-xl border ${o.borderCls || 'border-slate-200 bg-slate-50'} overflow-hidden focus-within:ring-2 focus-within:ring-[#800000]">` +
      `<span class="px-2.5 py-2 bg-slate-200/70 text-[11px] font-black text-[#000080] select-none shrink-0">Rp</span>` +
      `<input type="text" inputmode="numeric" ${id ? `id="${esc(id)}"` : ''} value="${esc(formatted)}" placeholder="${esc(o.placeholder || '0')}" oninput="window.formatRpInputLive(this)${extraOnInput}" class="w-full min-w-0 px-2.5 py-2 bg-transparent ${o.inputCls || 'text-xs font-extrabold text-slate-900'} focus:outline-none" />` +
    `</div>`;
  }
  function rp(v) {
    return formatRupiah(v);
  }
  global.formatRupiah = formatRupiah;
  global.parseRupiah = parseRupiah;
  global.formatThousands = formatThousands;
  global.formatRpInputLive = formatRpInputLive;
  global.rpInputHtml = rpInputHtml;
  function fbSafeKey(k) {
    return String(k || 'unknown').trim().replace(/[.#$\[\]\/]/g, '_');
  }
  function normWa(p) {
    let d = String(p || '').replace(/[^\d]/g, '');
    if (d.startsWith('0')) d = '62' + d.slice(1);
    return d;
  }

  let toastTimer = null;
  function toast(msg, type) {
    const el = document.getElementById('pos-toast');
    if (!el) return;
    const cls = {
      success: 'bg-emerald-700 text-white border border-emerald-400',
      error: 'bg-rose-700 text-white border border-rose-400',
      warning: 'bg-amber-400 text-[#000080] border border-amber-600',
      info: 'bg-[#000080] text-[#FFD700] border border-[#FFD700]'
    };
    el.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[70] px-4 py-2.5 rounded-2xl text-xs font-extrabold shadow-xl max-w-[92vw] text-center ' + (cls[type] || cls.info);
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
  }

  function getPin() {
    try { return String(sessionStorage.getItem(SS_PIN) || '').trim(); } catch (e) { return ''; }
  }

  async function apiPost(payload) {
    const resp = await fetch(USAHA_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow'
    });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Respons server POS tidak valid.'); }
    if (!data || data.ok === false) throw new Error((data && data.error) || 'Permintaan POS gagal.');
    return data;
  }

  function compressChatImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Gagal membaca gambar.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Gambar tidak valid.'));
        img.onload = () => {
          let w = img.width; let h = img.height;
          if (w > 900) { h = Math.round((h * 900) / w); w = 900; }
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(cv.toDataURL('image/jpeg', 0.68));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* ==================== FIREBASE LIVE STREAMS ==================== */

  function initFirebase() {
    if (!global.firebase) return;
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    db = firebase.database();

    db.ref('.info/connected').on('value', (snap) => {
      state.fbConnected = Boolean(snap.val());
      if (state.fbConnected && state.authenticated) {
        registerStaffPresence();
      }
      if (state.authenticated) render();
    });

    db.ref('usaha_mq12/public/config').on('value', (snap) => {
      state.config = snap.val() || {};
      const incomingRbacVer = Math.floor(Number(state.config.RBAC_VERSION) || 0);
      if (state.authenticated && incomingRbacVer > 0 && state.rbacVersion > 0 && incomingRbacVer !== state.rbacVersion) {
        revalidateRbacSession(incomingRbacVer);
      }
      if (state.authenticated && state.tab === 'admin') render();
    });

    db.ref('usaha_mq12/orders_live').on('value', (snap) => {
      const prevCount = Object.keys(state.liveOrdersMap).length;
      state.liveOrdersMap = snap.val() || {};
      const nextCount = Object.keys(state.liveOrdersMap).length;
      if (state.authenticated) {
        if (nextCount > prevCount) {
          toast('Pesanan online baru masuk di antrean live!', 'info');
        }
        refreshDashboard(true);
      }
    });

    db.ref('usaha_mq12/chats').on('value', (snap) => {
      state.chatTree = snap.val() || {};
      if (state.authenticated && state.tab === 'chat') {
        render();
        setTimeout(() => {
          const b = document.getElementById('pos-chat-scroll');
          if (b) b.scrollTop = b.scrollHeight;
        }, 40);
      }
    });
  }

  /* ==================== PIN AUTH 2 LEVEL ==================== */

  function pressPinDigit(d) {
    if (state.pinLoading) return;
    if (d === 'CLR') state.pinInput = '';
    else if (d === 'DEL') state.pinInput = state.pinInput.slice(0, -1);
    else if (state.pinInput.length < 10) state.pinInput += String(d);
    state.pinError = '';
    render();
  }

  function registerStaffPresence() {
    if (!db || !state.authenticated) return;
    const sid = fbSafeKey(state.idStaf || ('STAFF_' + state.role));
    try {
      if (state.presenceRef) state.presenceRef.onDisconnect().cancel();
      const ref = db.ref('usaha_mq12/active_staff/' + sid);
      state.presenceRef = ref;
      ref.onDisconnect().remove();
      ref.set({
        id_staf: state.idStaf || sid,
        nama_staf: state.namaStaf || state.kasirNama || state.role,
        role: state.role,
        online: true,
        last_seen: Date.now()
      });
    } catch (e) {}
  }

  function clearStaffPresence() {
    try {
      if (state.presenceRef) {
        state.presenceRef.onDisconnect().cancel();
        state.presenceRef.remove();
        state.presenceRef = null;
      }
    } catch (e) {}
  }

  function hasPerm(permKey) {
    if (!state.authenticated) return false;
    return Array.isArray(state.permissions) && state.permissions.indexOf(permKey) !== -1;
  }

  function hasAnyAdminPerm() {
    return hasPerm('POS_CATALOG_COURIER') || hasPerm('POS_STORE_THEME_FLOW') || hasPerm('POS_FINANCE_BAROKAHAN') || hasPerm('POS_DELETE_SENSITIVE');
  }

  async function revalidateRbacSession(targetVer) {
    if (state.rbacChecking || !state.authenticated) return;
    const pin = getPin();
    if (!pin) return;
    state.rbacChecking = true;
    try {
      const resp = await fetch(USAHA_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'verifyPin', pin: pin }),
        redirect: 'follow'
      });
      const res = JSON.parse(await resp.text());
      const perms = Array.isArray(res.permissions)
        ? res.permissions
        : (res.role === 'ADMIN' ? Object.keys(PERM_LABELS) : (res.valid ? ['POS_ACCESS'] : []));
      if (!res || !res.valid || res.revoked || perms.indexOf('POS_ACCESS') === -1) {
        state.rbacChecking = false;
        logoutPos('Akses POS (POS_ACCESS) Anda telah dicabut oleh RBAC Pusat MQ12.');
        return;
      }
      state.role = res.role || state.role;
      state.permissions = perms;
      state.rbacVersion = Math.floor(Number(res.rbac_version || targetVer || state.rbacVersion || 1));
      sessionStorage.setItem(SS_ROLE, state.role);
      sessionStorage.setItem(SS_PERMS, JSON.stringify(state.permissions));
      sessionStorage.setItem(SS_RBAC_VER, String(state.rbacVersion));
      if (state.tab === 'admin' && !hasAnyAdminPerm()) state.tab = 'queue';
      if (targetVer) toast(`Izin RBAC diperbarui otomatis dari MQ12 (v${state.rbacVersion}).`, 'info');
      render();
    } catch (e) {}
    state.rbacChecking = false;
  }

  async function submitPinLogin() {
    if (!state.pinInput || state.pinLoading) return;
    state.pinLoading = true;
    state.pinError = '';
    render();
    try {
      const resp = await fetch(USAHA_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'verifyPin', pin: state.pinInput }),
        redirect: 'follow'
      });
      const res = JSON.parse(await resp.text());
      if (!res || !res.valid) {
        state.pinLoading = false;
        state.pinError = (res && res.error) || 'PIN tidak valid. Periksa kembali PIN Kasir / Admin.';
        state.pinInput = '';
        render();
        return;
      }
      const perms = Array.isArray(res.permissions)
        ? res.permissions
        : (res.role === 'ADMIN' ? Object.keys(PERM_LABELS) : ['POS_ACCESS']);
      if (perms.indexOf('POS_ACCESS') === -1) {
        state.pinLoading = false;
        state.pinError = 'Akses POS (POS_ACCESS) untuk akun ini sedang dinonaktifkan di RBAC Pusat MQ12.';
        state.pinInput = '';
        render();
        return;
      }
      const idStaf = String(res.id_staf || ('MASTER_' + res.role));
      const namaStaf = String(res.nama_staf || (res.role === 'ADMIN' ? 'Admin Usaha' : 'Kasir MQ12'));
      const rbacVer = Math.floor(Number(res.rbac_version) || 1);
      sessionStorage.setItem(SS_PIN, state.pinInput);
      sessionStorage.setItem(SS_ROLE, res.role);
      sessionStorage.setItem(SS_ID_STAF, idStaf);
      sessionStorage.setItem(SS_NAMA_STAF, namaStaf);
      sessionStorage.setItem(SS_PERMS, JSON.stringify(perms));
      sessionStorage.setItem(SS_RBAC_VER, String(rbacVer));
      state.authenticated = true;
      state.role = res.role;
      state.idStaf = idStaf;
      state.namaStaf = namaStaf;
      state.permissions = perms;
      state.rbacVersion = rbacVer;
      state.activeShift = res.active_shift || null;
      state.pinInput = '';
      state.pinLoading = false;
      state.kasirNama = namaStaf;
      localStorage.setItem(LS.KASIR_NAME, namaStaf);
      registerStaffPresence();
      toast(`Login berhasil: ${namaStaf} (${res.role} • RBAC v${rbacVer})`, 'success');
      await refreshDashboard(true);
    } catch (e) {
      state.pinLoading = false;
      state.pinError = e.message || 'Gagal verifikasi PIN.';
      render();
    }
  }

  function logoutPos(reasonMsg) {
    clearStaffPresence();
    PosNotificationManager.detach();
    sessionStorage.removeItem(SS_PIN);
    sessionStorage.removeItem(SS_ROLE);
    sessionStorage.removeItem(SS_ID_STAF);
    sessionStorage.removeItem(SS_NAMA_STAF);
    sessionStorage.removeItem(SS_PERMS);
    sessionStorage.removeItem(SS_RBAC_VER);
    state.authenticated = false;
    state.role = '';
    state.idStaf = '';
    state.namaStaf = '';
    state.permissions = [];
    state.rbacVersion = 0;
    state.pinInput = '';
    state.pinError = typeof reasonMsg === 'string' ? reasonMsg : '';
    render();
    toast(typeof reasonMsg === 'string' && reasonMsg ? reasonMsg : 'Sesi POS dikunci.', typeof reasonMsg === 'string' && reasonMsg ? 'error' : 'info');
  }

  /* ==================== DASHBOARD & ORDER QUEUE ==================== */

  async function refreshDashboard(silent) {
    const pin = getPin();
    if (!pin) return;
    state.dashLoading = true;
    if (!silent) render();
    try {
      const res = await apiPost({ action: 'getPosDashboard', pin: pin });
      state.activeShift = res.active_shift || null;
      state.todayStats = res.today_stats || state.todayStats;
      state.queues = res.queues || state.queues;
      state.skuCatalog = res.sku_catalog || [];
      state.lowStockAlerts = res.low_stock_alerts || [];
      if (res.pending_mitra_count !== undefined) state.pendingMitraCount = Number(res.pending_mitra_count) || 0;
      if (state.activeShift) localStorage.setItem(LS.LAST_SHIFT, JSON.stringify(state.activeShift));
      PosNotificationManager.bind();
      if (!silent) toast('Data dashboard POS diperbarui.', 'success');
    } catch (e) {
      if (!silent) toast(e.message || 'Gagal memuat dashboard POS.', 'error');
    }
    state.dashLoading = false;
    render();
  }

  function openProofModal(orderId, proofUrl, totalBayar, customerNama) {
    const root = document.getElementById('pos-modal-root');
    if (!root) return;
    root.innerHTML = `
      <div class="w-full max-w-md bg-white rounded-3xl overflow-hidden shadow-2xl">
        <div class="pos-grad text-white p-4 flex items-center justify-between border-b-2 border-[#FFD700]">
          <div>
            <div class="text-[10px] font-black text-[#FFD700]">BUKTI PEMBAYARAN</div>
            <div class="text-xs font-mono font-bold">${esc(orderId)} • ${esc(customerNama)}</div>
          </div>
          <button type="button" onclick="window.I10Pos.closeModal()" class="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center cursor-pointer"><i class="fas fa-times"></i></button>
        </div>
        <div class="p-4 space-y-3 text-center">
          <div class="text-sm font-black text-[#800000]">Nominal Tagihan: ${esc(rp(totalBayar))}</div>
          ${proofUrl ? `<a href="${esc(proofUrl)}" target="_blank" rel="noopener"><img src="${esc(proofUrl)}" alt="Bukti Bayar" class="max-h-80 mx-auto rounded-2xl border border-slate-200 shadow-xs object-contain" /></a>` : '<div class="py-8 text-xs text-slate-400">Belum ada gambar bukti bayar.</div>'}
          <div class="grid grid-cols-2 gap-2 pt-2">
            <button type="button" onclick="window.I10Pos.verifyOrder('${esc(orderId)}','APPROVE')" class="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer"><i class="fas fa-check mr-1"></i>Setujui (APPROVE)</button>
            <button type="button" onclick="window.I10Pos.promptRejectOrder('${esc(orderId)}')" class="py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer"><i class="fas fa-xmark mr-1"></i>Tolak (REJECT)</button>
          </div>
        </div>
      </div>`;
    root.classList.remove('hidden');
  }

  function promptRejectOrder(orderId) {
    const alasan = global.prompt('Masukkan alasan penolakan bukti bayar untuk ' + orderId + ':', 'Nominal tidak sesuai / bukti buram');
    if (alasan === null) return;
    verifyOrder(orderId, 'REJECT', alasan.trim());
  }

  async function verifyOrder(orderId, decision, catatan, nextStatus) {
    closeModal();
    toast(`Memproses ${decision} untuk ${orderId}...`, 'info');
    try {
      const payload = {
        action: 'verifyOrderPayment',
        pin: getPin(),
        order_id: orderId,
        decision: decision,
        catatan_kasir: catatan || '',
        kasir_nama: state.kasirNama || state.role
      };
      if (nextStatus) payload.next_status = nextStatus;
      await apiPost(payload);
      toast(`Order ${orderId} berhasil di-${decision}!`, 'success');
      await refreshDashboard(true);
    } catch (e) {
      toast(e.message || `Gagal ${decision} order.`, 'error');
    }
  }

  async function updateOrderStatus(orderId, newStatus) {
    let resi = undefined;
    if (newStatus === 'Dikirim/Siap') {
      const inp = global.prompt('Masukkan No. Resi Ekspedisi (kosongkan jika Kurir Lokal / Ambil Sendiri):', '');
      if (inp === null) return;
      resi = inp.trim();
    }
    try {
      await apiPost({
        action: 'updateOrderStatus',
        pin: getPin(),
        order_id: orderId,
        status_order: newStatus,
        resi_pengiriman: resi,
        kasir_nama: state.kasirNama || state.role
      });
      toast(`Status ${orderId} diperbarui -> ${newStatus}.`, 'success');
      await refreshDashboard(true);
    } catch (e) {
      toast(e.message || 'Gagal update status.', 'error');
    }
  }

  function buildWaNotifyLink(ord) {
    const phone = normWa(ord.customer_wa);
    const msg = `Assalamu'alaikum Kak ${ord.customer_nama || ''},\nInfo pesanan *${ord.order_id}* (${ord.kategori_order || 'Usaha MQ12'}):\nStatus saat ini: *${ord.status_order}*\nTotal: *${rp(ord.total_bayar)}*${ord.resi_pengiriman ? `\nNo. Resi: *${ord.resi_pengiriman}*` : ''}\nTerima kasih telah berbelanja di I10 Store MQ12!`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
  }

  /* ==================== WALK-IN POS & SHIFT ==================== */

  function addPosItem(skuId) {
    const sku = state.skuCatalog.find((s) => s.sku_id === skuId);
    if (!sku) return;
    if (sku.stok_tersedia <= 0) { toast('Stok tersedia habis.', 'error'); return; }
    const ex = state.posCart.find((c) => c.sku_id === skuId);
    if (ex) {
      if (ex.qty + 1 > sku.stok_tersedia) { toast(`Maksimal stok ${sku.stok_tersedia}.`, 'warning'); return; }
      ex.qty += 1;
    } else {
      state.posCart.push({ ...sku, qty: 1 });
    }
    render();
  }

  function updatePosQty(skuId, delta) {
    const idx = state.posCart.findIndex((c) => c.sku_id === skuId);
    if (idx === -1) return;
    const next = state.posCart[idx].qty + delta;
    if (next <= 0) state.posCart.splice(idx, 1);
    else if (next <= state.posCart[idx].stok_tersedia) state.posCart[idx].qty = next;
    render();
  }

  function getPosTotal() {
    const sub = state.posCart.reduce((a, b) => a + b.harga_jual * b.qty, 0);
    const disc = Math.max(0, Math.min(sub, Number(state.posDiskon) || 0));
    const total = Math.max(0, sub - disc);
    const cash = state.posPaymentMethod === 'TUNAI' ? Math.max(0, Number(state.posCashReceived) || 0) : total;
    const change = Math.max(0, cash - total);
    return { sub, disc, total, cash, change };
  }

  async function submitPosDirectSale() {
    if (!state.posCart.length || state.posSubmitting) return;
    const t = getPosTotal();
    if (state.posPaymentMethod === 'TUNAI' && t.cash < t.total) {
      toast('Uang tunai diterima kurang dari total belanja.', 'warning');
      return;
    }
    state.posSubmitting = true;
    render();
    try {
      const res = await apiPost({
        action: 'createPosDirectSale',
        pin: getPin(),
        idempotency_key: 'POS-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
        customer_nama: state.posCustomerName || 'Pelanggan Walk-In',
        metode_bayar: state.posPaymentMethod,
        diskon_nominal: t.disc,
        uang_diterima: t.cash,
        kasir_nama: state.kasirNama || state.role,
        shift_id: state.activeShift ? state.activeShift.shift_id : '',
        items: state.posCart.map((c) => ({ sku_id: c.sku_id, qty: c.qty }))
      });

      const receipt = {
        order_id: res.order_id,
        waktu: new Date().toLocaleString('id-ID') + ' WIB',
        kasir: state.kasirNama || state.role,
        customer: state.posCustomerName || 'Pelanggan Walk-In',
        metode: state.posPaymentMethod,
        subtotal: t.sub,
        diskon: t.disc,
        total: t.total,
        diterima: t.cash,
        kembalian: res.uang_kembalian,
        items: state.posCart.map((c) => ({ nama: `${c.nama_produk} (${c.nama_varian})`, qty: c.qty, harga: c.harga_jual, sub: c.harga_jual * c.qty }))
      };
      state.lastReceipt = receipt;
      localStorage.setItem(LS.LAST_RECEIPT, JSON.stringify(receipt));
      state.posCart = [];
      state.posDiskon = 0;
      state.posCashReceived = 0;
      state.posCustomerName = '';
      state.posSubmitting = false;
      toast(`Transaksi ${res.order_id} selesai! Kembalian: ${rp(res.uang_kembalian)}`, 'success');
      printReceipt(receipt);
      await refreshDashboard(true);
    } catch (e) {
      state.posSubmitting = false;
      toast(e.message || 'Gagal menyimpan penjualan POS.', 'error');
      render();
    }
  }

  function printReceipt(receiptObj) {
    const r = receiptObj || state.lastReceipt;
    if (!r) { toast('Belum ada struk transaksi.', 'info'); return; }
    const w = window.open('', '_blank', 'width=360,height=600');
    if (!w) { toast('Izinkan popup browser untuk mencetak struk.', 'warning'); return; }
    w.document.open();
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Struk ${esc(r.order_id)}</title>
      <style>body{font-family:monospace;font-size:12px;width:58mm;margin:0 auto;padding:8px;color:#000}hr{border:0;border-top:1px dashed #000;margin:6px 0}.r{display:flex;justify-content:space-between}.c{text-align:center}.b{font-weight:bold}</style>
    </head><body>
      <div class="c b">USAHA &amp; POS MQ12</div>
      <div class="c" style="font-size:10px">${esc(r.waktu)}</div>
      <div class="c" style="font-size:10px">${esc(r.order_id)} | Kasir: ${esc(r.kasir)}</div>
      <hr>
      ${r.items.map((it) => `<div>${esc(it.nama)}</div><div class="r"><span>${it.qty} x ${esc(formatRupiah(it.harga))}</span><span>${esc(formatRupiah(it.sub))}</span></div>`).join('')}
      <hr>
      <div class="r"><span>Subtotal</span><span>${rp(r.subtotal)}</span></div>
      ${r.diskon ? `<div class="r"><span>Diskon</span><span>-${rp(r.diskon)}</span></div>` : ''}
      <div class="r b"><span>TOTAL</span><span>${rp(r.total)}</span></div>
      <div class="r"><span>Bayar (${esc(r.metode)})</span><span>${rp(r.diterima)}</span></div>
      <div class="r b"><span>Kembali</span><span>${rp(r.kembalian)}</span></div>
      <hr>
      <div class="c" style="font-size:10px">Terima kasih! Jazakumullahu khairan.</div>
      <script>window.onload=function(){setTimeout(function(){window.print()},200)}<\/script>
    </body></html>`);
    w.document.close();
  }

  async function manageShift(mode) {
    try {
      if (mode === 'OPEN') {
        const nama = String(((document.getElementById('sh-nama') || {}).value) || state.namaStaf || state.kasirNama || state.role).trim();
        const saldo = parseRupiah((document.getElementById('sh-saldo-awal') || {}).value);
        localStorage.setItem(LS.KASIR_NAME, nama);
        state.kasirNama = nama;
        await apiPost({ action: 'manageShiftPos', pin: getPin(), mode: 'OPEN', kasir_nama: nama, saldo_awal_tunai: saldo });
        toast('Shift kasir berhasil DIBUKA!', 'success');
      } else if (mode === 'CLOSE') {
        const aktual = parseRupiah((document.getElementById('sh-saldo-aktual') || {}).value);
        const cat = String(((document.getElementById('sh-catatan') || {}).value) || '').trim();
        const res = await apiPost({ action: 'manageShiftPos', pin: getPin(), mode: 'CLOSE', saldo_akhir_aktual: aktual, catatan_shift: cat });
        toast(`Shift ditutup! Selisih kas: ${rp(res.shift.selisih_kas)}`, 'success');
      }
      await refreshDashboard(true);
    } catch (e) {
      toast(e.message || 'Gagal mengelola shift kasir.', 'error');
    }
  }

  /* ==================== CHAT INBOX (4 KATEGORI) ==================== */

  function selectChatThread(cat, wa) {
    state.activeChatCat = cat;
    state.activeChatWa = wa;
    if (db) {
      db.ref(`usaha_mq12/chats/${fbSafeKey(cat)}/${wa}/unread_admin`).set(false).catch(() => {});
    }
    render();
  }

  async function sendPosChatReply(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const inp = document.getElementById('pos-chat-input');
    const txt = inp ? inp.value.trim() : '';
    if (!txt || !state.activeChatWa || !db) return;
    const catKey = fbSafeKey(state.activeChatCat);
    const ref = db.ref(`usaha_mq12/chats/${catKey}/${state.activeChatWa}`);
    const now = Date.now();
    await ref.child('messages').push({
      sender: 'admin',
      sender_name: state.kasirNama || state.role,
      text: txt,
      photo_url: '',
      ts: now
    });
    await ref.update({ last_message: txt, last_ts: now, unread_admin: false });
    if (inp) inp.value = '';
  }

  async function sendPosChatPhoto(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file || !state.activeChatWa || !db) return;
    toast('Mengunggah foto balasan chat...', 'info');
    try {
      const dataUrl = await compressChatImage(file);
      const res = await apiPost({
        action: 'uploadChatPhoto',
        image_base64: dataUrl,
        file_base64: dataUrl,
        mime_type: 'image/jpeg',
        file_name: `POS_CHAT_${state.activeChatWa}_${Date.now()}.jpg`
      });
      const catKey = fbSafeKey(state.activeChatCat);
      const ref = db.ref(`usaha_mq12/chats/${catKey}/${state.activeChatWa}`);
      const now = Date.now();
      await ref.child('messages').push({
        sender: 'admin',
        sender_name: state.kasirNama || state.role,
        text: '[Foto dari Kasir]',
        photo_url: res.foto_chat_url,
        ts: now
      });
      await ref.update({ last_message: '📷 Foto', last_ts: now, unread_admin: false });
      toast('Foto balasan terkirim!', 'success');
    } catch (e) {
      toast(e.message || 'Gagal kirim foto.', 'error');
    }
    inputEl.value = '';
  }

  /* ==================== RENDERERS ==================== */

  function closeModal() {
    state.notifDrawerOpen = false;
    const r = document.getElementById('pos-modal-root');
    if (r) { r.innerHTML = ''; r.classList.add('hidden'); }
  }

  function renderPinGate() {
    const dots = '•'.repeat(state.pinInput.length) || 'Masukkan PIN';
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'DEL'];
    return `
      <div class="min-h-screen pos-grad flex items-center justify-center p-4">
        <div class="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl border-2 border-[#FFD700] space-y-5">
          <div class="text-center space-y-1">
            <div class="w-14 h-14 mx-auto rounded-2xl pos-grad text-[#FFD700] border-2 border-[#FFD700] flex items-center justify-center text-xl font-black shadow">POS</div>
            <h1 class="text-lg font-black text-[#000080]">I10 POS • Kasir &amp; Admin MQ12</h1>
            <p class="text-[11px] text-slate-500 font-semibold">Gerbang Quick PIN 2 Level (Kasir / Admin Usaha)</p>
          </div>

          <div class="rounded-2xl py-3.5 px-4 bg-slate-100 border border-slate-200 text-center text-xl font-black tracking-[0.35em] ${state.pinInput ? 'text-[#800000]' : 'text-slate-400 tracking-normal text-xs'}">
            ${dots}
          </div>

          ${state.pinError ? `<div class="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5 text-center">${esc(state.pinError)}</div>` : ''}

          <div class="grid grid-cols-3 gap-2.5">
            ${keys.map((k) => `
              <button type="button" onclick="window.I10Pos.pressPinDigit('${k}')" class="h-14 rounded-2xl text-base font-black transition-all active:scale-95 cursor-pointer ${k === 'CLR' ? 'bg-rose-50 text-rose-700 border border-rose-200 text-xs' : (k === 'DEL' ? 'bg-amber-50 text-amber-800 border border-amber-200 text-xs' : 'bg-slate-50 hover:bg-slate-100 text-[#000080] border border-slate-200 shadow-xs')}">
                ${k === 'DEL' ? '<i class="fas fa-delete-left"></i>' : k}
              </button>
            `).join('')}
          </div>

          <button type="button" ${state.pinLoading ? 'disabled' : ''} onclick="window.I10Pos.submitPinLogin()" class="w-full py-3.5 rounded-2xl pos-grad text-[#FFD700] text-sm font-black border-2 border-[#FFD700] shadow-lg cursor-pointer">
            <i class="fas ${state.pinLoading ? 'fa-spinner fa-spin' : 'fa-right-to-bracket'} mr-1.5"></i>${state.pinLoading ? 'Memverifikasi...' : 'Masuk I10 POS'}
          </button>
        </div>
      </div>`;
  }

  function renderQueueTab() {
    const q = state.queues;
    const allActive = [
      ...(q.menunggu_verifikasi || []),
      ...(q.menunggu_bayar || []),
      ...(q.diproses || []),
      ...(q.dikirim_siap || []),
      ...(q.bukti_ditolak || [])
    ];

    return `
      <div class="space-y-4">
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#800000] shadow-xs"><div class="text-[10px] font-extrabold text-slate-500 uppercase">Perlu Verifikasi</div><div class="text-2xl font-black text-[#800000]">${(q.menunggu_verifikasi || []).length}</div></div>
          <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#000080] shadow-xs"><div class="text-[10px] font-extrabold text-slate-500 uppercase">Sedang Diproses</div><div class="text-2xl font-black text-[#000080]">${(q.diproses || []).length + (q.dikirim_siap || []).length}</div></div>
          <div class="bg-white rounded-2xl p-3.5 border-t-4 border-emerald-600 shadow-xs"><div class="text-[10px] font-extrabold text-slate-500 uppercase">Omzet Murni Hari Ini</div><div class="text-lg font-black text-emerald-700">${esc(rp(state.todayStats.omzet_murni))}</div></div>
          <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#FFD700] shadow-xs"><div class="text-[10px] font-extrabold text-slate-500 uppercase">Titipan Ongkir Hari Ini</div><div class="text-lg font-black text-amber-700">${esc(rp(state.todayStats.dana_titipan_ongkir))}</div></div>
        </div>

        ${allActive.length === 0 ? `
          <div class="bg-white rounded-3xl p-10 text-center border border-slate-200 text-xs font-bold text-slate-400">
            <i class="fas fa-check-double text-3xl text-emerald-400 mb-2"></i>
            <div>Belum ada antrean pesanan online aktif saat ini.</div>
          </div>
        ` : `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            ${allActive.map((ord) => {
              const isFoodOrd = getCategoryDisplayName(ord.kategori_order) === 'Makanan';
              const isUnpaidOrd = ['Menunggu Verifikasi', 'Menunggu Bayar', 'MENUNGGU_PEMBAYARAN', 'Bukti Ditolak'].includes(ord.status_order);
              return `
              <div class="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <div class="text-xs font-mono font-black text-[#000080]">${esc(ord.order_id)}</div>
                    <div class="text-xs font-extrabold text-slate-800">${esc(ord.customer_nama)} &bull; <span class="text-slate-500">${esc(getCategoryDisplayName(ord.kategori_order))}</span>${ord.nama_lapak && ord.id_lapak !== 'LAPAK_PUSAT' ? ` &bull; <span class="text-[#800000]">${esc(ord.nama_lapak)}</span>` : ''}</div>
                    <div class="text-[11px] text-slate-500">${esc(ord.metode_pengiriman)} ${esc(ord.kurir_nama || '')} ${esc(ord.kurir_layanan || '')}</div>
                  </div>
                  <span class="px-2.5 py-1 rounded-full text-[10px] font-black ${ord.status_order === 'Menunggu Verifikasi' ? 'bg-amber-400 text-[#000080]' : (ord.status_order === 'Bukti Ditolak' ? 'bg-rose-600 text-white' : 'pos-grad text-[#FFD700]')}">${esc(ord.status_order)}</span>
                </div>

                <div class="text-xs bg-slate-50 rounded-xl p-2.5 space-y-1.5 border border-slate-100">
                  ${(ord.items || []).map((it) => `
                    <div>
                      <div class="flex justify-between"><span>${esc(it.nama_produk)} (${esc(it.nama_varian)}) x${it.qty}</span><span class="font-bold">${esc(rp(it.subtotal))}</span></div>
                      ${it.catatan_item ? `<div class="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mt-0.5 inline-block"><i class="fas fa-pen-to-square mr-1"></i>${esc(it.catatan_item)}</div>` : ''}
                    </div>
                  `).join('')}
                  <div class="flex justify-between font-black text-[#800000] pt-1 border-t border-slate-200">
                    <span>Total Bayar ${ord.is_ongkir_passthrough === 'YA' ? '(+Titipan Ongkir)' : ''}</span>
                    <span>${esc(rp(ord.total_bayar))}</span>
                  </div>
                </div>

                <div class="flex flex-wrap gap-1.5">
                  ${ord.bukti_bayar_url ? `<button type="button" onclick="window.I10Pos.openProofModal('${esc(ord.order_id)}','${esc(ord.bukti_bayar_url)}',${Number(ord.total_bayar) || 0},'${esc(ord.customer_nama)}')" class="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-900 text-[11px] font-extrabold cursor-pointer"><i class="fas fa-image mr-1"></i>Lihat Bukti</button>` : ''}
                  ${isUnpaidOrd ? (isFoodOrd ? `
                    <button type="button" disabled title="Terkunci sebelum lunas" class="px-2.5 py-1.5 rounded-xl bg-slate-200 text-slate-400 text-[11px] font-extrabold cursor-not-allowed"><i class="fas fa-lock mr-1"></i>Terima &amp; Masak</button>
                    <button type="button" onclick="window.I10Pos.verifyOrder('${esc(ord.order_id)}','APPROVE','','SEDANG_DIMASAK')" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-extrabold cursor-pointer"><i class="fas fa-fire-burner mr-1"></i>Verifikasi Lunas &amp; Masak</button>
                    <button type="button" onclick="window.I10Pos.promptRejectOrder('${esc(ord.order_id)}')" class="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-extrabold cursor-pointer"><i class="fas fa-xmark mr-1"></i>Tolak</button>
                  ` : `
                    <button type="button" onclick="window.I10Pos.verifyOrder('${esc(ord.order_id)}','APPROVE')" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-extrabold cursor-pointer"><i class="fas fa-check mr-1"></i>Setujui</button>
                    <button type="button" onclick="window.I10Pos.promptRejectOrder('${esc(ord.order_id)}')" class="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-extrabold cursor-pointer"><i class="fas fa-xmark mr-1"></i>Tolak</button>
                  `) : (isFoodOrd ? `
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','SIAP_DIAMBIL')" class="px-2.5 py-1.5 rounded-xl bg-blue-100 text-[#000080] text-[11px] font-extrabold cursor-pointer">Siap Diambil</button>
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','DIANTAR_KURIR')" class="px-2.5 py-1.5 rounded-xl bg-amber-100 text-amber-900 text-[11px] font-extrabold cursor-pointer">Kirim Kurir</button>
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','SELESAI')" class="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-extrabold cursor-pointer">Selesai</button>
                  ` : `
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','Diproses')" class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[11px] font-extrabold cursor-pointer">Diproses</button>
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','Dikirim/Siap')" class="px-2.5 py-1.5 rounded-xl bg-blue-100 text-[#000080] text-[11px] font-extrabold cursor-pointer">Dikirim/Siap</button>
                    <button type="button" onclick="window.I10Pos.updateOrderStatus('${esc(ord.order_id)}','Selesai')" class="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-extrabold cursor-pointer">Selesai</button>
                  `)}
                  <a href="${buildWaNotifyLink(ord)}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-xl bg-green-600 text-white text-[11px] font-extrabold ml-auto"><i class="fab fa-whatsapp mr-1"></i>Notif WA</a>
                </div>
              </div>`;
            }).join('')}
          </div>
        `}
      </div>`;
  }

  function renderPosTab() {
    const q = state.posSearch.toLowerCase().trim();
    const skus = state.skuCatalog.filter((s) => {
      if (!s.is_aktif) return false;
      if (state.posCat !== 'ALL' && String(s.kategori).toLowerCase() !== state.posCat.toLowerCase()) return false;
      if (q && !(String(s.nama_produk).toLowerCase().includes(q) || String(s.nama_varian).toLowerCase().includes(q) || String(s.barcode).includes(q))) return false;
      return true;
    });
    const t = getPosTotal();

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div class="lg:col-span-7 space-y-3">
          <div class="bg-white rounded-2xl p-3 border border-slate-200 flex flex-wrap gap-2">
            <input type="search" value="${esc(state.posSearch)}" oninput="window.I10Pos.setPosSearch(this.value)" placeholder="Cari nama produk / scan barcode..." class="flex-1 min-w-[180px] px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            <div class="flex gap-1 overflow-x-auto no-scrollbar">
              ${['ALL', ...CHAT_CATS].map((c) => `<button type="button" onclick="window.I10Pos.setPosCat('${esc(c)}')" class="px-3 py-1.5 rounded-xl text-[11px] font-extrabold cursor-pointer ${state.posCat === c ? 'pos-grad text-[#FFD700]' : 'bg-slate-100 text-slate-700'}">${esc(getCategoryDisplayName(c))}</button>`).join('')}
            </div>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[65vh] overflow-y-auto pr-0.5">
            ${skus.map((s) => `
              <button type="button" ${s.stok_tersedia <= 0 ? 'disabled' : ''} onclick="window.I10Pos.addPosItem('${esc(s.sku_id)}')" class="text-left bg-white rounded-2xl p-3 border border-slate-200 hover:border-[#800000] shadow-xs transition-all cursor-pointer ${s.stok_tersedia <= 0 ? 'opacity-45' : ''}">
                <div class="text-[10px] font-extrabold text-[#000080]">${esc(getCategoryDisplayName(s.kategori))} &bull; Stok ${s.stok_tersedia}</div>
                <div class="text-xs font-black text-slate-900 mt-0.5 line-clamp-2">${esc(s.nama_produk)}</div>
                <div class="text-[10px] text-slate-500">${esc(s.nama_varian)}</div>
                <div class="text-sm font-black text-[#800000] mt-1.5">${esc(rp(s.harga_jual))}</div>
              </button>
            `).join('')}
          </div>
        </div>

        <div class="lg:col-span-5 bg-white rounded-3xl p-4 border border-slate-200 shadow-sm flex flex-col justify-between space-y-3">
          <div class="space-y-2.5">
            <div class="flex items-center justify-between border-b border-slate-100 pb-2">
              <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-cash-register text-[#800000] mr-1.5"></i>Keranjang Kasir</h3>
              ${state.lastReceipt ? `<button type="button" onclick="window.I10Pos.printReceipt()" class="text-[11px] font-extrabold text-[#800000] cursor-pointer"><i class="fas fa-print mr-1"></i>Cetak Ulang Struk</button>` : ''}
            </div>

            <div class="space-y-1.5 max-h-56 overflow-y-auto">
              ${state.posCart.length === 0 ? '<div class="py-8 text-center text-xs text-slate-400 font-bold">Klik produk di sebelah kiri untuk mulai transaksi.</div>' : state.posCart.map((c) => `
                <div class="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <div class="min-w-0 flex-1"><div class="font-extrabold truncate">${esc(c.nama_produk)}</div><div class="text-[10px] text-slate-500">${esc(c.nama_varian)} @ ${esc(rp(c.harga_jual))}</div></div>
                  <div class="flex items-center gap-1">
                    <button type="button" onclick="window.I10Pos.updatePosQty('${esc(c.sku_id)}',-1)" class="w-6 h-6 rounded bg-white border font-black cursor-pointer">-</button>
                    <span class="w-5 text-center font-black">${c.qty}</span>
                    <button type="button" onclick="window.I10Pos.updatePosQty('${esc(c.sku_id)}',1)" class="w-6 h-6 rounded pos-grad text-[#FFD700] font-black cursor-pointer">+</button>
                  </div>
                </div>
              `).join('')}
            </div>

            <div class="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100">
              <input type="text" value="${esc(state.posCustomerName)}" oninput="window.I10Pos.setPosFieldSilent('posCustomerName', this.value)" placeholder="Nama Pembeli (opsional)" class="px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold" />
              ${rpInputHtml('pos-diskon-inp', state.posDiskon, { placeholder: 'Diskon', oninput: "window.I10Pos.onPosMoneyInput('posDiskon', this.value)" })}
            </div>

            <div class="grid grid-cols-3 gap-1.5">
              ${['TUNAI', 'QRIS', 'TRANSFER'].map((m) => `<button type="button" onclick="window.I10Pos.setPosField('posPaymentMethod','${m}')" class="py-2 rounded-xl text-xs font-black border cursor-pointer ${state.posPaymentMethod === m ? 'pos-grad text-[#FFD700] border-[#FFD700]' : 'bg-slate-50 text-slate-700 border-slate-200'}">${m}</button>`).join('')}
            </div>

            ${state.posPaymentMethod === 'TUNAI' ? `
              <div class="space-y-1.5">
                ${rpInputHtml('pos-cash-inp', state.posCashReceived, { zeroEmpty: true, placeholder: 'Uang Tunai Diterima', borderCls: 'border-amber-300 bg-amber-50', inputCls: 'text-sm font-black text-[#000080]', oninput: "window.I10Pos.onPosMoneyInput('posCashReceived', this.value)" })}
                <div class="flex flex-wrap gap-1.5">
                  ${[t.total, 20000, 50000, 100000].map((v) => `<button type="button" onclick="window.I10Pos.setPosField('posCashReceived', ${v})" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[10px] font-extrabold cursor-pointer">${esc(rp(v))}</button>`).join('')}
                </div>
              </div>
            ` : ''}
          </div>

          <div class="space-y-2 pt-2 border-t border-slate-200">
            <div class="flex justify-between text-sm font-black text-[#800000]"><span>TOTAL BAYAR</span><span id="pos-total-display">${esc(rp(t.total))}</span></div>
            ${state.posPaymentMethod === 'TUNAI' ? `<div class="flex justify-between text-xs font-extrabold text-emerald-700"><span>Kembalian</span><span id="pos-change-display">${esc(rp(t.change))}</span></div>` : ''}
            <button type="button" ${!state.posCart.length || state.posSubmitting ? 'disabled' : ''} onclick="window.I10Pos.submitPosDirectSale()" class="w-full py-3 rounded-2xl pos-grad text-[#FFD700] text-xs sm:text-sm font-black border-2 border-[#FFD700] shadow-lg cursor-pointer disabled:opacity-45">
              <i class="fas ${state.posSubmitting ? 'fa-spinner fa-spin' : 'fa-receipt'} mr-1.5"></i>${state.posSubmitting ? 'Menyimpan...' : 'Bayar & Cetak Struk'}
            </button>
          </div>
        </div>
      </div>`;
  }

  function renderShiftTab() {
    const sh = state.activeShift;
    return `
      <div class="max-w-xl bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-clock text-[#800000] mr-1.5"></i>Manajemen Shift Kasir POS</h3>
            <p class="text-[11px] text-slate-500">Buka kasir sebelum mulai berjualan dan rekonsiliasi uang tunai saat tutup shift.</p>
          </div>
          <span class="px-3 py-1 rounded-full text-xs font-black ${sh ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}">${sh ? 'SHIFT OPEN' : 'TUTUP'}</span>
        </div>

        ${!sh ? `
          <div class="space-y-3">
            <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Nama Kasir</label><input type="text" id="sh-nama" value="${esc(state.namaStaf || state.kasirNama)}" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Saldo Awal Laci Tunai</label>${rpInputHtml('sh-saldo-awal', 200000)}</div>
            <button type="button" onclick="window.I10Pos.manageShift('OPEN')" class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] cursor-pointer">Buka Shift Kasir Sekarang</button>
          </div>
        ` : `
          <div class="rounded-2xl p-4 bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
            <div class="flex justify-between"><span>Shift ID</span><strong class="font-mono">${esc(sh.shift_id)}</strong></div>
            <div class="flex justify-between"><span>Kasir</span><strong>${esc(sh.kasir_nama)}</strong></div>
            <div class="flex justify-between"><span>Saldo Awal Tunai</span><strong>${esc(rp(sh.saldo_awal_tunai))}</strong></div>
            <div class="flex justify-between"><span>Penjualan Tunai</span><strong>${esc(rp(sh.total_penjualan_tunai))}</strong></div>
            <div class="flex justify-between"><span>Penjualan Non-Tunai</span><strong>${esc(rp(sh.total_penjualan_nontunai))}</strong></div>
            <div class="flex justify-between text-sm font-black text-[#000080] pt-1.5 border-t border-slate-200"><span>Saldo Akhir Sistem (Tunai)</span><span>${esc(rp(sh.saldo_akhir_sistem))}</span></div>
          </div>
          <div class="space-y-2.5">
            <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Uang Tunai Aktual di Laci</label>${rpInputHtml('sh-saldo-aktual', sh.saldo_akhir_sistem || 0, { borderCls: 'border-amber-300 bg-amber-50', inputCls: 'text-sm font-black text-[#000080]' })}</div>
            <input type="text" id="sh-catatan" placeholder="Catatan tutup kasir (opsional)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            <button type="button" onclick="window.I10Pos.manageShift('CLOSE')" class="w-full py-3 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-black cursor-pointer">Tutup Shift &amp; Hitung Selisih Kas</button>
          </div>
        `}
      </div>`;
  }

  function renderChatTab() {
    const threads = [];
    CHAT_CATS.forEach((cat) => {
      const catNode = state.chatTree[fbSafeKey(cat)] || state.chatTree[cat] || {};
      Object.keys(catNode).forEach((wa) => {
        const th = catNode[wa] || {};
        threads.push({ cat, wa, nama: th.customer_nama || wa, last: th.last_message || '', ts: th.last_ts || 0, unread: Boolean(th.unread_admin), messages: th.messages || {} });
      });
    });
    threads.sort((a, b) => b.ts - a.ts);

    const activeThread = threads.find((t) => t.cat === state.activeChatCat && t.wa === state.activeChatWa) || threads[0] || null;
    if (activeThread && !state.activeChatWa) {
      state.activeChatCat = activeThread.cat;
      state.activeChatWa = activeThread.wa;
    }

    const msgs = activeThread
      ? Object.keys(activeThread.messages).map((id) => ({ id, ...activeThread.messages[id] })).sort((a, b) => (a.ts || 0) - (b.ts || 0))
      : [];

    return `
      <div class="grid grid-cols-1 md:grid-cols-12 gap-3 bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs" style="min-height:68vh">
        <aside class="md:col-span-4 border-r border-slate-200 p-3 space-y-2 max-h-[68vh] overflow-y-auto">
          <div class="text-xs font-black text-[#000080] px-1">Inbox Chat 4 Kategori (${threads.length})</div>
          ${threads.length === 0 ? '<div class="text-xs text-slate-400 p-4 text-center">Belum ada chat dari konsumen I10-Store.</div>' : threads.map((t) => {
            const act = activeThread && activeThread.wa === t.wa && activeThread.cat === t.cat;
            return `<button type="button" onclick="window.I10Pos.selectChatThread('${esc(t.cat)}','${esc(t.wa)}')" class="w-full text-left p-2.5 rounded-2xl border cursor-pointer ${act ? 'pos-grad text-white border-[#FFD700]' : 'bg-slate-50 hover:bg-slate-100 border-slate-200'}">
              <div class="flex items-center justify-between gap-1">
                <span class="text-[10px] font-black ${act ? 'text-[#FFD700]' : 'text-[#800000]'}">${esc(getCategoryDisplayName(t.cat))}</span>
                ${t.unread ? '<span class="w-2 h-2 rounded-full bg-emerald-400"></span>' : ''}
              </div>
              <div class="text-xs font-extrabold truncate">${esc(t.nama)}</div>
              <div class="text-[10px] opacity-80 truncate">${esc(t.last)}</div>
            </button>`;
          }).join('')}
        </aside>

        <div class="md:col-span-8 flex flex-col justify-between bg-slate-50">
          ${activeThread ? `
            <div class="p-3 bg-white border-b border-slate-200 flex items-center justify-between">
              <div><div class="text-xs font-black text-[#000080]">${esc(activeThread.nama)} (${esc(getCategoryDisplayName(activeThread.cat))})</div><div class="text-[10px] text-slate-500 font-mono">+${esc(activeThread.wa)}</div></div>
              <a href="https://wa.me/${esc(activeThread.wa)}" target="_blank" rel="noopener" class="px-3 py-1 rounded-xl bg-green-600 text-white text-[11px] font-extrabold"><i class="fab fa-whatsapp mr-1"></i>WA</a>
            </div>
            <div id="pos-chat-scroll" class="flex-1 p-4 space-y-2 overflow-y-auto max-h-[48vh]">
              ${msgs.map((m) => {
                const isAdmin = m.sender === 'admin';
                return `<div class="flex ${isAdmin ? 'justify-end' : 'justify-start'}"><div class="max-w-[78%] rounded-2xl px-3.5 py-2 text-xs ${isAdmin ? 'pos-grad text-white rounded-br-none' : 'bg-white border border-slate-200 text-slate-800 rounded-bl-none'}">
                  ${m.photo_url ? `<a href="${esc(m.photo_url)}" target="_blank" rel="noopener"><img src="${esc(m.photo_url)}" class="rounded-xl max-h-48 mb-1" /></a>` : ''}
                  <div>${esc(m.text || '')}</div>
                </div></div>`;
              }).join('')}
            </div>
            <form onsubmit="window.I10Pos.sendPosChatReply(event)" class="p-3 bg-white border-t border-slate-200 flex items-center gap-2">
              <label class="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-[#800000] cursor-pointer shrink-0"><i class="fas fa-camera"></i><input type="file" accept="image/*" class="hidden" onchange="window.I10Pos.sendPosChatPhoto(this)" /></label>
              <input type="text" id="pos-chat-input" placeholder="Balas pesan pelanggan..." class="flex-1 px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
              <button type="submit" class="px-4 h-10 rounded-xl pos-grad text-[#FFD700] text-xs font-black cursor-pointer"><i class="fas fa-paper-plane"></i></button>
            </form>
          ` : '<div class="m-auto text-xs text-slate-400 font-bold p-8">Pilih percakapan di sisi kiri.</div>'}
        </div>
      </div>`;
  }

  function render() {
    const root = document.getElementById('pos-app-root');
    if (!root) return;
    if (!state.authenticated) {
      root.innerHTML = renderPinGate();
      return;
    }

    const navTabs = [
      { id: 'queue', label: 'Antrean Online', icon: 'fa-bell', badge: (state.queues.menunggu_verifikasi || []).length },
      { id: 'pos', label: 'Kasir Walk-In', icon: 'fa-cash-register', badge: state.posCart.reduce((a, b) => a + b.qty, 0) },
      { id: 'shift', label: 'Shift Kasir', icon: 'fa-clock', badge: 0 },
      { id: 'chat', label: 'Inbox Chat', icon: 'fa-comments', badge: 0 }
    ];
    if (hasPerm('POS_CATALOG_COURIER') || state.role === 'ADMIN') {
      navTabs.push({ id: 'mitra', label: 'Pelanggan Eksternal', icon: 'fa-store', badge: state.pendingMitraCount || 0 });
    }
    if (hasAnyAdminPerm()) navTabs.push({ id: 'admin', label: 'Admin & Store', icon: 'fa-crown', badge: 0 });
    if (state.tab === 'admin' && !hasAnyAdminPerm()) state.tab = 'queue';
    if (state.tab === 'mitra' && !(hasPerm('POS_CATALOG_COURIER') || state.role === 'ADMIN')) state.tab = 'queue';

    let content = '';
    if (state.tab === 'pos') content = renderPosTab();
    else if (state.tab === 'shift') content = renderShiftTab();
    else if (state.tab === 'chat') content = renderChatTab();
    else if (state.tab === 'mitra') content = renderExternalMerchantsTab();
    else if (state.tab === 'admin') content = global.I10PosTools.renderAdminPanel(state);
    else content = renderQueueTab();

    const rbacStatusCard = `
      <div class="mb-4 rounded-2xl p-3 bg-white border border-[#000080]/20 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-7 h-7 rounded-xl pos-grad text-[#FFD700] flex items-center justify-center text-xs shrink-0"><i class="fas fa-shield-halved"></i></span>
          <div class="min-w-0">
            <div class="text-[11px] font-black text-[#000080]">Hak Akses POS Dikontrol Terpusat di RBAC MQ12 <span class="text-[#800000]">(v${state.rbacVersion || 1})</span></div>
            <div class="flex flex-wrap gap-1 mt-0.5">
              ${(state.permissions || []).map((pk) => `<span class="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[9px] font-extrabold text-emerald-800">${esc(PERM_LABELS[pk] || pk)}</span>`).join('')}
            </div>
          </div>
        </div>
        <button type="button" onclick="window.I10Pos.revalidateRbacSession()" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[10px] font-extrabold text-[#000080] cursor-pointer shrink-0"><i class="fas fa-sync mr-1"></i>Cek Izin</button>
      </div>`;

    root.innerHTML = `
      <header class="sticky top-0 z-40 pos-grad text-white shadow-lg border-b-2 border-[#FFD700]">
        <div class="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-white/15 border border-[#FFD700]/60 flex items-center justify-center font-black text-xs text-[#FFD700]">POS</div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-sm font-black truncate">I10 POS • ${esc(state.namaStaf || state.kasirNama || 'MQ12')}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-[#FFD700] text-[#000080]">${esc(state.role)}</span>
              </div>
              <div class="text-[10px] text-amber-100/85">${state.fbConnected ? '● Staf Online Live' : '○ Menyambungkan...'} &bull; ${state.activeShift ? 'Shift Aktif' : 'Shift Tutup'}</div>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="window.I10Pos.openNotifDrawer()" class="relative px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer" title="Notifikasi POS">
              <i class="fas fa-bell text-[#FFD700]"></i>
              ${state.notifUnread > 0 ? `<span class="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-black flex items-center justify-center shadow">${state.notifUnread > 99 ? '99+' : state.notifUnread}</span>` : ''}
            </button>
            <button type="button" onclick="window.I10Pos.refreshDashboard(false)" class="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"><i class="fas ${state.dashLoading ? 'fa-spinner fa-spin' : 'fa-rotate'} text-[#FFD700] mr-1"></i>Refresh</button>
            <button type="button" onclick="window.I10Pos.logoutPos()" class="px-3 py-1.5 rounded-xl bg-rose-600/80 hover:bg-rose-600 text-xs font-extrabold cursor-pointer"><i class="fas fa-lock mr-1"></i>Kunci</button>
          </div>
        </div>
        <div class="max-w-6xl mx-auto px-4 pb-2.5 flex gap-1.5 overflow-x-auto no-scrollbar">
          ${navTabs.map((t) => `
            <button type="button" onclick="window.I10Pos.setTab('${t.id}')" class="px-3.5 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${state.tab === t.id ? 'bg-[#FFD700] text-[#000080] shadow' : 'bg-white/10 text-white hover:bg-white/20'}">
              <i class="fas ${t.icon}"></i><span>${t.label}</span>
              ${t.badge > 0 ? `<span class="px-1.5 py-0.5 rounded-full bg-[#800000] text-[#FFD700] text-[10px] font-black">${t.badge}</span>` : ''}
            </button>
          `).join('')}
        </div>
      </header>
      <main class="max-w-6xl mx-auto px-4 py-4 pb-16">${rbacStatusCard}${content}</main>
    `;
  }

  /* ==================== BOOTSTRAP ==================== */

  function init() {
    const savedPin = getPin();
    const savedRole = sessionStorage.getItem(SS_ROLE);
    const savedIdStaf = sessionStorage.getItem(SS_ID_STAF) || '';
    const savedNamaStaf = sessionStorage.getItem(SS_NAMA_STAF) || '';
    state.kasirNama = savedNamaStaf || localStorage.getItem(LS.KASIR_NAME) || '';
    try { state.lastReceipt = JSON.parse(localStorage.getItem(LS.LAST_RECEIPT) || 'null'); } catch (e) {}

    initFirebase();

    if (savedPin && savedRole) {
      let savedPerms = [];
      try { savedPerms = JSON.parse(sessionStorage.getItem(SS_PERMS) || '[]'); } catch (e) {}
      if (!Array.isArray(savedPerms) || savedPerms.length === 0) {
        savedPerms = savedRole === 'ADMIN' ? Object.keys(PERM_LABELS) : ['POS_ACCESS'];
      }
      state.authenticated = true;
      state.role = savedRole;
      state.idStaf = savedIdStaf || ('MASTER_' + savedRole);
      state.namaStaf = savedNamaStaf || state.kasirNama || savedRole;
      state.permissions = savedPerms;
      state.rbacVersion = Math.floor(Number(sessionStorage.getItem(SS_RBAC_VER)) || 1);
      registerStaffPresence();
      refreshDashboard(true);
      revalidateRbacSession();
    } else {
      render();
    }

    // Keyboard support for PIN Numpad
    document.addEventListener('keydown', (ev) => {
      if (state.authenticated) return;
      if (/^[0-9]$/.test(ev.key)) pressPinDigit(ev.key);
      else if (ev.key === 'Backspace') pressPinDigit('DEL');
      else if (ev.key === 'Enter') submitPinLogin();
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js', { scope: './' })
        .then((reg) => { state.swRegistration = reg; })
        .catch(() => {});
    }
  }

  /* ==================== PELANGGAN EKSTERNAL (MITRA LAPAK) ==================== */

  async function loadExternalMerchants(silent) {
    if (!(hasPerm('POS_CATALOG_COURIER') || state.role === 'ADMIN')) return;
    state.mitraLoading = true;
    if (!silent) render();
    try {
      const res = await apiPost({ action: 'getExternalMerchantsPos', pin: getPin() });
      state.mitraList = res.merchants || [];
      state.mitraCounts = res.counts || { PENDING: 0, AKTIF: 0, DITOLAK: 0, SUSPEND: 0 };
      state.pendingMitraCount = state.mitraCounts.PENDING || 0;
    } catch (e) {
      if (!silent) toast(e.message || 'Gagal memuat daftar kedai eksternal.', 'error');
    }
    state.mitraLoading = false;
    render();
  }

  function renderExternalMerchantsTab() {
    const filters = [
      { id: 'PENDING', label: 'Menunggu Verifikasi' },
      { id: 'AKTIF', label: 'Kedai Aktif' },
      { id: 'DITOLAK', label: 'Ditolak' },
      { id: 'SUSPEND', label: 'Dibekukan' }
    ];
    const list = (state.mitraList || []).filter((m) => String(m.status_approval || 'PENDING').toUpperCase() === state.mitraFilter);

    return `
      <div class="space-y-4">
        <div class="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="text-sm font-black text-[#000080]"><i class="fas fa-store text-[#800000] mr-1.5"></i>Pelanggan Eksternal (Kedai Makanan Mitra)</h2>
            <p class="text-[11px] text-slate-500">Verifikasi pengajuan dapur mitra, atur komisi platform (%), dan cairkan saldo pendapatan mitra.</p>
          </div>
          <button type="button" onclick="window.I10Pos.loadExternalMerchants(false)" class="px-3.5 py-2 rounded-xl pos-grad text-[#FFD700] text-xs font-black cursor-pointer">
            <i class="fas ${state.mitraLoading ? 'fa-spinner fa-spin' : 'fa-rotate'} mr-1"></i>Muat Ulang
          </button>
        </div>

        <div class="flex flex-wrap gap-1.5">
          ${filters.map((f) => {
            const cnt = (state.mitraCounts && state.mitraCounts[f.id]) || 0;
            const act = state.mitraFilter === f.id;
            return `<button type="button" onclick="window.I10Pos.setMitraFilter('${f.id}')" class="px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer ${act ? 'pos-grad text-[#FFD700] shadow' : 'bg-white border border-slate-200 text-slate-700'}">${f.label} (${cnt})</button>`;
          }).join('')}
        </div>

        ${state.mitraLoading ? '<div class="bg-white rounded-3xl p-10 text-center text-xs font-bold text-slate-400"><i class="fas fa-spinner fa-spin text-xl text-[#800000] mb-2"></i><div>Memuat data kedai mitra...</div></div>' : (list.length === 0 ? '<div class="bg-white rounded-3xl p-10 text-center text-xs font-bold text-slate-400">Belum ada kedai pada status ini.</div>' : `
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            ${list.map((m) => {
              const st = String(m.status_approval || 'PENDING').toUpperCase();
              const mapsUrl = m.koordinat_gps ? ('https://www.google.com/maps?q=' + encodeURIComponent(m.koordinat_gps)) : '';
              return `
                <div class="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs space-y-3">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                      <div class="text-xs font-mono font-black text-[#000080]">${esc(m.id_lapak)}</div>
                      <div class="text-sm font-black text-slate-900 truncate">${esc(m.nama_lapak)}</div>
                      <div class="text-[11px] text-slate-500">Pemilik: <strong>${esc(m.owner_nama || m.id_pelanggan_owner)}</strong> ${m.owner_wa ? `(${esc(m.owner_wa)})` : ''}</div>
                    </div>
                    <span class="px-2.5 py-1 rounded-full text-[10px] font-black ${st === 'AKTIF' ? 'bg-emerald-100 text-emerald-800' : (st === 'PENDING' ? 'bg-amber-200 text-amber-950' : 'bg-rose-100 text-rose-800')}">${esc(st)}</span>
                  </div>

                  <div class="text-xs bg-slate-50 rounded-2xl p-3 space-y-1 border border-slate-100">
                    <div><i class="fas fa-location-dot text-[#800000] mr-1"></i>${esc(m.alamat_dapur)}, <strong>${esc(m.kota_lapak)}</strong></div>
                    <div><i class="fas fa-clock text-[#000080] mr-1"></i>${esc(m.jam_operasional || '-')} &bull; Rekening: <strong>${esc(m.info_rekening_pencairan || '-')}</strong></div>
                    ${m.deskripsi_lapak ? `<div class="text-slate-600 italic">"${esc(m.deskripsi_lapak)}"</div>` : ''}
                    ${m.alasan_tolak ? `<div class="text-rose-700 font-bold">Catatan Penolakan/Beku: ${esc(m.alasan_tolak)}</div>` : ''}
                  </div>

                  ${st === 'AKTIF' ? `
                    <div class="grid grid-cols-2 gap-2 text-xs">
                      <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                        <div class="text-[10px] font-bold text-amber-800">Saldo Belum Cair (${m.unpaid_orders || 0} order)</div>
                        <div class="text-sm font-black text-[#800000]">${esc(rp(m.saldo_belum_cair || 0))}</div>
                      </div>
                      <div class="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                        <div class="text-[10px] font-bold text-emerald-800">Sudah Cair / Fee (${m.persen_fee_platform || 10}%)</div>
                        <div class="text-sm font-black text-emerald-700">${esc(rp(m.saldo_sudah_cair || 0))}</div>
                      </div>
                    </div>
                  ` : ''}

                  <div class="flex flex-wrap items-center gap-2 pt-1">
                    ${mapsUrl ? `<a href="${esc(mapsUrl)}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-xl bg-blue-50 text-[#000080] border border-blue-200 text-[11px] font-black">📍 Cek Titik di Maps</a>` : ''}
                    <div class="flex items-center gap-1 bg-slate-100 px-2.5 py-1 rounded-xl">
                      <label class="text-[10px] font-extrabold text-slate-600">Komisi %:</label>
                      <input type="number" id="mitra-fee-${esc(m.id_lapak)}" min="0" max="50" step="0.5" value="${Number(m.persen_fee_platform) || 10}" class="w-14 px-1.5 py-0.5 rounded bg-white border text-xs font-black text-center" />
                    </div>
                  </div>

                  <div class="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100">
                    ${st !== 'AKTIF' ? `<button type="button" onclick="window.I10Pos.verifyMitra('${esc(m.id_lapak)}','AKTIF')" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black cursor-pointer"><i class="fas fa-check mr-1"></i>Setujui &amp; Aktifkan</button>` : ''}
                    ${st === 'PENDING' ? `<button type="button" onclick="window.I10Pos.verifyMitra('${esc(m.id_lapak)}','DITOLAK')" class="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black cursor-pointer"><i class="fas fa-xmark mr-1"></i>Tolak Pengajuan</button>` : ''}
                    ${st === 'AKTIF' ? `<button type="button" onclick="window.I10Pos.verifyMitra('${esc(m.id_lapak)}','SUSPEND')" class="px-3 py-1.5 rounded-xl bg-slate-600 hover:bg-slate-700 text-white text-[11px] font-black cursor-pointer"><i class="fas fa-ban mr-1"></i>Bekukan</button>` : ''}
                    ${(m.saldo_belum_cair || 0) > 0 ? `<button type="button" onclick="window.I10Pos.payOutMitra('${esc(m.id_lapak)}', ${Number(m.saldo_belum_cair) || 0})" class="px-3 py-1.5 rounded-xl bg-[#FFD700] text-[#000080] text-[11px] font-black cursor-pointer ml-auto"><i class="fas fa-money-bill-transfer mr-1"></i>Cairkan Saldo</button>` : ''}
                  </div>
                </div>`;
            }).join('')}
          </div>
        `)}
      </div>`;
  }

  async function verifyMitra(idLapak, decision) {
    let alasan = '';
    if (decision === 'DITOLAK' || decision === 'SUSPEND') {
      const inp = global.prompt(decision === 'DITOLAK' ? 'Masukkan alasan penolakan (wajib):' : 'Alasan pembekuan kedai (opsional):', '');
      if (inp === null) return;
      alasan = inp.trim();
      if (decision === 'DITOLAK' && !alasan) {
        toast('Alasan penolakan wajib diisi!', 'warning');
        return;
      }
    }
    const feeEl = document.getElementById('mitra-fee-' + idLapak);
    const feeVal = feeEl ? Number(feeEl.value) : 10;
    try {
      await apiPost({
        action: 'verifyMitraLapakPos',
        pin: getPin(),
        id_lapak: idLapak,
        status_approval: decision,
        persen_fee_platform: feeVal,
        alasan_tolak: alasan
      });
      toast(`Status kedai ${idLapak} diperbarui -> ${decision}.`, 'success');
      await loadExternalMerchants(true);
    } catch (e) {
      toast(e.message || 'Gagal memproses verifikasi kedai.', 'error');
    }
  }

  async function payOutMitra(idLapak, amount) {
    if (typeof global.confirm === 'function' && !global.confirm(`Konfirmasi pencairan saldo ${rp(amount)} untuk kedai ${idLapak}?`)) return;
    try {
      const res = await apiPost({ action: 'markMitraPayoutPaid', pin: getPin(), id_lapak: idLapak });
      toast(`Saldo ${rp(res.paid_total || amount)} berhasil ditandai SUDAH CAIR.`, 'success');
      await loadExternalMerchants(true);
    } catch (e) {
      toast(e.message || 'Gagal mencairkan saldo mitra.', 'error');
    }
  }

  /* ==================== POS REALTIME NOTIFICATION BELL ==================== */

  const PosNotificationManager = (() => {
    let ref = null;
    let cb = null;
    let bootTs = Date.now();
    const seen = {};

    function playChime() {
      try {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        [880, 1175].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + idx * 0.14);
          gain.gain.setValueAtTime(0.09, now + idx * 0.14);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.18);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.14);
          osc.stop(now + idx * 0.14 + 0.19);
        });
      } catch (e) {}
    }

    function showOsNotif(item) {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      try {
        if (state.swRegistration && typeof state.swRegistration.showNotification === 'function') {
          state.swRegistration.showNotification(item.title || 'I10 POS MQ12', { body: item.body || '', tag: item.id || 'pos-notif', data: { url: './' } });
        } else {
          new Notification(item.title || 'I10 POS MQ12', { body: item.body || '' });
        }
      } catch (e) {}
    }

    function detach() {
      if (ref && cb) { try { ref.off('value', cb); } catch (e) {} }
      ref = null; cb = null;
      state.notifItems = []; state.notifUnread = 0;
    }

    function bind() {
      if (!db || !state.authenticated || ref) return;
      bootTs = Date.now();
      ref = db.ref('usaha_mq12/public/notifications/POS_ADMIN').limitToLast(30);
      cb = (snap) => {
        const val = snap.val() || {};
        const arr = Object.values(val).filter((x) => x && x.id)
          .sort((a, b) => (Number(b.created_at_ms) || 0) - (Number(a.created_at_ms) || 0));
        arr.forEach((item) => {
          if (seen[item.id]) return;
          seen[item.id] = true;
          if (!item.is_read && Number(item.created_at_ms || 0) > bootTs) {
            playChime();
            showOsNotif(item);
          }
        });
        state.notifItems = arr;
        state.notifUnread = arr.filter((i) => !i.is_read).length;
        try {
          if (state.notifUnread > 0 && typeof navigator.setAppBadge === 'function') navigator.setAppBadge(state.notifUnread).catch(() => {});
          else if (state.notifUnread === 0 && typeof navigator.clearAppBadge === 'function') navigator.clearAppBadge().catch(() => {});
        } catch (e) {}
        if (state.notifDrawerOpen) renderNotifDrawer();
        else if (state.authenticated) render();
      };
      ref.on('value', cb);
    }

    return { bind, detach, playChime };
  })();

  function openNotifDrawer() {
    state.notifDrawerOpen = true;
    renderNotifDrawer();
    const r = document.getElementById('pos-modal-root');
    if (r) r.classList.remove('hidden');
  }

  function renderNotifDrawer() {
    const r = document.getElementById('pos-modal-root');
    if (!r) return;
    const permText = typeof Notification === 'undefined' ? 'Safari iOS' : (Notification.permission === 'granted' ? 'Aktif' : 'Belum diizinkan');
    r.innerHTML = `
      <div class="w-full max-w-md bg-white rounded-3xl overflow-hidden shadow-2xl max-h-[85vh] flex flex-col">
        <div class="pos-grad text-white p-4 flex items-center justify-between border-b-2 border-[#FFD700]">
          <div>
            <div class="text-[10px] font-black text-[#FFD700] uppercase">POS_ADMIN Realtime</div>
            <div class="text-sm font-black"><i class="fas fa-bell mr-1.5"></i>Notifikasi Kasir (${state.notifUnread} baru)</div>
          </div>
          <button type="button" onclick="window.I10Pos.closeModal()" class="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center cursor-pointer"><i class="fas fa-times"></i></button>
        </div>
        <div class="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <button type="button" onclick="window.I10Pos.enableAndTestPosNotif()" class="px-3 py-1.5 rounded-xl bg-[#000080] text-[#FFD700] text-[11px] font-black cursor-pointer">
            <i class="fas fa-volume-high mr-1"></i>Aktifkan Notifikasi HP &amp; Tes Suara (${esc(permText)})
          </button>
          ${state.notifUnread > 0 ? `<button type="button" onclick="window.I10Pos.markPosNotifsRead()" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-black cursor-pointer">Tandai Dibaca</button>` : ''}
        </div>
        <div class="p-3 overflow-y-auto space-y-2 flex-1">
          ${state.notifItems.length === 0 ? '<div class="p-6 text-center text-xs text-slate-400 font-bold">Belum ada notifikasi POS.</div>' : state.notifItems.map((n) => `
            <div class="p-3 rounded-2xl border ${n.is_read ? 'bg-white border-slate-100 opacity-75' : 'bg-amber-50 border-amber-300'} space-y-1">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-black text-[#000080]">${esc(n.title)}</span>
                <span class="text-[9px] text-slate-500 font-bold shrink-0">${esc(n.created_at_wib || '')}</span>
              </div>
              <div class="text-[11px] text-slate-600">${esc(n.body)}</div>
            </div>
          `).join('')}
        </div>
      </div>`;
  }

  async function enableAndTestPosNotif() {
    PosNotificationManager.playChime();
    if (typeof Notification === 'undefined') {
      toast('Tes suara selesai. Gunakan Add to Home Screen di Safari iOS untuk notifikasi sistem.', 'info');
      return;
    }
    try {
      const p = await Notification.requestPermission();
      toast(p === 'granted' ? 'Notifikasi HP aktif & tes suara berhasil!' : 'Izin notifikasi ditolak.', p === 'granted' ? 'success' : 'warning');
    } catch (e) {}
    if (state.notifDrawerOpen) renderNotifDrawer();
  }

  async function markPosNotifsRead() {
    try {
      await apiPost({ action: 'markNotificationsRead', target_key: 'POS_ADMIN', mark_all: true });
      toast('Notifikasi POS ditandai sudah dibaca.', 'success');
    } catch (e) { toast(e.message || 'Gagal menandai notifikasi.', 'error'); }
  }

  global.I10Pos = {
    pressPinDigit,
    submitPinLogin,
    logoutPos,
    hasPerm,
    revalidateRbacSession,
    setTab: (t) => {
      state.tab = t;
      render();
      if (t === 'mitra') loadExternalMerchants(false);
      if (t === 'admin' && global.I10PosTools && typeof global.I10PosTools.onOpenAdminTab === 'function') {
        global.I10PosTools.onOpenAdminTab();
      }
    },
    loadExternalMerchants,
    setMitraFilter: (f) => { state.mitraFilter = f; render(); },
    verifyMitra,
    payOutMitra,
    openNotifDrawer,
    enableAndTestPosNotif,
    markPosNotifsRead,
    refreshDashboard,
    openProofModal,
    closeModal,
    promptRejectOrder,
    verifyOrder,
    updateOrderStatus,
    setPosSearch: (v) => { state.posSearch = v; render(); },
    setPosCat: (v) => { state.posCat = v; render(); },
    setPosField: (k, v) => { state[k] = v; render(); },
    setPosFieldSilent: (k, v) => { state[k] = v; },
    onPosMoneyInput: (k, rawVal) => {
      state[k] = parseRupiah(rawVal);
      const t = getPosTotal();
      const totEl = document.getElementById('pos-total-display');
      const chgEl = document.getElementById('pos-change-display');
      if (totEl) totEl.textContent = formatRupiah(t.total);
      if (chgEl) chgEl.textContent = formatRupiah(t.change);
    },
    addPosItem,
    updatePosQty,
    submitPosDirectSale,
    printReceipt,
    manageShift,
    selectChatThread,
    sendPosChatReply,
    sendPosChatPhoto,
    apiPost,
    toast,
    getPin,
    getState: () => state,
    render
  };

  document.addEventListener('DOMContentLoaded', init);
})(window);
