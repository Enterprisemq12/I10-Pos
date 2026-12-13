/**
 * I10-Pos Admin Tools Module (`pos-tools.js`)
 * Khusus akses ADMIN:
 *  1. CRUD Katalog Produk & Varian SKU (`upsertProduct`) + Sync Firebase (`syncAllToFirebase`)
 *  2. Restock Weighted Average HPP (`restockWeightedHpp`)
 *  3. Kalkulator Interaktif: HPP, Food Cost %, BEP (Unit & Rupiah), & Break-Even ROAS
 *  4. Upload Gambar Master QRIS Statis -> Decode `jsQR` -> Simpan `MASTER_QRIS_PAYLOAD` (`saveMasterConfig`)
 */
(function (global) {
  'use strict';

  const toolsState = {
    subTab: 'catalog', // catalog | restock | calculator | qris
    decodedQrisPayload: '',
    qrisDecodeStatus: '',
    qrisSaving: false,
    calc: {
      bahanBaku: 12000,
      kemasan: 1500,
      tenagaKerja: 2000,
      hargaJual: 35000,
      biayaTetapBulanan: 3000000
    }
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function rp(v) {
    return 'Rp ' + Math.round(Number(v) || 0).toLocaleString('id-ID');
  }

  function renderAdminPanel(ctx) {
    if (ctx.role !== 'ADMIN') {
      return `
        <div class="bg-white rounded-3xl p-8 text-center border border-rose-200 space-y-2">
          <i class="fas fa-lock text-3xl text-rose-600"></i>
          <h3 class="text-base font-black text-slate-900">Akses Khusus Admin Usaha</h3>
          <p class="text-xs text-slate-500">Login menggunakan PIN Admin untuk membuka CRUD Katalog, Weighted HPP, Kalkulator BEP/ROAS, dan Master QRIS.</p>
        </div>`;
    }

    const tabs = [
      { id: 'catalog', label: 'CRUD Produk', icon: 'fa-box-open' },
      { id: 'restock', label: 'Restock Weighted HPP', icon: 'fa-cubes-stacked' },
      { id: 'calculator', label: 'Kalkulator BEP/ROAS', icon: 'fa-calculator' },
      { id: 'qris', label: 'Master QRIS (jsQR)', icon: 'fa-qrcode' }
    ];

    let bodyHtml = '';
    if (toolsState.subTab === 'catalog') bodyHtml = renderCatalogForm(ctx);
    else if (toolsState.subTab === 'restock') bodyHtml = renderRestockForm(ctx);
    else if (toolsState.subTab === 'calculator') bodyHtml = renderCalculator();
    else bodyHtml = renderQrisUploader(ctx);

    return `
      <div class="space-y-4">
        <div class="bg-white rounded-3xl p-3 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap gap-1.5">
            ${tabs.map((t) => `
              <button type="button" onclick="window.I10PosTools.setSubTab('${t.id}')" class="px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer ${toolsState.subTab === t.id ? 'pos-grad text-[#FFD700] shadow' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">
                <i class="fas ${t.icon}"></i><span>${t.label}</span>
              </button>
            `).join('')}
          </div>
          <button type="button" onclick="window.I10PosTools.syncAllFirebase()" class="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#000080] text-xs font-black cursor-pointer">
            <i class="fas fa-arrows-rotate mr-1"></i>Sync All ke Firebase
          </button>
        </div>
        ${bodyHtml}
      </div>`;
  }

  function renderCatalogForm(ctx) {
    const skus = ctx.skuCatalog || [];
    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onsubmit="window.I10PosTools.submitProduct(event)" class="lg:col-span-5 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
          <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-plus-circle text-[#800000] mr-1.5"></i>Tambah / Edit Produk &amp; SKU</h3>
          <div class="grid grid-cols-2 gap-2">
            <input type="text" id="adm-prod-id" placeholder="Product ID (kosong=baru)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-mono font-bold" />
            <input type="text" id="adm-sku-id" placeholder="SKU ID (kosong=baru)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-mono font-bold" />
          </div>
          <input type="text" id="adm-nama" required placeholder="Nama Produk *" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
          <div class="grid grid-cols-2 gap-2">
            <select id="adm-kat" required class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold">
              <option value="Jasa">Jasa</option>
              <option value="F&B">F&amp;B</option>
              <option value="Fashion">Fashion</option>
              <option value="Produk Digital">Produk Digital</option>
            </select>
            <input type="text" id="adm-varian" value="Reguler" placeholder="Nama Varian (cth: Size L)" class="px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Harga Jual (Rp) *</label><input type="number" id="adm-harga" required min="0" value="0" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">HPP Awal (Rp)</label><input type="number" id="adm-hpp" min="0" value="0" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Stok Fisik</label><input type="number" id="adm-stok" min="0" value="10" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Stok Min</label><input type="number" id="adm-min" min="0" value="5" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
            <div><label class="block text-[10px] font-bold text-slate-500 mb-0.5">Berat (gr)</label><input type="number" id="adm-berat" min="0" value="250" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
          </div>
          <input type="url" id="adm-foto" placeholder="URL Foto Produk (opsional)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold" />
          <textarea id="adm-desc" rows="2" placeholder="Deskripsi singkat produk..." class="w-full px-3 py-2 rounded-xl bg-slate-50 border text-xs font-bold"></textarea>
          <div class="flex items-center justify-between gap-2">
            <label class="text-xs font-bold flex items-center gap-2"><input type="checkbox" id="adm-aktif" checked class="w-4 h-4 accent-[#800000]" /> Aktif di Store/POS</label>
            <button type="submit" class="px-5 py-2.5 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] cursor-pointer"><i class="fas fa-save mr-1"></i>Simpan Produk</button>
          </div>
        </form>

        <div class="lg:col-span-7 bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-[#000080]">Daftar SKU Terdaftar (${skus.length})</h3>
            <span class="text-[10px] text-slate-400 font-bold">Klik item untuk isi form edit</span>
          </div>
          <div class="overflow-x-auto max-h-[460px] overflow-y-auto border border-slate-200 rounded-2xl">
            <table class="w-full text-xs min-w-[460px]">
              <thead class="sticky top-0 pos-grad text-[#FFD700]">
                <tr><th class="p-2.5 text-left">Produk / Varian</th><th class="p-2.5 text-left">Kategori</th><th class="p-2.5 text-right">Harga</th><th class="p-2.5 text-right">Fisik / Lock</th><th class="p-2.5 text-center">Edit</th></tr>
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
          <p class="text-[11px] text-slate-500 mt-0.5">Rumus otomatis backend: <code>((Stok Lama × HPP Lama) + (Qty Masuk × Harga Beli)) / Total Stok Baru</code>.</p>
        </div>
        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Pilih Varian SKU *</label>
          <select id="rst-sku-id" required class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold">
            <option value="">-- Pilih SKU --</option>
            ${skus.map((s) => `<option value="${esc(s.sku_id)}">${esc(s.nama_produk)} (${esc(s.nama_varian)}) — Stok Fisik: ${s.stok_fisik}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Qty Masuk *</label><input type="number" id="rst-qty" required min="1" value="10" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
          <div><label class="block text-[11px] font-bold text-slate-600 mb-1">Harga Beli / Unit (Rp) *</label><input type="number" id="rst-harga" required min="0" value="0" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold" /></div>
        </div>
        <input type="text" id="rst-ket" placeholder="Keterangan / Supplier / No. Nota (opsional)" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border text-xs font-bold" />
        <button type="submit" class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
          <i class="fas fa-arrow-trend-up mr-1.5"></i>Simpan Restock &amp; Hitung Weighted HPP
        </button>
      </form>`;
  }

  function renderCalculator() {
    const c = toolsState.calc;
    const totalHpp = (Number(c.bahanBaku) || 0) + (Number(c.kemasan) || 0) + (Number(c.tenagaKerja) || 0);
    const harga = Math.max(1, Number(c.hargaJual) || 1);
    const marginRp = harga - totalHpp;
    const foodCostPct = (totalHpp / harga) * 100;
    const marginPct = (marginRp / harga) * 100;
    const bepUnit = marginRp > 0 ? Math.ceil((Number(c.biayaTetapBulanan) || 0) / marginRp) : 0;
    const bepRupiah = bepUnit * harga;
    const beRoas = marginPct > 0 ? (100 / marginPct) : 0;

    return `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div class="lg:col-span-5 bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-3">
          <h3 class="text-sm font-black text-[#000080]"><i class="fas fa-calculator text-[#800000] mr-1.5"></i>Input Parameter Bisnis</h3>
          ${[
            { k: 'bahanBaku', lb: 'Biaya Bahan Baku / Modal Produk per Unit (Rp)' },
            { k: 'kemasan', lb: 'Biaya Kemasan / Packaging per Unit (Rp)' },
            { k: 'tenagaKerja', lb: 'Biaya Tenaga Kerja / Variabel Lain per Unit (Rp)' },
            { k: 'hargaJual', lb: 'Harga Jual ke Konsumen (Rp)' },
            { k: 'biayaTetapBulanan', lb: 'Biaya Tetap Operasional per Bulan (Sewa/Listrik/Gaji)' }
          ].map((f) => `
            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1">${f.lb}</label>
              <input type="number" min="0" step="500" value="${c[f.k]}" oninput="window.I10PosTools.updateCalc('${f.k}', this.value)" class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-extrabold" />
            </div>
          `).join('')}
        </div>

        <div class="lg:col-span-7 space-y-3">
          <div class="grid grid-cols-2 gap-3">
            <div class="bg-white rounded-2xl p-4 border-t-4 border-[#000080] shadow-xs">
              <div class="text-[10px] font-extrabold uppercase text-slate-500">Total HPP / Unit</div>
              <div class="text-xl font-black text-[#000080] mt-1">${esc(rp(totalHpp))}</div>
              <div class="text-[11px] font-bold ${foodCostPct <= 35 ? 'text-emerald-700' : (foodCostPct <= 55 ? 'text-amber-700' : 'text-rose-700')} mt-1">Food Cost / HPP Ratio: ${foodCostPct.toFixed(1)}%</div>
            </div>
            <div class="bg-white rounded-2xl p-4 border-t-4 border-emerald-600 shadow-xs">
              <div class="text-[10px] font-extrabold uppercase text-slate-500">Margin Laba Kotor / Unit</div>
              <div class="text-xl font-black text-emerald-700 mt-1">${esc(rp(marginRp))}</div>
              <div class="text-[11px] font-bold text-emerald-700 mt-1">Gross Margin: ${marginPct.toFixed(1)}%</div>
            </div>
            <div class="bg-white rounded-2xl p-4 border-t-4 border-[#800000] shadow-xs">
              <div class="text-[10px] font-extrabold uppercase text-slate-500">Break-Even Point (BEP)</div>
              <div class="text-xl font-black text-[#800000] mt-1">${bepUnit > 0 ? bepUnit.toLocaleString('id-ID') + ' Unit' : 'Tidak Valid'}</div>
              <div class="text-[11px] font-bold text-slate-600 mt-1">Omzet BEP: ${esc(rp(bepRupiah))} / bln</div>
            </div>
            <div class="bg-white rounded-2xl p-4 border-t-4 border-[#FFD700] shadow-xs">
              <div class="text-[10px] font-extrabold uppercase text-slate-500">Break-Even ROAS (Iklan)</div>
              <div class="text-xl font-black text-amber-700 mt-1">${beRoas > 0 ? beRoas.toFixed(2) + 'x' : '-'}</div>
              <div class="text-[11px] font-bold text-slate-600 mt-1">Target ROAS minimal agar tidak rugi iklan</div>
            </div>
          </div>

          <div class="rounded-2xl p-4 pos-grad text-white text-xs space-y-1.5 border border-[#FFD700]">
            <div class="font-black text-[#FFD700]"><i class="fas fa-lightbulb mr-1"></i>Rekomendasi Analisis Cepat</div>
            <div>&bull; Food Cost ideal F&amp;B berada di <strong>25% – 35%</strong>; Fashion/Retail di <strong>40% – 55%</strong>.</div>
            <div>&bull; Jika beriklan (Meta/TikTok Ads), jaga ROAS aktual <strong>di atas ${beRoas > 0 ? (beRoas * 1.3).toFixed(2) : '2.50'}x</strong> agar tetap profit bersih setelah biaya tetap.</div>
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
          <p class="text-[11px] text-slate-500 mt-0.5">Upload gambar QRIS statis resmi toko. Sistem akan men-decode string EMVCo secara lokal dengan <code>jsQR</code> lalu menyimpannya ke <code>MASTER_QRIS_PAYLOAD</code> agar I10-Store bisa mencetak QRIS Dinamis ber-nominal otomatis.</p>
        </div>

        <div class="rounded-2xl p-4 bg-slate-50 border-2 border-dashed border-[#800000]/40 text-center space-y-2">
          <input type="file" id="qris-img-file" accept="image/*" onchange="window.I10PosTools.decodeQrisImage(this)" class="w-full text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-black file:bg-[#800000] file:text-[#FFD700] cursor-pointer" />
          <div class="text-[11px] font-bold text-slate-600">${esc(toolsState.qrisDecodeStatus || 'Pilih gambar QRIS statis (JPG/PNG) untuk di-scan otomatis.')}</div>
        </div>

        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Payload EMVCo QRIS (MASTER_QRIS_PAYLOAD)</label>
          <textarea id="qris-payload-textarea" rows="4" placeholder="000201010211..." class="w-full p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono font-bold">${esc(activePayload)}</textarea>
        </div>

        <button type="button" ${toolsState.qrisSaving ? 'disabled' : ''} onclick="window.I10PosTools.saveMasterQris()" class="w-full py-3 rounded-xl pos-grad text-[#FFD700] text-xs font-black border border-[#FFD700] shadow cursor-pointer">
          <i class="fas ${toolsState.qrisSaving ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-up'} mr-1.5"></i>Simpan MASTER_QRIS_PAYLOAD &amp; Push ke Firebase
        </button>
      </div>`;
  }

  function decodeQrisImage(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    if (typeof global.jsQR !== 'function') {
      global.I10Pos.toast('Library jsQR belum termuat.', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxSide = 1200;
        let w = img.width;
        let h = img.height;
        if (Math.max(w, h) > maxSide) {
          const r = maxSide / Math.max(w, h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const code = global.jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });

        if (code && code.data) {
          toolsState.decodedQrisPayload = code.data.trim();
          toolsState.qrisDecodeStatus = code.data.startsWith('000201')
            ? 'Berhasil decode payload EMVCo QRIS valid (' + code.data.length + ' karakter)!'
            : 'QR terbaca, namun pastikan berformat standar EMVCo QRIS (diawali 000201).';
          global.I10Pos.toast('QRIS berhasil di-decode dengan jsQR!', 'success');
        } else {
          toolsState.qrisDecodeStatus = 'QR Code tidak terdeteksi. Pastikan gambar jelas & tidak terpotong.';
          global.I10Pos.toast('Gagal mendeteksi QRIS pada gambar.', 'error');
        }
        global.I10Pos.render();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  async function saveMasterQris() {
    const ta = document.getElementById('qris-payload-textarea');
    const payload = ta ? ta.value.trim() : toolsState.decodedQrisPayload;
    if (!payload || !payload.startsWith('000201')) {
      global.I10Pos.toast('Payload QRIS harus valid (diawali 000201).', 'warning');
      return;
    }
    toolsState.qrisSaving = true;
    global.I10Pos.render();
    try {
      await global.I10Pos.apiPost({
        action: 'saveMasterConfig',
        pin: global.I10Pos.getPin(),
        configs: { MASTER_QRIS_PAYLOAD: payload },
        updated_by: 'ADMIN_POS'
      });
      toolsState.decodedQrisPayload = payload;
      global.I10Pos.toast('MASTER_QRIS_PAYLOAD tersimpan & langsung aktif di I10-Store!', 'success');
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan MASTER_QRIS_PAYLOAD.', 'error');
    }
    toolsState.qrisSaving = false;
    global.I10Pos.render();
  }

  async function submitProduct(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const g = (id) => String(((document.getElementById(id) || {}).value) || '').trim();
    try {
      const res = await global.I10Pos.apiPost({
        action: 'upsertProduct',
        pin: global.I10Pos.getPin(),
        product: {
          product_id: g('adm-prod-id'),
          nama_produk: g('adm-nama'),
          kategori: g('adm-kat'),
          deskripsi: g('adm-desc'),
          foto_url: g('adm-foto'),
          berat_gram_default: Number(g('adm-berat')) || 250,
          is_aktif: Boolean((document.getElementById('adm-aktif') || {}).checked) ? 'YA' : 'TIDAK'
        },
        variants: [{
          sku_id: g('adm-sku-id'),
          nama_varian: g('adm-varian') || 'Reguler',
          harga_jual: Number(g('adm-harga')) || 0,
          hpp_weighted: Number(g('adm-hpp')) || 0,
          stok_fisik: Number(g('adm-stok')) || 0,
          stok_minimum: Number(g('adm-min')) || 5,
          berat_gram: Number(g('adm-berat')) || 250,
          is_aktif: Boolean((document.getElementById('adm-aktif') || {}).checked) ? 'YA' : 'TIDAK'
        }]
      });
      global.I10Pos.toast(`Produk "${res.product.nama_produk}" berhasil disimpan & sinkron Firebase!`, 'success');
      await global.I10Pos.refreshDashboard(true);
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal menyimpan produk.', 'error');
    }
  }

  function fillEditSku(skuId) {
    const sku = (global.I10Pos.getState().skuCatalog || []).find((s) => s.sku_id === skuId);
    if (!sku) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('adm-prod-id', sku.product_id || '');
    set('adm-sku-id', sku.sku_id || '');
    set('adm-nama', sku.nama_produk || '');
    set('adm-kat', sku.kategori || 'Fashion');
    set('adm-varian', sku.nama_varian || 'Reguler');
    set('adm-harga', sku.harga_jual || 0);
    set('adm-stok', sku.stok_fisik || 0);
    set('adm-min', sku.stok_minimum || 5);
    global.I10Pos.toast(`Data SKU ${sku.sku_id} dimuat ke form edit.`, 'info');
  }

  async function submitRestock(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    const skuId = String(((document.getElementById('rst-sku-id') || {}).value) || '').trim();
    const qty = Number(((document.getElementById('rst-qty') || {}).value) || 0);
    const harga = Number(((document.getElementById('rst-harga') || {}).value) || 0);
    const ket = String(((document.getElementById('rst-ket') || {}).value) || '').trim();
    if (!skuId || qty <= 0) {
      global.I10Pos.toast('Pilih SKU dan masukkan qty masuk > 0.', 'warning');
      return;
    }
    try {
      const res = await global.I10Pos.apiPost({
        action: 'restockWeightedHpp',
        pin: global.I10Pos.getPin(),
        sku_id: skuId,
        qty_masuk: qty,
        harga_beli_satuan: harga,
        keterangan: ket || 'Restock dari I10-Pos'
      });
      global.I10Pos.toast(`Restock sukses! Stok baru: ${res.stok_fisik_sesudah} | Weighted HPP baru: ${rp(res.hpp_sesudah)}`, 'success');
      await global.I10Pos.refreshDashboard(true);
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal restock.', 'error');
    }
  }

  async function syncAllFirebase() {
    global.I10Pos.toast('Menyinkronkan seluruh database ke Firebase...', 'info');
    try {
      const res = await global.I10Pos.apiPost({ action: 'syncAllToFirebase', pin: global.I10Pos.getPin() });
      global.I10Pos.toast(`Sinkronisasi selesai (${res.synced_counts.products} produk, ${res.synced_counts.skus} SKU, ${res.synced_counts.orders_live} order live).`, 'success');
    } catch (e) {
      global.I10Pos.toast(e.message || 'Gagal sinkronisasi Firebase.', 'error');
    }
  }

  global.I10PosTools = {
    renderAdminPanel,
    setSubTab: (t) => { toolsState.subTab = t; global.I10Pos.render(); },
    updateCalc: (k, v) => { toolsState.calc[k] = Number(v) || 0; global.I10Pos.render(); },
    decodeQrisImage,
    saveMasterQris,
    submitProduct,
    fillEditSku,
    submitRestock,
    syncAllFirebase
  };
})(window);
