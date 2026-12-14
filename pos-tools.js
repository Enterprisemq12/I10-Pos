/**
 * I10-Pos Admin Tools Module (`pos-tools.js`)
 * Khusus akses ADMIN:
 *  1. Form Produk Adaptif + Auto-ID (FNB/FSH/JSA/DIG-YYMMDD-XXX) + Blok Pemilik Produk (Internal)
 *  2. Restock Weighted Average HPP (`restockWeightedHpp`) dengan input Rupiah kursor-aman
 *  3. Kalkulator Rincian HPP & BEP (+ Tambah Komponen, Target Hari Balik Modal, Kartu Dinamis Auto-Reset, Daftar BEP Preview/Edit/Hapus)
 *  4. Master QRIS Statis -> Decode `jsQR` -> `MASTER_QRIS_PAYLOAD`
 *  5. Tab Kelola Staf, RBAC Hapus BEP, Hitung Barokahan & Insentif Staf (+ Slip WA), Rekap Pemilik & Log Aktivitas POS
 */
(function (global) {
  'use strict';

  function makeZeroBepForm() {
    return {
      id_simulasi: '',
      kategori: 'F&B',
      nama_produk_simulasi: '',
      rincianHpp: [{ nama: 'Bahan Baku Utama', biaya: 0 }],
      harga_jual_unit: 0,
      biaya_variabel_persen: 0,
      modal_biaya_tetap: 0,
      target_hari: 0
    };
  }

  function genAutoProductId(kategori) {
    const map = { 'F&B': 'FNB', 'Fashion': 'FSH', 'Jasa': 'JSA', 'Produk Digital': 'DIG' };
    const pref = map[kategori] || 'PRD';
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ymd = String(d.getFullYear()).slice(-2) + pad(d.getMonth() + 1) + pad(d.getDate());
    const rnd = String(Math.floor(100 + Math.random() * 900));
    return `${pref}-${ymd}-${rnd}`;
  }

  function makeAutoSkuId(prodId, varian) {
    const cleanV = String(varian || 'REG').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8) || 'REG';
    return `${String(prodId || 'PRD').trim()}-${cleanV}`;
  }

  const toolsState = {
    subTab: 'catalog', // catalog | restock | calculator | qris | staff
    prodForm: {
      isEdit: false,
      kategori: 'F&B',
      product_id: genAutoProductId('F&B'),
      sku_id: '',
      nama_produk: '',
      nama_varian: 'Reguler',
      harga_jual: 0,
      hpp_weighted: 0,
      stok_fisik: 10,
      stok_minimum: 5,
      berat_gram: 250,
      foto_url: '',
      deskripsi: '',
      is_aktif: true,
      id_pemilik: '',
      nama_pemilik: 'Usaha MQ12',
      skema_bagi_hasil: 'MILIK_SENDIRI',
      persen_pemilik: 0
    },
    bepForm: makeZeroBepForm(),
    bepList: [],
    allowDeleteBep: false,
    bepLoading: false,
    bepSaving: false,
    decodedQrisPayload: '',
    qrisDecodeStatus: '',
    qrisSaving: false,
    bannerSaving: false,
    themeDraft: null,
    themeSaving: false,
    // Staff, Barokahan, Pemilik, Audit Log
    staffList: [],
    auditLogs: [],
    rekapPemilik: [],
    staffLoaded: false,
    barokahanForm: { id_staf: '', tgl_awal: '', tgl_akhir: '', bonus_tambahan: 0, periode_label: '' },
    barokahanPreview: null,
    recentSlips: []
  };
  toolsState.prodForm.sku_id = makeAutoSkuId(toolsState.prodForm.product_id, toolsState.prodForm.nama_varian);

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function catDisp(slug) {
    return typeof global.getCategoryDisplayName === 'function' ? global.getCategoryDisplayName(slug) : String(slug || '');
  }
  function rp(v) {
    return typeof global.formatRupiah === 'function'
      ? global.formatRupiah(v)
      : new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Math.round(Number(v) || 0));
  }
  function parseRp(v) {
    return typeof global.parseRupiah === 'function' ? global.parseRupiah(v) : (Number(String(v || '').replace(/[^\d-]/g, '')) || 0);
  }
  function rpInput(id, val, opts) {
    return typeof global.rpInputHtml === 'function' ? global.rpInputHtml(id, val, opts) : '';
  }

  function computeBepMetrics(f) {
    const hppTotal = (f.rincianHpp || []).reduce((a, r) => a + Math.max(0, Number(r.biaya) || 0), 0);
    const harga = Math.max(0, Number(f.harga_jual_unit) || 0);
    const varPct = Math.max(0, Math.min(100, Number(f.biaya_variabel_persen) || 0));
    const varRp = Math.round(harga * (varPct / 100));
    const modal = Math.max(0, Number(f.modal_biaya_tetap) || 0);
    const targetHari = Math.max(0, Math.floor(Number(f.target_hari) || 0));

    const marginRp = harga - hppTotal - varRp;
    const marginPct = harga > 0 ? Math.round((marginRp / harga) * 1000) / 10 : 0;
    const foodCostPct = harga > 0 ? Math.round((hppTotal / harga) * 1000) / 10 : 0;
    const bepUnit = (marginRp > 0 && modal > 0) ? Math.ceil(modal / marginRp) : 0;
    const bepRupiah = bepUnit * harga;
    const targetHarianUnit = (bepUnit > 0 && targetHari > 0) ? Math.ceil(bepUnit / targetHari) : 0;
    const targetHarianRupiah = targetHarianUnit * harga;
    const beRoas = marginPct > 0 ? Math.round((100 / marginPct) * 100) / 100 : 0;

    return { hppTotal, harga, varRp, marginRp, marginPct, foodCostPct, bepUnit, bepRupiah, targetHari, targetHarianUnit, targetHarianRupiah, beRoas };
  }

  function buildBepCardInnerHtml(m) {
    return `
      <div class="grid grid-cols-2 gap-3">
        <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#000080] shadow-xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-500">Total HPP / Unit</div>
          <div class="text-lg font-black text-[#000080] mt-1">${esc(rp(m.hppTotal))}</div>
          <div class="text-[10px] font-bold text-slate-500 mt-0.5">Food Cost / HPP: ${m.foodCostPct}%</div>
        </div>
        <div class="bg-white rounded-2xl p-3.5 border-t-4 border-emerald-600 shadow-xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-500">Margin Kontribusi</div>
          <div class="text-lg font-black text-emerald-700 mt-1">${m.marginPct}%</div>
          <div class="text-[10px] font-bold text-emerald-700 mt-0.5">${esc(rp(m.marginRp))} / unit</div>
        </div>
        <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#800000] shadow-xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-500">BEP (Balik Modal)</div>
          <div class="text-lg font-black text-[#800000] mt-1">${m.bepUnit.toLocaleString('id-ID')} Unit</div>
          <div class="text-[11px] font-extrabold text-[#800000] mt-0.5">${esc(rp(m.bepRupiah))}</div>
        </div>
        <div class="bg-white rounded-2xl p-3.5 border-t-4 border-[#FFD700] shadow-xs">
          <div class="text-[10px] font-extrabold uppercase text-slate-500">Target Penjualan Harian</div>
          <div class="text-lg font-black text-amber-700 mt-1">${m.targetHarianUnit.toLocaleString('id-ID')} unit/hari</div>
          <div class="text-[11px] font-extrabold text-amber-800 mt-0.5">${esc(rp(m.targetHarianRupiah))}/hari</div>
        </div>
      </div>
      <div class="rounded-2xl p-3.5 pos-grad text-white text-xs flex flex-wrap items-center justify-between gap-2 border border-[#FFD700]">
        <div><span class="font-black text-[#FFD700]">Break-Even ROAS:</span> <strong>${m.beRoas > 0 ? m.beRoas + 'x' : '0x'}</strong></div>
        <div class="text-[11px] text-amber-100">${m.targetHari > 0 ? `Target balik modal dalam ${m.targetHari} hari` : 'Isi Target Hari Balik Modal untuk estimasi harian'}</div>
      </div>`;
  }

  function updateBepDynamicCardLive() {
    const el = document.getElementById('bep-dynamic-card');
    if (!el) return;
    el.innerHTML = buildBepCardInnerHtml(computeBepMetrics(toolsState.bepForm));
  }

  /* ==================== RENDERERS ==================== */

  const DEFAULT_STORE_THEME = {
    primary: '#800000',
    primary_text: '#FFD700',
    secondary: '#000080',
    secondary_text: '#FFFFFF',
    accent: '#FFD700',
    bg: '#F5F5F5',
    surface: '#FFFFFF',
    text_main: '#0F172A',
    text_muted: '#64748B',
    price_text: '#D97706'
  };

  const STORE_THEME_FIELDS = [
    { k: 'primary', lb: 'Primary (Header & CTA)' },
    { k: 'primary_text', lb: 'Teks di atas Primary' },
    { k: 'secondary', lb: 'Secondary (Aksen Trust)' },
    { k: 'secondary_text', lb: 'Teks di atas Secondary' },
    { k: 'accent', lb: 'Accent (Badge & Border)' },
    { k: 'bg', lb: 'Latar Halaman (bg)' },
    { k: 'surface', lb: 'Permukaan Kartu (surface)' },
    { k: 'text_main', lb: 'Warna Teks Utama (text_main)' },
    { k: 'text_muted', lb: 'Warna Teks Sekunder (text_muted)' },
    { k: 'price_text', lb: 'Warna Teks Harga (price_text)' }
  ];

  const STORE_THEME_PRESETS = [
    { name: 'Royal Maroon (Default)', theme: Object.assign({}, DEFAULT_STORE_THEME) },
    { name: 'Emerald Masjid', theme: { primary: '#065F46', primary_text: '#FDE68A', secondary: '#0F172A', secondary_text: '#FFFFFF', accent: '#F59E0B', bg: '#F0FDF4', surface: '#FFFFFF', text_main: '#0F172A', text_muted: '#475569', price_text: '#B45309' } },
    { name: 'Ocean Navy', theme: { primary: '#0F2C59', primary_text: '#F8FAFC', secondary: '#1D4ED8', secondary_text: '#FFFFFF', accent: '#FACC15', bg: '#F1F5F9', surface: '#FFFFFF', text_main: '#0F172A', text_muted: '#64748B', price_text: '#EA580C' } },
    { name: 'Warm Terracotta', theme: { primary: '#9A3412', primary_text: '#FEF3C7', secondary: '#78350F', secondary_text: '#FFFFFF', accent: '#F59E0B', bg: '#FFFBEB', surface: '#FFFFFF', text_main: '#1C1917', text_muted: '#78716C', price_text: '#B91C1C' } },
    { name: 'Dark Luxury', theme: { primary: '#800000', primary_text: '#FFD700', secondary: '#1E293B', secondary_text: '#F8FAFC', accent: '#FFD700', bg: '#0F172A', surface: '#1E293B', text_main: '#F8FAFC', text_muted: '#94A3B8', price_text: '#FBBF24' } }
  ];

  function isHex6(v) {
    return /^#[0-9A-Fa-f]{6}$/.test(String(v || '').trim());
  }

  function sanitizeThemeObj(raw) {
    let parsed = raw;
    if (typeof raw === 'string' && raw.trim()) {
      try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    }
    const out = {};
    Object.keys(DEFAULT_STORE_THEME).forEach((k) => {
      const val = parsed && parsed[k] !== undefined ? String(parsed[k]).trim() : '';
      out[k] = isHex6(val) ? val.toUpperCase() : DEFAULT_STORE_THEME[k];
    });
    return out;
  }

  function hexLuminance(hex) {
    const h = String(hex || '#FFFFFF').replace('#', '');
    const rgb = [0, 2, 4].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function calcContrastRatio(hex1, hex2) {
    const l1 = hexLuminance(hex1);
    const l2 = hexLuminance(hex2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  }

  function getActiveThemeDraft(ctx) {
    if (!toolsState.themeDraft) {
      toolsState.themeDraft = sanitizeThemeObj(ctx && ctx.config && ctx.config.STORE_THEME_CONFIG);
    }
    return toolsState.themeDraft;
  }

  function canPerm(ctx, p) {
    if (global.I10Pos && typeof global.I10Pos.hasPerm === 'function') return global.I10Pos.hasPerm(p);
    return ctx && Array.isArray(ctx.permissions) && ctx.permissions.indexOf(p) !== -1;
  }

  function renderAdminPanel(ctx) {
    const allTabs = [
      { id: 'catalog', label: 'CRUD Produk', icon: 'fa-box-open', perm: 'POS_CATALOG_COURIER' },
      { id: 'restock', label: 'Restock HPP', icon: 'fa-cubes-stacked', perm: 'POS_CATALOG_COURIER' },
      { id: 'calculator', label: 'Kalkulator HPP & BEP', icon: 'fa-calculator', perm: 'POS_FINANCE_BAROKAHAN' },
      { id: 'banner', label: 'Banner & Alur Store', icon: 'fa-bullhorn', perm: 'POS_STORE_THEME_FLOW' },
      { id: 'theme', label: 'Tema Store', icon: 'fa-palette', perm: 'POS_STORE_THEME_FLOW' },
      { id: 'qris', label: 'Master QRIS', icon: 'fa-qrcode', perm: 'POS_STORE_THEME_FLOW' },
      { id: 'staff', label: 'Staf, Barokahan & Audit', icon: 'fa-users-gear', perm: 'POS_FINANCE_BAROKAHAN' }
    ];
    const tabs = allTabs.filter((t) => canPerm(ctx, t.perm));

    if (tabs.length === 0) {
      return `
        <div class="bg-white rounded-3xl p-8 text-center border border-rose-200 space-y-2">
          <i class="fas fa-lock text-3xl text-rose-600"></i>
          <h3 class="text-base font-black text-slate-900">Akses Modul Admin Dikunci oleh RBAC MQ12</h3>
          <p class="text-xs text-slate-500">Akun ini belum memiliki izin Katalog, Tema Store, maupun Keuangan/Barokahan di Pengaturan RBAC Pusat MQ12.</p>
        </div>`;
    }

    if (!tabs.some((t) => t.id === toolsState.subTab)) {
      toolsState.subTab = tabs[0].id;
    }

    let bodyHtml = '';
    if (toolsState.subTab === 'catalog') bodyHtml = renderCatalogForm(ctx);
    else if (toolsState.subTab === 'restock') bodyHtml = renderRestockForm(ctx);
    else if (toolsState.subTab === 'calculator') bodyHtml = renderCalculator(ctx);
    else if (toolsState.subTab === 'banner') bodyHtml = renderBannerSettings(ctx);
    else if (toolsState.subTab === 'theme') bodyHtml = renderStoreThemePanel(ctx);
    else if (toolsState.subTab === 'qris') bodyHtml = renderQrisUploader(ctx);
    else bodyHtml = renderStaffAndBarokahanTab(ctx);

    return `
      <div class="space-y-4">
        <div class="bg-white rounded-3xl p-3 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap gap-1.5">
            ${tabs.map((t) => `
              <button type="button" onclick="window.I10PosTools.setSubTab('${t.id}')" class="px-3 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer ${toolsState.subTab === t.id ? 'pos-grad text-[#FFD700] shadow' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">
                <i class="fas ${t.icon}"></i><span>${t.label}</span>
              </button>
            `).join('')}
          </div>
          ${canPerm(ctx, 'POS_CATALOG_COURIER') || canPerm(ctx, 'POS_STORE_THEME_FLOW') ? `
            <button type="button" onclick="window.I10PosTools.syncAllFirebase()" class="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#000080] text-xs font-black cursor-pointer">
              <i class="fas fa-arrows-rotate mr-1"></i>Sync Firebase
            </button>
          ` : ''}
        </div>
        ${bodyHtml}
      </div>`;
  }

  function renderCatalogForm(ctx) {
    const skus = ctx.skuCatalog || [];
    const pf = toolsState.prodForm;
    const isFashion = pf.kategori === 'Fashion';

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onsubmit="window.I10PosTools.submitProduct(event)" class="lg:col-span-5 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-plus-circle text-[#800000] mr-1.5"></i>${pf.isEdit ? 'Edit Produk' : 'Tambah Produk Adaptif'}</h3>
            <button type="button" onclick="window.I10PosTools.resetProdForm()" class="text-[11px] font-extrabold text-[#800000] cursor-pointer">+ Produk Baru</button>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-[10px] font-bold text-slate-500 mb-0.5">Kategori *</label>
              <select id="adm-kat" onchange="window.I10PosTools.onProdCategoryChange(this.value)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-extrabold">
                ${['F&B', 'Fashion', 'Jasa', 'Produk Digital'].map((k) => `<option value="${esc(k)}" ${pf.kategori === k ? 'selected' : ''}>${esc(catDisp(k))}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block text-[10px] font-bold text-slate-500 mb-0.5">Product ID (Auto)</label>
              <input type="text" id="adm-prod-id" value="${esc(pf.product_id)}" readonly class="w-full px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-xs font-mono font-bold text-[#000080]" />
            </div>
          </div>

          <input type="text" id="adm-nama" required value="${esc(pf.nama_produk)}" oninput="window.I10PosTools.setProdField('nama_produk', this.value)" placeholder="Nama Produk / Layanan *" class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold" />

          ${isFashion ? `
            <div class="grid grid-cols-2 gap-2 p-2.5 rounded-2xl bg-indigo-50/70 border border-indigo-200">
              <div>
                <label class="block text-[10px] font-bold text-[#000080] mb-0.5">Varian (Ukuran/Warna)</label>
                <input type="text" id="adm-varian" value="${esc(pf.nama_varian)}" oninput="window.I10PosTools.onProdVarianInput(this.value)" placeholder="cth: Size L Navy" class="w-full px-2.5 py-1.5 rounded-xl bg-white border border-indigo-200 text-xs font-bold" />
              </div>
              <div>
                <label class="block text-[10px] font-bold text-[#000080] mb-0.5">SKU ID (Auto)</label>
                <input type="text" id="adm-sku-id" value="${esc(pf.sku_id)}" readonly class="w-full px-2.5 py-1.5 rounded-xl bg-slate-100 border border-indigo-200 text-[11px] font-mono font-bold" />
              </div>
              <div class="col-span-2">
                <label class="block text-[10px] font-bold text-[#000080] mb-0.5">Berat Pengiriman Ekspedisi (gram)</label>
                <input type="number" id="adm-berat" min="0" value="${pf.berat_gram}" oninput="window.I10PosTools.setProdField('berat_gram', Number(this.value)||0)" class="w-full px-2.5 py-1.5 rounded-xl bg-white border border-indigo-200 text-xs font-bold" />
              </div>
            </div>
          ` : `<div class="text-[10px] font-bold text-slate-500 bg-slate-50 rounded-xl px-3 py-1.5 border border-slate-200"><i class="fas fa-wand-magic-sparkles text-[#800000] mr-1"></i>Mode adaptif ${esc(catDisp(pf.kategori))}: SKU otomatis <code class="font-mono">${esc(pf.sku_id)}</code> (Berat &amp; Varian disembunyikan).</div>`}

          <div class="grid grid-cols-2 gap-2">
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Harga Jual *</label>${rpInput('adm-harga', pf.harga_jual, { oninput: "window.I10PosTools.setProdField('harga_jual', window.parseRupiah(this.value))" })}</div>
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">HPP Awal</label>${rpInput('adm-hpp', pf.hpp_weighted, { oninput: "window.I10PosTools.setProdField('hpp_weighted', window.parseRupiah(this.value))" })}</div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">${pf.kategori === 'Jasa' ? 'Kuota Slot' : (pf.kategori === 'F&B' ? 'Kuota Porsi' : 'Stok Fisik')}</label><input type="number" id="adm-stok" min="0" value="${pf.stok_fisik}" oninput="window.I10PosTools.setProdField('stok_fisik', Number(this.value)||0)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Batas Alert Min</label><input type="number" id="adm-min" min="0" value="${pf.stok_minimum}" oninput="window.I10PosTools.setProdField('stok_minimum', Number(this.value)||0)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
          </div>

          <!-- BLOK PEMILIK PRODUK (INTERNAL POS/ADMIN — TERSEMBUNYI DARI I10-STORE) -->
          <div class="rounded-2xl p-3 bg-amber-50/70 border border-amber-300/80 space-y-2">
            <div class="text-[11px] font-black text-[#800000]"><i class="fas fa-user-shield mr-1"></i>Pemilik Produk (Internal POS/Admin — Tidak Tampil di Store)</div>
            <div class="grid grid-cols-2 gap-2">
              <input type="text" id="adm-own-id" value="${esc(pf.id_pemilik)}" oninput="window.I10PosTools.setProdField('id_pemilik', this.value)" placeholder="ID Pemilik / KTA" class="px-2.5 py-1.5 rounded-xl bg-white border border-amber-200 text-xs font-bold" />
              <input type="text" id="adm-own-nama" value="${esc(pf.nama_pemilik)}" oninput="window.I10PosTools.setProdField('nama_pemilik', this.value)" placeholder="Nama Pemilik" class="px-2.5 py-1.5 rounded-xl bg-white border border-amber-200 text-xs font-bold" />
              <select id="adm-own-skema" onchange="window.I10PosTools.setProdField('skema_bagi_hasil', this.value)" class="px-2.5 py-1.5 rounded-xl bg-white border border-amber-200 text-xs font-bold">
                ${['MILIK_SENDIRI', 'KONSINYASI_OMZET', 'BAGI_HASIL_LABA'].map((sk) => `<option value="${sk}" ${pf.skema_bagi_hasil === sk ? 'selected' : ''}>${sk}</option>`).join('')}
              </select>
              <div class="flex items-center rounded-xl bg-white border border-amber-200 overflow-hidden">
                <input type="number" id="adm-own-pct" min="0" max="100" value="${pf.persen_pemilik}" oninput="window.I10PosTools.setProdField('persen_pemilik', Number(this.value)||0)" placeholder="% Pemilik" class="w-full px-2.5 py-1.5 text-xs font-bold focus:outline-none" />
                <span class="px-2 text-[11px] font-black text-amber-800 bg-amber-100 py-1.5">%</span>
              </div>
            </div>
          </div>

          <input type="url" id="adm-foto" value="${esc(pf.foto_url)}" oninput="window.I10PosTools.setProdField('foto_url', this.value)" placeholder="URL Foto Produk (opsional)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
          <textarea id="adm-desc" rows="2" oninput="window.I10PosTools.setProdField('deskripsi', this.value)" placeholder="Deskripsi singkat..." class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold">${esc(pf.deskripsi)}</textarea>

          <div class="flex items-center justify-between gap-2">
            <label class="text-xs font-bold flex items-center gap-2"><input type="checkbox" id="adm-aktif" ${pf.is_aktif ? 'checked' : ''} onchange="window.I10PosTools.setProdField('is_aktif', this.checked)" class="w-4 h-4 accent-[#800000]" /> Aktif</label>
            <button type="submit" class="px-5 py-2.5 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] cursor-pointer"><i class="fas fa-save mr-1"></i>Simpan Produk</button>
          </div>
        </form>

        <div class="lg:col-span-7 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-[#000080]">Daftar SKU Terdaftar (${skus.length})</h3>
            <span class="text-[10px] text-slate-400 font-bold">Klik Edit untuk mengubah data</span>
          </div>
          <div class="overflow-x-auto max-h-[540px] overflow-y-auto border border-slate-200 rounded-2xl">
            <table class="w-full text-xs min-w-[460px]">
              <thead class="sticky top-0 pos-grad text-[#FFD700]">
                <tr><th class="p-2.5 text-left">Produk / SKU</th><th class="p-2.5 text-left">Kategori</th><th class="p-2.5 text-right">Harga</th><th class="p-2.5 text-right">Fisik / Lock</th><th class="p-2.5 text-center">Aksi</th></tr>
              </thead>
              <tbody>
                ${skus.map((s) => `
                  <tr class="border-b border-slate-100 hover:bg-slate-50">
                    <td class="p-2.5"><div class="font-extrabold text-slate-900">${esc(s.nama_produk)}</div><div class="text-[10px] text-slate-500 font-mono">${esc(s.sku_id)} &bull; ${esc(s.nama_varian)}</div></td>
                    <td class="p-2.5 font-bold">${esc(s.kategori)}</td>
                    <td class="p-2.5 text-right font-extrabold text-[#800000]">${esc(rp(s.harga_jual))}</td>
                    <td class="p-2.5 text-right font-bold">${s.stok_fisik} / <span class="text-amber-700">${s.stok_terkunci}</span></td>
                    <td class="p-2.5 text-center"><button type="button" onclick="window.I10PosTools.fillEditSku('${esc(s.sku_id)}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[10px] font-extrabold cursor-pointer">Edit</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderRestockForm(ctx) {
    const skus = ctx.skuCatalog || [];
    return `
      <form onsubmit="window.I10PosTools.submitRestock(event)" class="max-w-xl bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-3.5">
        <div>
          <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-cubes-stacked text-[#800000] mr-1.5"></i>Restock Barang &amp; Weighted Average HPP</h3>
          <p class="text-[11px] text-slate-500 mt-0.5">Otomatis menghitung Weighted HPP baru dan mencatat log mutasi stok.</p>
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Pilih Varian SKU *</label>
          <select id="rst-sku-id" required class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold">
            <option value="">-- Pilih SKU --</option>
            ${skus.map((s) => `<option value="${esc(s.sku_id)}">${esc(s.nama_produk)} (${esc(s.nama_varian)}) — Stok Fisik: ${s.stok_fisik}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Qty Masuk *</label><input type="number" id="rst-qty" required min="1" value="10" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
          <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Harga Beli / Unit *</label>${rpInput('rst-harga', 0)}</div>
        </div>
        <input type="text" id="rst-ket" placeholder="Keterangan / Supplier / No. Nota (opsional)" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold" />
        <button type="submit" class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
          <i class="fas fa-arrow-trend-up mr-1.5"></i>Simpan Restock &amp; Hitung Weighted HPP
        </button>
      </form>`;
  }

  function renderCalculator(ctx) {
    const f = toolsState.bepForm;
    const m = computeBepMetrics(f);
    const canDeleteBep = Boolean(toolsState.allowDeleteBep && canPerm(ctx, 'POS_DELETE_SENSITIVE'));

    return `
      <div class="space-y-4">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onsubmit="window.I10PosTools.saveBepSimulation(event)" class="lg:col-span-6 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-calculator text-[#800000] mr-1.5"></i>Kalkulator Rincian HPP &amp; BEP</h3>
              <button type="button" onclick="window.I10PosTools.resetBepForm()" class="text-[11px] font-extrabold text-slate-500 hover:text-[#800000] cursor-pointer">Reset ke 0</button>
            </div>

            <div class="grid grid-cols-3 gap-2">
              <select onchange="window.I10PosTools.setBepField('kategori', this.value)" class="px-2.5 py-2 rounded-xl bg-slate-50 border text-xs font-bold">
                ${['F&B', 'Fashion', 'Jasa', 'Produk Digital'].map((k) => `<option value="${esc(k)}" ${f.kategori === k ? 'selected' : ''}>${esc(catDisp(k))}</option>`).join('')}
              </select>
              <input type="text" required value="${esc(f.nama_produk_simulasi)}" oninput="window.I10PosTools.setBepFieldSilent('nama_produk_simulasi', this.value)" placeholder="Nama Produk Simulasi *" class="col-span-2 px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            </div>

            <!-- Rincian Komponen HPP -->
            <div class="rounded-2xl p-3 bg-slate-50 border border-slate-200 space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-extrabold text-[#000080]">Rincian Komponen HPP per Unit</span>
                <button type="button" onclick="window.I10PosTools.addHppComponent()" class="px-2.5 py-1 rounded-lg bg-[#800000] text-[#FFD700] text-[10px] font-black cursor-pointer">+ Tambah Komponen</button>
              </div>
              <div class="space-y-1.5">
                ${f.rincianHpp.map((comp, idx) => `
                  <div class="grid grid-cols-12 gap-1.5 items-center">
                    <input type="text" value="${esc(comp.nama)}" oninput="window.I10PosTools.updateHppCompName(${idx}, this.value)" placeholder="Nama komponen (cth: Kemasan)" class="col-span-6 px-2.5 py-1.5 rounded-xl bg-white border text-xs font-bold" />
                    <div class="col-span-5">${rpInput('', comp.biaya, { borderCls: 'border-slate-200 bg-white', oninput: `window.I10PosTools.updateHppCompCost(${idx}, this.value)` })}</div>
                    <button type="button" onclick="window.I10PosTools.removeHppComp(${idx})" class="col-span-1 h-8 rounded-lg bg-rose-50 text-rose-600 text-xs font-black cursor-pointer">&times;</button>
                  </div>
                `).join('')}
              </div>
            </div>

            <div class="grid grid-cols-2 gap-2.5">
              <div><label class="block text-[10px] font-bold text-slate-600 mb-1">Harga Jual / Unit</label>${rpInput('bep-harga', f.harga_jual_unit, { oninput: "window.I10PosTools.onBepMoney('harga_jual_unit', this.value)" })}</div>
              <div><label class="block text-[10px] font-bold text-slate-600 mb-1">Biaya Variabel (%)</label><input type="number" min="0" max="100" step="0.5" value="${f.biaya_variabel_persen}" oninput="window.I10PosTools.onBepNumber('biaya_variabel_persen', this.value)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-extrabold" /></div>
              <div><label class="block text-[10px] font-bold text-slate-600 mb-1">Modal / Biaya Tetap</label>${rpInput('bep-modal', f.modal_biaya_tetap, { oninput: "window.I10PosTools.onBepMoney('modal_biaya_tetap', this.value)" })}</div>
              <div><label class="block text-[10px] font-bold text-slate-600 mb-1">Target Hari Balik Modal</label><input type="number" min="0" step="1" value="${f.target_hari}" oninput="window.I10PosTools.onBepNumber('target_hari', this.value)" placeholder="cth: 30" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-extrabold" /></div>
            </div>

            <button type="submit" ${toolsState.bepSaving ? 'disabled' : ''} class="w-full py-3 rounded-2xl pos-grad text-[#FFD700] text-xs font-black border-2 border-[#FFD700] shadow cursor-pointer">
              <i class="fas ${toolsState.bepSaving ? 'fa-spinner fa-spin' : 'fa-bookmark'} mr-1.5"></i>${toolsState.bepSaving ? 'Menyimpan...' : 'Simpan ke Daftar BEP (Auto-Reset Form)'}
            </button>
          </form>

          <!-- KARTU PENILAIAN DINAMIS -->
          <div id="bep-dynamic-card" class="lg:col-span-6 space-y-3">
            ${buildBepCardInnerHtml(m)}
          </div>
        </div>

        <!-- DAFTAR SIMULASI BEP -->
        <div class="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 class="text-sm font-black text-[#000080]">Daftar Simulasi BEP Tersimpan (${toolsState.bepList.length})</h4>
              <div class="text-[10px] text-slate-500">Hapus simulasi: ${canDeleteBep ? '<span class="text-emerald-700 font-extrabold">Diizinkan (RBAC POS_DELETE_SENSITIVE AKTIF)</span>' : '<span class="text-rose-600 font-extrabold">Dikunci (Butuh izin POS_DELETE_SENSITIVE &amp; sakelar aktif)</span>'}</div>
            </div>
            <button type="button" onclick="window.I10PosTools.loadBepList()" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-extrabold cursor-pointer"><i class="fas fa-rotate mr-1"></i>Refresh</button>
          </div>
          <div class="overflow-x-auto border border-slate-200 rounded-2xl">
            <table class="w-full text-xs min-w-[620px]">
              <thead class="pos-grad text-[#FFD700]">
                <tr><th class="p-2.5 text-left">Produk Simulasi</th><th class="p-2.5 text-right">HPP / Jual</th><th class="p-2.5 text-right">BEP Unit &amp; Rupiah</th><th class="p-2.5 text-right">Target Harian</th><th class="p-2.5 text-center">Aksi</th></tr>
              </thead>
              <tbody>
                ${toolsState.bepList.length === 0 ? '<tr><td colspan="5" class="p-6 text-center text-slate-400 font-bold">Belum ada simulasi BEP tersimpan.</td></tr>' : toolsState.bepList.map((s) => `
                  <tr class="border-b border-slate-100 hover:bg-slate-50">
                    <td class="p-2.5"><div class="font-extrabold text-slate-900">${esc(s.nama_produk_simulasi)}</div><div class="text-[10px] text-slate-500">${esc(catDisp(s.kategori))} &bull; ${esc(s.tanggal_wib || '')}</div></td>
                    <td class="p-2.5 text-right"><div class="font-bold text-[#000080]">${esc(rp(s.hpp_total_unit))}</div><div class="text-[10px] text-slate-500">Jual ${esc(rp(s.harga_jual_unit))}</div></td>
                    <td class="p-2.5 text-right"><div class="font-black text-[#800000]">${Number(s.bep_unit || 0).toLocaleString('id-ID')} unit</div><div class="text-[10px] font-bold">${esc(rp(s.bep_rupiah))}</div></td>
                    <td class="p-2.5 text-right"><div class="font-extrabold text-amber-700">${Number(s.target_harian_unit || 0).toLocaleString('id-ID')} unit/hr</div><div class="text-[10px] font-bold">${esc(rp(s.target_harian_rupiah))}/hr</div></td>
                    <td class="p-2.5 text-center whitespace-nowrap">
                      <button type="button" onclick="window.I10PosTools.previewBep('${esc(s.id_simulasi)}')" class="px-2 py-1 rounded-lg bg-blue-50 text-[#000080] text-[10px] font-extrabold cursor-pointer">Preview</button>
                      <button type="button" onclick="window.I10PosTools.editBep('${esc(s.id_simulasi)}')" class="px-2 py-1 rounded-lg bg-amber-100 text-amber-900 text-[10px] font-extrabold cursor-pointer ml-1">Edit</button>
                      ${canDeleteBep ? `<button type="button" onclick="window.I10PosTools.deleteBep('${esc(s.id_simulasi)}')" class="px-2 py-1 rounded-lg bg-rose-100 text-rose-700 text-[10px] font-extrabold cursor-pointer ml-1">Hapus</button>` : ''}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function parseStoreFlowConfig(cfg) {
    let parsed = null;
    if (cfg && cfg.STORE_FLOW_CONFIG) {
      if (typeof cfg.STORE_FLOW_CONFIG === 'object') parsed = cfg.STORE_FLOW_CONFIG;
      else { try { parsed = JSON.parse(String(cfg.STORE_FLOW_CONFIG)); } catch (e) { parsed = null; } }
    }
    return {
      show_dummy_preview: !(parsed && parsed.show_dummy_preview === false),
      require_email_otp: !(parsed && parsed.require_email_otp === false)
    };
  }

  function renderBannerSettings(ctx) {
    const cfg = (ctx && ctx.config) || {};
    const flow = parseStoreFlowConfig(cfg);
    const text = cfg.ANNOUNCEMENT_BANNER || 'Selamat datang di Ekosistem Usaha & POS MQ12!';
    const hours = cfg.JAM_OPERASIONAL || '08:00 - 21:00 WIB';
    const status = String(cfg.STATUS_TOKO || 'BUKA').toUpperCase();
    const imgUrl = String(cfg.HERO_BANNER_IMAGE_URL || '').trim();
    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <!-- PANEL 1: KONTROL ALUR & HIDE/UNHIDE I10-STORE -->
        <div class="lg:col-span-5 bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4 self-start">
          <div>
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-sliders text-[#800000] mr-1.5"></i>Kontrol Alur &amp; Hide/Unhide I10-Store</h3>
            <p class="text-[11px] text-slate-500 mt-0.5">Sakelar global <code>STORE_FLOW_CONFIG</code> tersinkron real-time ke seluruh pengunjung I10-Store.</p>
          </div>

          <div class="p-3.5 rounded-2xl border ${flow.show_dummy_preview ? 'bg-amber-50/70 border-amber-300' : 'bg-slate-50 border-slate-200'} flex items-center justify-between gap-3">
            <div>
              <div class="text-xs font-black text-[#000080]">Tampilkan Data Dummy Preview</div>
              <div class="text-[10px] text-slate-600 mt-0.5">Key: <code>show_dummy_preview</code>. Matikan secara permanen dalam 1 klik setelah katalog produk asli siap dipasarkan.</div>
            </div>
            <label class="inline-flex items-center cursor-pointer shrink-0">
              <input type="checkbox" class="sr-only" ${flow.show_dummy_preview ? 'checked' : ''} onchange="window.I10PosTools.toggleStoreFlowFlag('show_dummy_preview', this.checked)" />
              <span class="w-11 h-6 rounded-full px-0.5 flex items-center transition-all ${flow.show_dummy_preview ? 'bg-[#800000] justify-end' : 'bg-slate-300 justify-start'}"><span class="w-5 h-5 rounded-full bg-white shadow"></span></span>
            </label>
          </div>

          <div class="p-3.5 rounded-2xl border ${flow.require_email_otp ? 'bg-emerald-50/70 border-emerald-200' : 'bg-slate-50 border-slate-200'} flex items-center justify-between gap-3">
            <div>
              <div class="text-xs font-black text-[#000080]">Wajibkan OTP Email saat Daftar</div>
              <div class="text-[10px] text-slate-600 mt-0.5">Key: <code>require_email_otp</code>. Jika dimatikan, pendaftaran pelanggan langsung buat PIN tanpa OTP email.</div>
            </div>
            <label class="inline-flex items-center cursor-pointer shrink-0">
              <input type="checkbox" class="sr-only" ${flow.require_email_otp ? 'checked' : ''} onchange="window.I10PosTools.toggleStoreFlowFlag('require_email_otp', this.checked)" />
              <span class="w-11 h-6 rounded-full px-0.5 flex items-center transition-all ${flow.require_email_otp ? 'bg-[#000080] justify-end' : 'bg-slate-300 justify-start'}"><span class="w-5 h-5 rounded-full bg-white shadow"></span></span>
            </label>
          </div>
        </div>

        <!-- PANEL 2: HERO PROMO BANNER -->
        <div class="lg:col-span-7 bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
          <div>
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-bullhorn text-[#800000] mr-1.5"></i>Pengaturan Hero Promo Banner I10-Store</h3>
            <p class="text-[11px] text-slate-500 mt-0.5">Perubahan langsung tersinkron ke Firebase <code>/usaha_mq12/public/config</code> dan tampil realtime di etalase I10-Store.</p>
          </div>

          <!-- Live Preview Mini -->
          <div class="rounded-2xl p-4 text-white pos-grad border-b-2 border-[#FFD700] relative overflow-hidden">
            ${imgUrl ? `<img src="${esc(imgUrl)}" alt="Preview Banner" onerror="this.remove()" class="absolute inset-0 w-full h-full object-cover opacity-30 pointer-events-none" />` : ''}
            <div class="relative z-10 space-y-1">
              <div class="flex items-center gap-1.5">
                <span class="px-2 py-0.5 rounded-full bg-[#FFD700] text-[#000080] text-[9px] font-black">PREVIEW HERO BANNER</span>
                <span class="px-2 py-0.5 rounded-full text-[9px] font-black ${status === 'BUKA' ? 'bg-emerald-500/30 text-emerald-100' : 'bg-rose-500/40 text-rose-100'}">${esc(status)}</span>
              </div>
              <div class="text-sm font-black">${esc(text)}</div>
              <div class="text-[11px] text-amber-100/90"><i class="fas fa-clock text-[#FFD700] mr-1"></i>${esc(hours)}</div>
            </div>
          </div>

          <form onsubmit="window.I10PosTools.saveHeroBanner(event)" class="space-y-3">
            <div>
              <label class="block text-[11px] font-extrabold text-[#000080] mb-1">Teks Promo Utama (ANNOUNCEMENT_BANNER) *</label>
              <input type="text" id="pos-bn-text" required value="${esc(text)}" placeholder="Contoh: Promo Spesial Jumat Berkah! Diskon Makanan..." class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label class="block text-[11px] font-extrabold text-[#000080] mb-1">Jam Operasional (JAM_OPERASIONAL)</label>
                <input type="text" id="pos-bn-hours" value="${esc(hours)}" placeholder="08:00 - 21:00 WIB" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
              </div>
              <div>
                <label class="block text-[11px] font-extrabold text-[#000080] mb-1">Status Toko (STATUS_TOKO)</label>
                <select id="pos-bn-status" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold">
                  ${['BUKA', 'TUTUP', 'LIBUR'].map((sv) => `<option value="${sv}" ${status === sv ? 'selected' : ''}>${sv}</option>`).join('')}
                </select>
              </div>
            </div>
            <div>
              <label class="block text-[11px] font-extrabold text-[#000080] mb-1">URL Gambar Latar Banner Promo (Opsional)</label>
              <input type="url" id="pos-bn-img" value="${esc(imgUrl)}" placeholder="https://... (kosongkan untuk gradien Royal Maroon-Navy)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            </div>
            <button type="submit" ${toolsState.bannerSaving ? 'disabled' : ''} class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
              <i class="fas ${toolsState.bannerSaving ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'} mr-1.5"></i>Simpan &amp; Terapkan ke I10-Store
            </button>
          </form>
        </div>
      </div>`;
  }

  function renderStoreThemePanel(ctx) {
    const th = getActiveThemeDraft(ctx);
    const ratio = calcContrastRatio(th.text_main, th.surface);
    const lowContrast = ratio < 4.5;
    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onsubmit="window.I10PosTools.saveStoreTheme(event)" class="lg:col-span-7 bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-palette text-[#800000] mr-1.5"></i>Kostumisasi Tema Penuh I10-Store</h3>
              <p class="text-[11px] text-slate-500">Ubah seluruh warna etalase (<code>STORE_THEME_CONFIG</code>) secara real-time tanpa reload.</p>
            </div>
            <button type="button" onclick="window.I10PosTools.resetStoreTheme()" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[11px] font-extrabold text-slate-700 cursor-pointer"><i class="fas fa-rotate-left mr-1"></i>Reset Default</button>
          </div>

          <!-- Preset Tema -->
          <div class="space-y-1.5">
            <div class="text-[11px] font-extrabold text-[#000080]">Preset Tema Cepat</div>
            <div class="flex flex-wrap gap-1.5">
              ${STORE_THEME_PRESETS.map((pr, idx) => `
                <button type="button" onclick="window.I10PosTools.applyThemePreset(${idx})" class="px-2.5 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer">
                  <span class="w-3.5 h-3.5 rounded-full border border-black/15" style="background:${pr.theme.primary}"></span>
                  <span class="w-3.5 h-3.5 rounded-full border border-black/15 -ml-2" style="background:${pr.theme.accent}"></span>
                  <span>${esc(pr.name)}</span>
                </button>
              `).join('')}
            </div>
          </div>

          <!-- Peringatan Kontras Otomatis -->
          ${lowContrast ? `
            <div class="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
              <i class="fas fa-triangle-exclamation text-amber-600 mt-0.5"></i>
              <div><strong>Peringatan Kontras Rendah (${ratio}:1)!</strong> Warna <code>text_main</code> (${esc(th.text_main)}) di atas <code>surface</code> (${esc(th.surface)}) di bawah standar keterbacaan WCAG 4.5:1. Pertimbangkan warna lebih kontras.</div>
            </div>
          ` : `
            <div class="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">
              <i class="fas fa-check-circle mr-1"></i>Kontras teks utama vs kartu sangat jelas (${ratio}:1 &ge; 4.5:1).
            </div>
          `}

          <!-- 10 Variabel Warna -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            ${STORE_THEME_FIELDS.map((f) => `
              <div class="p-2.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <label class="block text-[10px] font-extrabold text-slate-600">${esc(f.lb)}</label>
                <div class="flex items-center gap-2">
                  <input type="color" id="th-c-${f.k}" value="${esc(th[f.k])}" oninput="window.I10PosTools.setThemeColor('${f.k}', this.value)" class="w-9 h-8 rounded-lg border cursor-pointer shrink-0" />
                  <input type="text" id="th-h-${f.k}" value="${esc(th[f.k])}" maxlength="7" pattern="^#[0-9A-Fa-f]{6}$" onchange="window.I10PosTools.setThemeColor('${f.k}', this.value)" class="flex-1 px-2.5 py-1.5 rounded-xl bg-white border text-xs font-mono font-bold uppercase" />
                </div>
              </div>
            `).join('')}
          </div>

          <button type="submit" ${toolsState.themeSaving ? 'disabled' : ''} class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
            <i class="fas ${toolsState.themeSaving ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'} mr-1.5"></i>Simpan &amp; Terapkan ke Store
          </button>
        </form>

        <!-- LIVE MINI PREVIEW CARD -->
        <div class="lg:col-span-5 space-y-3">
          <div class="bg-white rounded-3xl p-4 border border-slate-200 shadow-xs space-y-3 sticky top-24">
            <div class="text-xs font-black text-[#000080]"><i class="fas fa-eye text-[#800000] mr-1.5"></i>Live Mini Preview I10-Store</div>
            <div class="rounded-2xl overflow-hidden border border-slate-300 shadow-md" style="background:${th.bg}">
              <!-- Mini Header -->
              <div class="p-3 flex items-center justify-between" style="background:${th.primary};color:${th.primary_text};border-bottom:2px solid ${th.accent}">
                <div class="font-black text-xs">I10 Store MQ12</div>
                <span class="px-2 py-0.5 rounded-lg text-[10px] font-black" style="background:${th.accent};color:${th.secondary}">Keranjang (2)</span>
              </div>
              <!-- Mini Product Card -->
              <div class="p-3 grid grid-cols-2 gap-2.5">
                <div class="rounded-xl overflow-hidden shadow-xs border border-black/5" style="background:${th.surface}">
                  <div class="h-20 flex items-center justify-center font-black text-xs" style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:${th.accent}">MAKANAN</div>
                  <div class="p-2 space-y-1">
                    <div class="text-[11px] font-extrabold leading-tight" style="color:${th.text_main}">Nasi Kebuli Spesial MQ12</div>
                    <div class="text-xs font-black" style="color:${th.price_text}">Rp 25.000</div>
                    <div class="text-[9px] font-semibold" style="color:${th.text_muted}">&#11088; 4.9 (24) &bull; Terjual 85 porsi</div>
                    <div class="pt-1">
                      <span class="block text-center py-1 rounded-lg text-[10px] font-black" style="background:${th.primary};color:${th.primary_text}">+ Keranjang</span>
                    </div>
                  </div>
                </div>
                <div class="rounded-xl overflow-hidden shadow-xs border border-black/5" style="background:${th.surface}">
                  <div class="h-20 flex items-center justify-center font-black text-xs" style="background:linear-gradient(135deg,${th.secondary},${th.primary});color:${th.accent}">FASHION</div>
                  <div class="p-2 space-y-1">
                    <div class="text-[11px] font-extrabold leading-tight" style="color:${th.text_main}">Koko Premium Lengan Panjang</div>
                    <div class="text-xs font-black" style="color:${th.price_text}">Rp 145.000</div>
                    <div class="text-[9px] font-semibold" style="color:${th.text_muted}">Pilih Varian &bull; 300 gr</div>
                    <div class="pt-1">
                      <span class="block text-center py-1 rounded-lg text-[10px] font-black" style="background:${th.secondary};color:${th.secondary_text}">Pilih Varian</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderQrisUploader(ctx) {
    const activePayload = toolsState.decodedQrisPayload || (ctx.config && ctx.config.MASTER_QRIS_PAYLOAD) || '';
    return `
      <div class="max-w-2xl bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
        <div>
          <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-qrcode text-[#800000] mr-1.5"></i>Upload Gambar Master QRIS Statis (Decode via jsQR)</h3>
          <p class="text-[11px] text-slate-500 mt-0.5">Decode payload EMVCo statis lalu simpan ke <code>MASTER_QRIS_PAYLOAD</code>.</p>
        </div>
        <div class="rounded-2xl p-4 bg-slate-50 border-2 border-dashed border-[#800000]/40 text-center space-y-2">
          <input type="file" id="qris-img-file" accept="image/*" onchange="window.I10PosTools.decodeQrisImage(this)" class="w-full text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-black file:bg-[#800000] file:text-[#FFD700] cursor-pointer" />
          <div class="text-[11px] font-bold text-slate-600">${esc(toolsState.qrisDecodeStatus || 'Pilih gambar QRIS statis (JPG/PNG).')}</div>
        </div>
        <textarea id="qris-payload-textarea" rows="3" placeholder="000201010211..." class="w-full p-3 rounded-xl bg-slate-50 border text-xs font-mono font-bold">${esc(activePayload)}</textarea>
        <button type="button" ${toolsState.qrisSaving ? 'disabled' : ''} onclick="window.I10PosTools.saveMasterQris()" class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
          <i class="fas ${toolsState.qrisSaving ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'} mr-1.5"></i>Simpan MASTER_QRIS_PAYLOAD
        </button>
      </div>`;
  }

  function renderStaffAndBarokahanTab(ctx) {
    const bp = toolsState.barokahanPreview;
    const bf = toolsState.barokahanForm;
    const canDelSens = canPerm(ctx, 'POS_DELETE_SENSITIVE');
    return `
      <div class="space-y-4">
        <!-- 1. MANAJEMEN STAF & SAKELAR RBAC HAPUS BEP -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onsubmit="window.I10PosTools.submitStaff(event)" class="lg:col-span-5 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-user-plus text-[#800000] mr-1.5"></i>Kelola Akun Staf POS</h3>
            <div class="grid grid-cols-2 gap-2">
              <input type="text" id="stf-id" placeholder="ID Staf (kosong=baru)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-mono font-bold" />
              <select id="stf-role" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold"><option value="KASIR">KASIR</option><option value="ADMIN">ADMIN</option></select>
            </div>
            <input type="text" id="stf-nama" required placeholder="Nama Lengkap Staf *" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            <div class="grid grid-cols-2 gap-2">
              <input type="text" id="stf-hp" placeholder="No. WA / KTA" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
              <input type="text" id="stf-pin" required placeholder="PIN Akses Unik *" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-mono font-bold" />
            </div>
            <div class="grid grid-cols-2 gap-2">
              <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Tarif / Shift</label>${rpInput('stf-tarif', 50000)}</div>
              <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Insentif Omzet (%)</label><input type="number" id="stf-ins" min="0" max="100" step="0.5" value="2" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            </div>
            <div class="flex items-center justify-between gap-2">
              <select id="stf-status" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold"><option value="AKTIF">AKTIF</option><option value="NONAKTIF">NONAKTIF</option></select>
              <button type="submit" class="px-5 py-2 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] cursor-pointer">Simpan Staf</button>
            </div>

            <!-- Sakelar RBAC ALLOW_DELETE_BEP -->
            <div class="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 ${canDelSens ? '' : 'opacity-50'}">
              <div>
                <div class="text-xs font-extrabold text-[#000080]">Izinkan Hapus Riwayat BEP</div>
                <div class="text-[10px] text-slate-500">Sakelar RBAC <code>ALLOW_DELETE_BEP</code> ${canDelSens ? '(Izin POS_DELETE_SENSITIVE aktif)' : '(Dikunci oleh RBAC MQ12)'}</div>
              </div>
              <label class="inline-flex items-center ${canDelSens ? 'cursor-pointer' : 'cursor-not-allowed'}">
                <input type="checkbox" class="sr-only" ${toolsState.allowDeleteBep ? 'checked' : ''} ${canDelSens ? '' : 'disabled'} onchange="window.I10PosTools.toggleAllowDeleteBep(this.checked)" />
                <span class="w-11 h-6 rounded-full px-0.5 flex items-center ${toolsState.allowDeleteBep ? 'bg-[#800000] justify-end' : 'bg-slate-300 justify-start'}"><span class="w-5 h-5 rounded-full bg-white shadow"></span></span>
              </label>
            </div>
          </form>

          <!-- 2. HITUNG BAROKAHAN & INSENTIF STAF -->
          <div class="lg:col-span-7 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
            <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-hand-holding-dollar text-[#800000] mr-1.5"></i>Hitung Barokahan &amp; Insentif Staf</h3>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select id="bar-staf" onchange="window.I10PosTools.setBarField('id_staf', this.value)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold">
                <option value="">-- Pilih Staf --</option>
                ${toolsState.staffList.map((s) => `<option value="${esc(s.id_staf)}" ${bf.id_staf === s.id_staf ? 'selected' : ''}>${esc(s.nama_lengkap)} (${esc(s.role)} • ${esc(rp(s.tarif_per_shift))}/shift)</option>`).join('')}
              </select>
              ${rpInput('bar-bonus', bf.bonus_tambahan, { placeholder: 'Bonus Tambahan', oninput: "window.I10PosTools.setBarField('bonus_tambahan', window.parseRupiah(this.value))" })}
              <input type="date" id="bar-awal" value="${esc(bf.tgl_awal)}" onchange="window.I10PosTools.setBarField('tgl_awal', this.value)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
              <input type="date" id="bar-akhir" value="${esc(bf.tgl_akhir)}" onchange="window.I10PosTools.setBarField('tgl_akhir', this.value)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="window.I10PosTools.previewBarokahan()" class="px-4 py-2 rounded-xl pos-grad text-[#FFD700] text-xs font-black cursor-pointer"><i class="fas fa-calculator mr-1"></i>Hitung Preview</button>
              ${bp ? `
                <button type="button" onclick="window.I10PosTools.saveBarokahanSlip()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black cursor-pointer"><i class="fas fa-save mr-1"></i>Simpan Slip</button>
                <a href="${buildBarokahanWaUrl(bp)}" target="_blank" rel="noopener" class="px-4 py-2 rounded-xl bg-green-600 text-white text-xs font-black"><i class="fab fa-whatsapp mr-1"></i>Kirim Slip WA</a>
              ` : ''}
            </div>

            ${bp ? `
              <div class="rounded-2xl p-3.5 bg-gradient-to-br from-[#800000]/5 to-[#000080]/5 border border-[#800000]/25 text-xs space-y-1">
                <div class="font-black text-[#000080]">${esc(bp.nama_staf)} (${esc(bp.tgl_awal)} s/d ${esc(bp.tgl_akhir)})</div>
                <div class="flex justify-between"><span>Barokahan Shift (${bp.jumlah_shift} shift × ${esc(rp(bp.tarif_per_shift))})</span><strong>${esc(rp(bp.barokahan_shift))}</strong></div>
                <div class="flex justify-between"><span>Insentif Omzet (${bp.persen_insentif}% × ${esc(rp(bp.omzet_diproses))})</span><strong>${esc(rp(bp.insentif_omzet))}</strong></div>
                <div class="flex justify-between"><span>Bonus Tambahan</span><strong>${esc(rp(bp.bonus_tambahan))}</strong></div>
                <div class="flex justify-between text-rose-700"><span>Potongan Selisih Kas Minus</span><strong>-${esc(rp(bp.potongan_kas))}</strong></div>
                <div class="flex justify-between text-sm font-black text-emerald-700 pt-1 border-t border-slate-200"><span>TOTAL DITERIMA</span><span>${esc(rp(bp.total_diterima))}</span></div>
              </div>
            ` : '<div class="text-xs text-slate-400">Pilih staf lalu klik Hitung Preview untuk melihat kalkulasi otomatis dari Sesi Kasir &amp; Order Selesai.</div>'}
          </div>
        </div>

        <!-- 3. REKAP PEMILIK PRODUK -->
        <div class="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-2.5">
          <h4 class="text-sm font-black text-[#000080]"><i class="fas fa-handshake-angle text-[#800000] mr-1.5"></i>Rekap Pemilik Produk &amp; Hak Setoran</h4>
          <div class="overflow-x-auto border border-slate-200 rounded-2xl">
            <table class="w-full text-xs min-w-[520px]">
              <thead class="pos-grad text-[#FFD700]"><tr><th class="p-2.5 text-left">Pemilik</th><th class="p-2.5 text-left">Skema</th><th class="p-2.5 text-right">Qty</th><th class="p-2.5 text-right">Omzet Produk</th><th class="p-2.5 text-right">Hak Setoran Pemilik</th></tr></thead>
              <tbody>
                ${toolsState.rekapPemilik.length === 0 ? '<tr><td colspan="5" class="p-4 text-center text-slate-400">Belum ada transaksi produk pemilik.</td></tr>' : toolsState.rekapPemilik.map((p) => `
                  <tr class="border-b border-slate-100">
                    <td class="p-2.5 font-extrabold">${esc(p.nama_pemilik)}</td>
                    <td class="p-2.5 text-[11px]">${esc(p.skema_bagi_hasil)} (${p.persen_pemilik}%)</td>
                    <td class="p-2.5 text-right font-bold">${p.qty_terjual}</td>
                    <td class="p-2.5 text-right font-bold text-[#000080]">${esc(rp(p.omzet_produk))}</td>
                    <td class="p-2.5 text-right font-black text-[#800000]">${esc(rp(p.hak_setoran_pemilik))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <!-- 4. LOG AKTIVITAS POS -->
        <div class="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-2.5">
          <div class="flex items-center justify-between">
            <h4 class="text-sm font-black text-[#000080]"><i class="fas fa-clipboard-list text-[#800000] mr-1.5"></i>Log Aktivitas POS (${toolsState.auditLogs.length})</h4>
            <button type="button" onclick="window.I10PosTools.loadStaffAndAdminData()" class="px-3 py-1 rounded-xl bg-slate-100 text-xs font-extrabold cursor-pointer"><i class="fas fa-rotate mr-1"></i>Refresh</button>
          </div>
          <div class="overflow-x-auto max-h-72 overflow-y-auto border border-slate-200 rounded-2xl">
            <table class="w-full text-xs min-w-[580px]">
              <thead class="sticky top-0 pos-grad text-[#FFD700]"><tr><th class="p-2 text-left">Waktu WIB</th><th class="p-2 text-left">Staf / Role</th><th class="p-2 text-left">Aksi</th><th class="p-2 text-left">Target &amp; Detail</th></tr></thead>
              <tbody>
                ${toolsState.auditLogs.map((l) => `
                  <tr class="border-b border-slate-100">
                    <td class="p-2 text-[10px] font-mono whitespace-nowrap">${esc(l.timestamp_wib)}</td>
                    <td class="p-2 font-bold whitespace-nowrap">${esc(l.nama_staf)} <span class="text-[10px] text-slate-400">(${esc(l.role)})</span></td>
                    <td class="p-2"><span class="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-black text-[#000080]">${esc(l.jenis_aksi)}</span></td>
                    <td class="p-2 text-[11px] text-slate-700"><span class="font-mono font-bold">${esc(l.target_id)}</span> — ${esc(l.ringkasan_detail)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function buildBarokahanWaUrl(bp) {
    const stf = toolsState.staffList.find((s) => s.id_staf === bp.id_staf) || {};
    let hp = String(stf.kta_atau_hp || '').replace(/[^\d]/g, '');
    if (hp.startsWith('0')) hp = '62' + hp.slice(1);
    const msg = `*SLIP BAROKAHAN & INSENTIF STAF MQ12*\nNama: *${bp.nama_staf}*\nPeriode: ${bp.tgl_awal} s/d ${bp.tgl_akhir}\n\n• Barokahan Shift (${bp.jumlah_shift}x): ${rp(bp.barokahan_shift)}\n• Insentif Omzet (${bp.persen_insentif}%): ${rp(bp.insentif_omzet)}\n• Bonus Tambahan: ${rp(bp.bonus_tambahan)}\n• Potongan Selisih Kas: -${rp(bp.potongan_kas)}\n\n*TOTAL DITERIMA: ${rp(bp.total_diterima)}*\nJazakumullahu khairan atas amanahnya!`;
    return `https://wa.me/${hp}?text=${encodeURIComponent(msg)}`;
  }

  /* ==================== ACTIONS ==================== */

  async function loadBepList() {
    toolsState.bepLoading = true;
    try {
      const res = await global.I10Pos.apiPost({ action: 'listBepSimulations', pin: global.I10Pos.getPin() });
      toolsState.bepList = res.simulations || [];
      toolsState.allowDeleteBep = Boolean(res.allow_delete_bep);
    } catch (e) {}
    toolsState.bepLoading = false;
    global.I10Pos.render();
  }

  async function loadStaffAndAdminData() {
    try {
      const [stfRes, execRes, bepRes] = await Promise.all([
        global.I10Pos.apiPost({ action: 'listStaffAndLogs', pin: global.I10Pos.getPin(), limit: 50 }),
        global.I10Pos.apiPost({ action: 'getExecutiveSummary', pin: global.I10Pos.getPin() }),
        global.I10Pos.apiPost({ action: 'listBepSimulations', pin: global.I10Pos.getPin() })
      ]);
      toolsState.staffList = stfRes.staff || [];
      toolsState.auditLogs = stfRes.logs || [];
      toolsState.rekapPemilik = execRes.rekap_pemilik || [];
      toolsState.bepList = bepRes.simulations || [];
      toolsState.allowDeleteBep = Boolean(bepRes.allow_delete_bep);
      toolsState.staffLoaded = true;
    } catch (e) {}
    global.I10Pos.render();
  }

  async function saveBepSimulation(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const f = toolsState.bepForm;
    if (!String(f.nama_produk_simulasi || '').trim()) {
      global.I10Pos.toast('Nama Produk Simulasi wajib diisi.', 'warning');
      return;
    }
    const m = computeBepMetrics(f);
    toolsState.bepSaving = true;
    global.I10Pos.render();
    try {
      await global.I10Pos.apiPost({
        action: 'upsertBepSimulation',
        pin: global.I10Pos.getPin(),
        simulation: {
          id_simulasi: f.id_simulasi,
          kategori: f.kategori,
          nama_produk_simulasi: f.nama_produk_simulasi,
          rincian_hpp_json: f.rincianHpp,
          hpp_total_unit: m.hppTotal,
          harga_jual_unit: m.harga,
          biaya_variabel_persen: f.biaya_variabel_persen,
          modal_biaya_tetap: f.modal_biaya_tetap,
          target_hari: Math.max(1, m.targetHari),
          bep_unit: m.bepUnit,
          bep_rupiah: m.bepRupiah,
          target_harian_unit: m.targetHarianUnit,
          target_harian_rupiah: m.targetHarianRupiah
        }
      });
      // AUTO-RESET seluruh input & Kartu Dinamis ke 0 (Rp 0)
      toolsState.bepForm = makeZeroBepForm();
      toolsState.bepSaving = false;
      global.I10Pos.toast('Simulasi BEP tersimpan! Form & kartu otomatis di-reset ke Rp 0.', 'success');
      await loadBepList();
    } catch (e) {
      toolsState.bepSaving = false;
      global.I10Pos.toast(e.message || 'Gagal menyimpan simulasi BEP.', 'error');
      global.I10Pos.render();
    }
  }

  function previewBep(idSim) {
    const s = toolsState.bepList.find((x) => x.id_simulasi === idSim);
    if (!s) return;
    let rincian = [];
    try { rincian = typeof s.rincian_hpp_json === 'string' ? JSON.parse(s.rincian_hpp_json) : (s.rincian_hpp_json || []); } catch (e) {}
    const root = document.getElementById('pos-modal-root');
    if (!root) return;
    root.innerHTML = `
      <div class="w-full max-w-md bg-white rounded-3xl overflow-hidden shadow-2xl">
        <div class="pos-grad text-white p-4 flex items-center justify-between border-b-2 border-[#FFD700]">
          <div><div class="text-[10px] font-black text-[#FFD700]">PREVIEW SIMULASI BEP</div><div class="text-sm font-black">${esc(s.nama_produk_simulasi)}</div></div>
          <button type="button" onclick="window.I10Pos.closeModal()" class="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center cursor-pointer"><i class="fas fa-times"></i></button>
        </div>
        <div class="p-4 space-y-3 text-xs">
          <div class="space-y-1 bg-slate-50 p-3 rounded-xl border">
            <div class="font-extrabold text-[#000080] mb-1">Rincian HPP (${esc(rp(s.hpp_total_unit))}/unit):</div>
            ${rincian.map((r) => `<div class="flex justify-between"><span>${esc(r.nama)}</span><strong>${esc(rp(r.biaya))}</strong></div>`).join('') || '<div class="text-slate-400">-</div>'}
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="p-2.5 rounded-xl border">Harga Jual: <strong>${esc(rp(s.harga_jual_unit))}</strong></div>
            <div class="p-2.5 rounded-xl border">Modal Tetap: <strong>${esc(rp(s.modal_biaya_tetap))}</strong></div>
            <div class="p-2.5 rounded-xl border text-[#800000]">BEP: <strong>${s.bep_unit} unit (${esc(rp(s.bep_rupiah))})</strong></div>
            <div class="p-2.5 rounded-xl border text-amber-800">Target/Hari: <strong>${s.target_harian_unit} unit (${esc(rp(s.target_harian_rupiah))})</strong></div>
          </div>
        </div>
      </div>`;
    root.classList.remove('hidden');
  }

  function editBep(idSim) {
    const s = toolsState.bepList.find((x) => x.id_simulasi === idSim);
    if (!s) return;
    let rincian = [];
    try { rincian = typeof s.rincian_hpp_json === 'string' ? JSON.parse(s.rincian_hpp_json) : []; } catch (e) {}
    if (!Array.isArray(rincian) || rincian.length === 0) rincian = [{ nama: 'HPP Total', biaya: Number(s.hpp_total_unit) || 0 }];
    toolsState.bepForm = {
      id_simulasi: s.id_simulasi,
      kategori: s.kategori || 'F&B',
      nama_produk_simulasi: s.nama_produk_simulasi || '',
      rincianHpp: rincian,
      harga_jual_unit: Number(s.harga_jual_unit) || 0,
      biaya_variabel_persen: Number(s.biaya_variabel_persen) || 0,
      modal_biaya_tetap: Number(s.modal_biaya_tetap) || 0,
      target_hari: Number(s.target_hari) || 30
    };
    global.I10Pos.toast(`Simulasi "${s.nama_produk_simulasi}" dimuat ke form edit.`, 'info');
    global.I10Pos.render();
  }

  async function deleteBep(idSim) {
    if (!global.confirm('Hapus simulasi BEP ' + idSim + '?')) return;
    try {
      await global.I10Pos.apiPost({ action: 'deleteBepSimulation', pin: global.I10Pos.getPin(), id_simulasi: idSim });
      global.I10Pos.toast('Simulasi BEP dihapus.', 'success');
      await loadBepList();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menghapus simulasi BEP.', 'error');
    }
  }

  async function toggleAllowDeleteBep(checked) {
    try {
      await global.I10Pos.apiPost({
        action: 'saveMasterConfig',
        pin: global.I10Pos.getPin(),
        configs: { ALLOW_DELETE_BEP: checked ? 'true' : 'false' },
        updated_by: 'ADMIN_POS'
      });
      toolsState.allowDeleteBep = Boolean(checked);
      global.I10Pos.toast(`RBAC Hapus BEP ${checked ? 'DIAKTIFKAN' : 'DIKUNCI'}.`, 'success');
      global.I10Pos.render();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal mengubah sakelar RBAC.', 'error');
    }
  }

  async function submitStaff(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const g = (id) => String(((document.getElementById(id) || {}).value) || '').trim();
    try {
      await global.I10Pos.apiPost({
        action: 'upsertStaffPos',
        pin: global.I10Pos.getPin(),
        staff: {
          id_staf: g('stf-id'),
          nama_lengkap: g('stf-nama'),
          kta_atau_hp: g('stf-hp'),
          role: g('stf-role'),
          pin_akses: g('stf-pin'),
          tarif_per_shift: parseRp(g('stf-tarif')),
          persen_insentif: Number(g('stf-ins')) || 0,
          status_aktif: g('stf-status')
        }
      });
      global.I10Pos.toast('Akun staf berhasil disimpan!', 'success');
      await loadStaffAndAdminData();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan staf.', 'error');
    }
  }

  async function previewBarokahan() {
    const bf = toolsState.barokahanForm;
    if (!bf.id_staf) { global.I10Pos.toast('Pilih staf terlebih dahulu.', 'warning'); return; }
    try {
      const res = await global.I10Pos.apiPost({
        action: 'calculateBarokahanPreview',
        pin: global.I10Pos.getPin(),
        id_staf: bf.id_staf,
        tgl_awal: bf.tgl_awal,
        tgl_akhir: bf.tgl_akhir,
        bonus_tambahan: bf.bonus_tambahan
      });
      toolsState.barokahanPreview = res.preview;
      toolsState.recentSlips = res.recent_slips || [];
      global.I10Pos.render();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menghitung barokahan.', 'error');
    }
  }

  async function saveBarokahanSlip() {
    const bf = toolsState.barokahanForm;
    if (!bf.id_staf) return;
    try {
      const res = await global.I10Pos.apiPost({
        action: 'saveBarokahanSlip',
        pin: global.I10Pos.getPin(),
        id_staf: bf.id_staf,
        tgl_awal: bf.tgl_awal,
        tgl_akhir: bf.tgl_akhir,
        bonus_tambahan: bf.bonus_tambahan,
        status_bayar: 'DIBAYAR'
      });
      global.I10Pos.toast(`Slip ${res.slip.id_slip} tersimpan (${rp(res.slip.total_diterima)})!`, 'success');
      await loadStaffAndAdminData();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan slip barokahan.', 'error');
    }
  }

  function decodeQrisImage(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file || typeof global.jsQR !== 'function') return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement('canvas');
        let w = img.width; let h = img.height;
        if (Math.max(w, h) > 1200) { const r = 1200 / Math.max(w, h); w = Math.round(w * r); h = Math.round(h * r); }
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const code = global.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
        if (code && code.data) {
          toolsState.decodedQrisPayload = code.data.trim();
          toolsState.qrisDecodeStatus = 'Payload EMVCo QRIS terdeteksi (' + code.data.length + ' karakter)!';
          global.I10Pos.toast('QRIS berhasil di-decode dengan jsQR!', 'success');
        } else {
          toolsState.qrisDecodeStatus = 'QR tidak terdeteksi. Pastikan gambar jelas.';
          global.I10Pos.toast('Gagal mendeteksi QRIS.', 'error');
        }
        global.I10Pos.render();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  async function toggleStoreFlowFlag(key, checked) {
    const curState = global.I10Pos.getState();
    const nextFlow = parseStoreFlowConfig(curState && curState.config);
    nextFlow[key] = Boolean(checked);
    try {
      const res = await global.I10Pos.apiPost({
        action: 'saveMasterConfig',
        pin: global.I10Pos.getPin(),
        configs: { STORE_FLOW_CONFIG: JSON.stringify(nextFlow) },
        updated_by: 'ADMIN_POS'
      });
      if (curState && curState.config) {
        curState.config.STORE_FLOW_CONFIG = JSON.stringify(nextFlow);
      }
      const label = key === 'show_dummy_preview' ? 'Data Dummy Preview' : 'Wajib OTP Email';
      global.I10Pos.toast(`${label} ${checked ? 'DIAKTIFKAN' : 'DIMATIKAN'} (v${res.config_version || ''})!`, 'success');
      global.I10Pos.render();
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal memperbarui kontrol alur Store.', 'error');
      global.I10Pos.render();
    }
  }

  async function saveHeroBanner(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const g = (id) => String(((document.getElementById(id) || {}).value) || '').trim();
    const text = g('pos-bn-text');
    const hours = g('pos-bn-hours') || '08:00 - 21:00 WIB';
    const status = (g('pos-bn-status') || 'BUKA').toUpperCase();
    const imgUrl = g('pos-bn-img');
    if (!text) { global.I10Pos.toast('Teks Promo Banner tidak boleh kosong.', 'warning'); return; }
    toolsState.bannerSaving = true; global.I10Pos.render();
    try {
      const res = await global.I10Pos.apiPost({
        action: 'saveMasterConfig',
        pin: global.I10Pos.getPin(),
        configs: {
          ANNOUNCEMENT_BANNER: text,
          JAM_OPERASIONAL: hours,
          STATUS_TOKO: status,
          HERO_BANNER_IMAGE_URL: imgUrl
        },
        updated_by: 'ADMIN_POS'
      });
      global.I10Pos.toast(`Hero Promo Banner tersimpan (v${res.config_version || ''}) & diterapkan ke I10-Store!`, 'success');
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan Hero Promo Banner.', 'error');
    }
    toolsState.bannerSaving = false; global.I10Pos.render();
  }

  function setThemeColor(key, rawVal) {
    const val = String(rawVal || '').trim().toUpperCase();
    if (!isHex6(val)) {
      global.I10Pos.toast('Kode warna harus berformat #RRGGBB (contoh: #800000).', 'warning');
      return;
    }
    const th = getActiveThemeDraft(global.I10Pos.getState());
    th[key] = val;
    global.I10Pos.render();
  }

  function applyThemePreset(idx) {
    const pr = STORE_THEME_PRESETS[Number(idx)];
    if (!pr) return;
    toolsState.themeDraft = Object.assign({}, pr.theme);
    global.I10Pos.toast(`Preset "${pr.name}" dimuat (klik Simpan untuk menerapkan).`, 'info');
    global.I10Pos.render();
  }

  function resetStoreTheme() {
    toolsState.themeDraft = Object.assign({}, DEFAULT_STORE_THEME);
    global.I10Pos.toast('Warna dikembalikan ke Default Royal Maroon (klik Simpan untuk menerapkan).', 'info');
    global.I10Pos.render();
  }

  async function saveStoreTheme(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const th = sanitizeThemeObj(getActiveThemeDraft(global.I10Pos.getState()));
    toolsState.themeDraft = th;
    toolsState.themeSaving = true;
    global.I10Pos.render();
    try {
      const res = await global.I10Pos.apiPost({
        action: 'saveMasterConfig',
        pin: global.I10Pos.getPin(),
        configs: {
          STORE_THEME_CONFIG: JSON.stringify(th),
          THEME_PALETTE: JSON.stringify({ primary: th.primary, secondary: th.secondary, accent: th.accent })
        },
        updated_by: 'ADMIN_POS'
      });
      global.I10Pos.toast(`Tema Penuh Store tersimpan (v${res.config_version || ''}) & langsung diterapkan!`, 'success');
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan tema Store.', 'error');
    }
    toolsState.themeSaving = false;
    global.I10Pos.render();
  }

  async function saveMasterQris() {
    const ta = document.getElementById('qris-payload-textarea');
    const payload = ta ? ta.value.trim() : toolsState.decodedQrisPayload;
    if (!payload || !payload.startsWith('000201')) { global.I10Pos.toast('Payload QRIS harus diawali 000201.', 'warning'); return; }
    toolsState.qrisSaving = true; global.I10Pos.render();
    try {
      await global.I10Pos.apiPost({ action: 'saveMasterConfig', pin: global.I10Pos.getPin(), configs: { MASTER_QRIS_PAYLOAD: payload }, updated_by: 'ADMIN_POS' });
      toolsState.decodedQrisPayload = payload;
      global.I10Pos.toast('MASTER_QRIS_PAYLOAD tersimpan!', 'success');
    } catch (e) { global.I10Pos.toast(e.message || 'Gagal simpan QRIS.', 'error'); }
    toolsState.qrisSaving = false; global.I10Pos.render();
  }

  async function submitProduct(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const pf = toolsState.prodForm;
    const isFashion = pf.kategori === 'Fashion';
    try {
      const res = await global.I10Pos.apiPost({
        action: 'upsertProduct',
        pin: global.I10Pos.getPin(),
        product: {
          product_id: pf.product_id,
          nama_produk: pf.nama_produk,
          kategori: pf.kategori,
          deskripsi: pf.deskripsi,
          foto_url: pf.foto_url,
          berat_gram_default: isFashion ? (Number(pf.berat_gram) || 250) : 0,
          is_aktif: pf.is_aktif ? 'YA' : 'TIDAK',
          id_pemilik: pf.id_pemilik,
          nama_pemilik: pf.nama_pemilik || 'Usaha MQ12',
          skema_bagi_hasil: pf.skema_bagi_hasil || 'MILIK_SENDIRI',
          persen_pemilik: Number(pf.persen_pemilik) || 0
        },
        variants: [{
          sku_id: pf.sku_id || makeAutoSkuId(pf.product_id, isFashion ? pf.nama_varian : 'REG'),
          nama_varian: isFashion ? (pf.nama_varian || 'Reguler') : 'Reguler',
          harga_jual: parseRp((document.getElementById('adm-harga') || {}).value),
          hpp_weighted: parseRp((document.getElementById('adm-hpp') || {}).value),
          stok_fisik: Number(pf.stok_fisik) || 0,
          stok_minimum: Number(pf.stok_minimum) || 5,
          berat_gram: isFashion ? (Number(pf.berat_gram) || 250) : 0,
          is_aktif: pf.is_aktif ? 'YA' : 'TIDAK'
        }]
      });
      global.I10Pos.toast(`Produk "${res.product.nama_produk}" (${res.product.product_id}) tersimpan!`, 'success');
      resetProdForm();
      await global.I10Pos.refreshDashboard(true);
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan produk.', 'error');
    }
  }

  function resetProdForm() {
    const kat = toolsState.prodForm.kategori || 'F&B';
    const pid = genAutoProductId(kat);
    toolsState.prodForm = {
      isEdit: false, kategori: kat, product_id: pid, sku_id: makeAutoSkuId(pid, 'REG'),
      nama_produk: '', nama_varian: 'Reguler', harga_jual: 0, hpp_weighted: 0,
      stok_fisik: 10, stok_minimum: 5, berat_gram: 250, foto_url: '', deskripsi: '', is_aktif: true,
      id_pemilik: '', nama_pemilik: 'Usaha MQ12', skema_bagi_hasil: 'MILIK_SENDIRI', persen_pemilik: 0
    };
    global.I10Pos.render();
  }

  function fillEditSku(skuId) {
    const sku = (global.I10Pos.getState().skuCatalog || []).find((s) => s.sku_id === skuId);
    if (!sku) return;
    toolsState.prodForm = Object.assign({}, toolsState.prodForm, {
      isEdit: true,
      product_id: sku.product_id,
      sku_id: sku.sku_id,
      nama_produk: sku.nama_produk || '',
      kategori: ['F&B', 'Fashion', 'Jasa', 'Produk Digital'].includes(sku.kategori) ? sku.kategori : 'Fashion',
      nama_varian: sku.nama_varian || 'Reguler',
      harga_jual: Number(sku.harga_jual) || 0,
      stok_fisik: Number(sku.stok_fisik) || 0,
      stok_minimum: Number(sku.stok_minimum) || 5,
      is_aktif: Boolean(sku.is_aktif)
    });
    global.I10Pos.toast(`SKU ${sku.sku_id} dimuat ke form edit.`, 'info');
    global.I10Pos.render();
  }

  async function submitRestock(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const skuId = String(((document.getElementById('rst-sku-id') || {}).value) || '').trim();
    const qty = Number(((document.getElementById('rst-qty') || {}).value) || 0);
    const harga = parseRp((document.getElementById('rst-harga') || {}).value);
    const ket = String(((document.getElementById('rst-ket') || {}).value) || '').trim();
    if (!skuId || qty <= 0) { global.I10Pos.toast('Pilih SKU & qty > 0.', 'warning'); return; }
    try {
      const res = await global.I10Pos.apiPost({
        action: 'restockWeightedHpp', pin: global.I10Pos.getPin(),
        sku_id: skuId, qty_masuk: qty, harga_beli_satuan: harga, keterangan: ket || 'Restock dari I10-Pos'
      });
      global.I10Pos.toast(`Restock sukses! Stok: ${res.stok_fisik_sesudah} | HPP baru: ${rp(res.hpp_sesudah)}`, 'success');
      await global.I10Pos.refreshDashboard(true);
    } catch (e) { global.I10Pos.toast(e.message || 'Gagal restock.', 'error'); }
  }

  async function syncAllFirebase() {
    global.I10Pos.toast('Menyinkronkan ke Firebase...', 'info');
    try {
      const res = await global.I10Pos.apiPost({ action: 'syncAllToFirebase', pin: global.I10Pos.getPin() });
      global.I10Pos.toast(`Sync OK (${res.synced_counts.products} produk, ${res.synced_counts.skus} SKU).`, 'success');
    } catch (e) { global.I10Pos.toast(e.message || 'Gagal sync.', 'error'); }
  }

  global.I10PosTools = {
    renderAdminPanel,
    onOpenAdminTab: () => {
      if (toolsState.subTab === 'calculator') loadBepList();
      else if (toolsState.subTab === 'staff' || !toolsState.staffLoaded) loadStaffAndAdminData();
    },
    setSubTab: (t) => {
      toolsState.subTab = t;
      global.I10Pos.render();
      if (t === 'calculator') loadBepList();
      else if (t === 'staff') loadStaffAndAdminData();
    },
    onProdCategoryChange: (kat) => {
      toolsState.prodForm.kategori = kat;
      if (!toolsState.prodForm.isEdit) {
        toolsState.prodForm.product_id = genAutoProductId(kat);
        toolsState.prodForm.sku_id = makeAutoSkuId(toolsState.prodForm.product_id, kat === 'Fashion' ? toolsState.prodForm.nama_varian : 'REG');
      }
      global.I10Pos.render();
    },
    onProdVarianInput: (val) => {
      toolsState.prodForm.nama_varian = val;
      if (!toolsState.prodForm.isEdit) {
        toolsState.prodForm.sku_id = makeAutoSkuId(toolsState.prodForm.product_id, val);
        const skuEl = document.getElementById('adm-sku-id');
        if (skuEl) skuEl.value = toolsState.prodForm.sku_id;
      }
    },
    setProdField: (k, v) => { toolsState.prodForm[k] = v; },
    resetProdForm,
    fillEditSku,
    submitProduct,
    submitRestock,
    // BEP actions
    setBepField: (k, v) => { toolsState.bepForm[k] = v; global.I10Pos.render(); },
    setBepFieldSilent: (k, v) => { toolsState.bepForm[k] = v; },
    onBepMoney: (k, raw) => { toolsState.bepForm[k] = parseRp(raw); updateBepDynamicCardLive(); },
    onBepNumber: (k, raw) => { toolsState.bepForm[k] = Number(raw) || 0; updateBepDynamicCardLive(); },
    addHppComponent: () => { toolsState.bepForm.rincianHpp.push({ nama: '', biaya: 0 }); global.I10Pos.render(); },
    removeHppComp: (idx) => {
      if (toolsState.bepForm.rincianHpp.length > 1) toolsState.bepForm.rincianHpp.splice(idx, 1);
      else toolsState.bepForm.rincianHpp[0] = { nama: '', biaya: 0 };
      global.I10Pos.render();
    },
    updateHppCompName: (idx, v) => { if (toolsState.bepForm.rincianHpp[idx]) toolsState.bepForm.rincianHpp[idx].nama = v; },
    updateHppCompCost: (idx, raw) => { if (toolsState.bepForm.rincianHpp[idx]) toolsState.bepForm.rincianHpp[idx].biaya = parseRp(raw); updateBepDynamicCardLive(); },
    resetBepForm: () => { toolsState.bepForm = makeZeroBepForm(); global.I10Pos.render(); },
    saveBepSimulation,
    loadBepList,
    previewBep,
    editBep,
    deleteBep,
    // Banner Store, Kontrol Alur, Tema Penuh & QRIS
    toggleStoreFlowFlag,
    saveHeroBanner,
    setThemeColor,
    applyThemePreset,
    resetStoreTheme,
    saveStoreTheme,
    decodeQrisImage,
    saveMasterQris,
    // Staff, Barokahan & RBAC
    loadStaffAndAdminData,
    toggleAllowDeleteBep,
    submitStaff,
    setBarField: (k, v) => { toolsState.barokahanForm[k] = v; },
    previewBarokahan,
    saveBarokahanSlip,
    syncAllFirebase
  };
})(window);
