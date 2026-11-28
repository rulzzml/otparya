// Inti bot order nomor OTP: data, katalog, order, deposit QRIS Dipay, pemantau OTP. Dipakai adapter Telegram / WhatsApp.
import fs from 'fs';
import path from 'path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rp = (n) => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const now = () => Date.now();
const clean = (s) => String(s ?? '').replace(/[*_`~]/g, '').trim();

class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.d = { users: {}, orders: {}, deposits: {}, meta: {} };
    if (fs.existsSync(file)) {
      try {
        this.d = { ...this.d, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
      } catch (e) {
        fs.copyFileSync(file, file + '.rusak-' + now());
        console.error('[db] file data rusak, dibuat ulang (salinan disimpan):', e.message);
      }
    }
    this.t = null;
    const flush = () => this.flush();
    process.on('exit', flush);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
  }
  save() {
    clearTimeout(this.t);
    this.t = setTimeout(() => this.flush(), 300);
  }
  flush() {
    clearTimeout(this.t);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.d));
    fs.renameSync(tmp, this.file);
  }
}

async function http(url, opt = {}, timeout = 30000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { ...opt, signal: ac.signal });
    const txt = await r.text();
    let j;
    try { j = JSON.parse(txt); } catch { throw new Error('Respon server tidak valid (HTTP ' + r.status + ')'); }
    if (!r.ok) {
      const e = new Error(String(j.detail || j.error || j.message || 'HTTP ' + r.status));
      e.status = r.status;
      throw e;
    }
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Server tidak merespons, coba lagi');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export function createCore({ setting, dataFile, notify, sendFile, platform }) {
  const S = setting;
  const db = new Store(dataFile);
  const D = db.d;
  D.meta = D.meta || {};
  const otpBase = S.otp.baseUrl.replace(/\/+$/, '');
  const dpBase = S.dipay.baseUrl.replace(/\/+$/, '');
  const markup = Math.max(0, Math.round(Number(S.markup) || 0));
  const PER = platform === 'wa' ? 6 : 10;
  const CPER = platform === 'wa' ? 6 : 12;
  const locks = new Map();
  const cache = new Map();
  const sessions = new Map();

  const otp = (p, q = {}) => http(otpBase + '/api/dev/' + p + '?' + new URLSearchParams({ apikey: S.otp.apikey, ...q }));
  const dipay = {
    create: (amount, ref, note) => http(dpBase + '/api/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: S.dipay.apikey }, body: JSON.stringify({ amount, ref, note }) }),
    status: (id) => http(dpBase + '/api/status?' + new URLSearchParams({ id, apikey: S.dipay.apikey })),
  };

  const lock = (key, fn) => {
    const prev = locks.get(key) || Promise.resolve();
    const run = prev.then(fn, fn);
    locks.set(key, run.catch(() => {}));
    return run;
  };
  const cached = async (key, ttl, fn) => {
    const c = cache.get(key);
    if (c && c.exp > now()) return c.v;
    const v = await fn();
    cache.set(key, { v, exp: now() + ttl });
    return v;
  };

  const isOwner = (uid) => (S.owners || []).map(String).includes(String(uid));
  const user = (uid, name) => {
    let u = D.users[uid];
    if (!u) {
      u = D.users[uid] = { id: String(uid), name: clean(name).slice(0, 40), balance: 0, joined: now(), spent: 0 };
      db.save();
    } else if (name && clean(name) && u.name !== clean(name).slice(0, 40)) {
      u.name = clean(name).slice(0, 40);
      db.save();
    }
    return u;
  };
  const sess = (uid, v) => {
    if (v !== undefined) sessions.set(uid, v);
    return sessions.get(uid) || {};
  };
  const addBal = (uid, n) => {
    D.users[uid].balance = Math.max(0, Math.round(D.users[uid].balance + n));
    db.save();
    return D.users[uid].balance;
  };
  const servers = () => (S.servers || []).filter((s) => s.aktif !== false);
  const srv = (id) => servers().find((s) => String(s.id) === String(id));
  const B = (label, id) => ({ label, id });
  const home = [B('🏠 Menu', 'm')];

  // ---------- Tampilan ----------
  const menu = (uid, welcome) => {
    const u = D.users[uid];
    const rows = [[B('🛒 Beli Nomor', 'buy'), B('⭐ Favorit', 'fav')], [B('💳 Deposit', 'dep'), B('👛 Saldo & Riwayat', 'bal')], [B('📋 Order Aktif', 'act'), B('❓ Bantuan', 'help')]];
    if (isOwner(uid)) rows.push([B('👑 Panel Pemilik', 'own')]);
    return {
      text: (welcome ? `👋 Selamat datang di *${S.botName}*!\n${S.welcome ? S.welcome + '\n' : ''}\n` : '') + (D.meta.maint ? `🛠️ *Order sedang maintenance*\n${clean(D.meta.maintMsg) || 'Pembelian nomor ditutup sementara.'}\n_Deposit & cek OTP tetap bisa._\n\n` : '') + `🏪 *${S.botName}*\n👛 Saldo: *${rp(u.balance)}*\n🆔 ID: \`${u.id}\`\n\nPilih menu di bawah:`,
      buttons: rows,
    };
  };

  const help = () => ({
    text: `❓ *Bantuan ${S.botName}*\n\n${S.helpText || 'Ada kendala order, deposit, atau OTP tidak masuk? Hubungi admin.'}${S.adminWa ? `\n\n📞 Admin: wa.me/${String(S.adminWa).replace(/\D/g, '').replace(/^0/, '62')}` : ''}\n\n_Cara order: Beli Nomor → pilih server → negara → layanan → Beli. OTP dikirim otomatis ke chat ini._${platform === 'wa' ? '\n\n_Perintah: menu · cari <nama layanan> · saldo · deposit <nominal>_' : '\n\n_Perintah: /start menu · /cari nama layanan · /saldo · /deposit nominal_'}`,
    buttons: [home],
  });

  const maintScreen = () => ({ text: `🛠️ *Order sedang maintenance*\n${clean(D.meta.maintMsg) || 'Pembelian nomor ditutup sementara, silakan coba lagi nanti.'}\n\n_Deposit, saldo, dan cek OTP tetap bisa dipakai._`, buttons: [home] });

  const serverList = () => {
    if (D.meta.maint) return maintScreen();
    const rows = [];
    const list = servers();
    for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2).map((s) => B('📡 ' + s.nama, 's:' + s.id + ':0')));
    rows.push(home);
    return { text: '🛒 *Beli Nomor*\nPilih server:', buttons: rows };
  };

  const countryList = async (sv) => {
    const list = await cached('c:' + sv, 600000, () => otp('countries', { server: sv }));
    const def = String(srv(sv)?.negaraDefault ?? (sv === '4' ? 'id' : '6'));
    return [...list].sort((a, b) => (b.code === def) - (a.code === def));
  };

  const countries = async (uid, sv, page, q = '') => {
    const s = srv(sv);
    if (!s) throw new Error('Server tidak tersedia');
    if (s.tanpaNegara) return loadServices(uid, sv, s.negaraDefault || 'ID');
    let all = await countryList(sv);
    if (q) all = all.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()) || String(c.code).toLowerCase() === q.toLowerCase());
    sess(uid, { mode: 'country', sv, q });
    if (!all.length) return { text: `🔍 Negara "*${clean(q)}*" tidak ditemukan. Ketik nama negara lain:`, buttons: [[B('🌍 Semua Negara', 's:' + sv + ':0')], [B('⬅️ Server', 'buy'), ...home]] };
    const pages = Math.ceil(all.length / CPER);
    page = Math.max(0, Math.min(page, pages - 1));
    const rows = [];
    const slice = all.slice(page * CPER, page * CPER + CPER);
    for (let i = 0; i < slice.length; i += 2) rows.push(slice.slice(i, i + 2).map((c) => B(clean(`${c.flag || ''} ${c.name}`), 'c:' + sv + ':' + c.code)));
    const nav = [];
    if (page > 0) nav.push(B('⬅️ Sebelumnya', (q ? 'cq:' : 's:') + sv + ':' + (page - 1)));
    if (page < pages - 1) nav.push(B('Berikutnya ➡️', (q ? 'cq:' : 's:') + sv + ':' + (page + 1)));
    if (nav.length) rows.push(nav);
    rows.push([B('⬅️ Server', 'buy'), ...home]);
    return { text: `🌍 *${s.nama}*${q ? `\n🔍 Cari: *${clean(q)}*` : ''}\nPilih negara (hal ${page + 1}/${pages}).\n_Ketik nama negara untuk mencari, contoh: indonesia_`, buttons: rows };
  };

  const loadServices = async (uid, sv, country) => {
    const s = srv(sv);
    if (!s) throw new Error('Server tidak tersedia');
    const raw = await otp('services', { server: sv, country });
    const top = (S.layananPopuler || []).map((x) => String(x).toLowerCase());
    const rank = (n) => {
      n = n.toLowerCase();
      const i = top.findIndex((t) => n === t);
      if (i >= 0) return i * 2;
      const j = top.findIndex((t) => n.includes(t));
      return j >= 0 ? j * 2 + 1 : 999;
    };
    const items = raw.filter((it) => Number(it.count ?? 1) > 0 && Number(it.price) > 0).map((it) => ({
      p: String(it.produk), n: clean(it.service_name) || String(it.produk), o: it.provider != null ? String(it.provider) : '', price: Number(it.price), sell: Number(it.price) + markup, cnt: Number(it.count || 0),
    })).sort((a, b) => rank(a.n) - rank(b.n) || a.n.localeCompare(b.n));
    let cn = s.nama;
    if (!s.tanpaNegara) {
      const c = (await countryList(sv)).find((x) => String(x.code) === String(country));
      cn = clean(`${c?.flag || ''} ${c?.name || country}`);
    }
    sess(uid, { mode: 'svc', sv, c: String(country), cn, items, q: '' });
    return services(uid, 0, '');
  };

  const services = (uid, page, q) => {
    const st = sess(uid);
    if (st.mode !== 'svc' || !st.items) throw new Error('Sesi habis, pilih ulang server');
    if (!st.items.length) return { text: 'Layanan kosong / stok habis untuk negara ini.', buttons: [[B('⬅️ Negara', 's:' + st.sv + ':0'), ...home]] };
    st.q = q;
    sess(uid, st);
    const idx = st.items.map((it, i) => (!q || it.n.toLowerCase().includes(q.toLowerCase()) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return { text: `🔍 Layanan "*${clean(q)}*" tidak ditemukan. Ketik nama lain atau pilih:`, buttons: [[B('📃 Semua Layanan', 'va')], [B('⬅️ Negara', 's:' + st.sv + ':0'), ...home]] };
    const pages = Math.ceil(idx.length / PER);
    page = Math.max(0, Math.min(page, pages - 1));
    const rows = idx.slice(page * PER, page * PER + PER).map((i) => [B(`${st.items[i].n} · ${rp(st.items[i].sell)}`, 'v:' + i)]);
    const nav = [];
    if (page > 0) nav.push(B('⬅️ Sebelumnya', 'vp:' + (page - 1)));
    if (page < pages - 1) nav.push(B('Berikutnya ➡️', 'vp:' + (page + 1)));
    if (nav.length) rows.push(nav);
    rows.push(q ? [B('🔍 Cari Lagi', 'q'), B('📃 Semua Layanan', 'va')] : [B('🔍 Cari Layanan', 'q')]);
    rows.push([B('⬅️ Negara', 's:' + st.sv + ':0'), ...home]);
    return { text: `📱 *${srv(st.sv)?.nama || 'Server ' + st.sv} · ${st.cn}*${q ? `\n🔍 Cari: *${clean(q)}*` : ''}\nPilih layanan (hal ${page + 1}/${pages}, ${idx.length} layanan).\n_Ketik nama layanan untuk mencari, contoh: whatsapp_`, buttons: rows };
  };

  const item = (uid, i) => {
    const st = sess(uid);
    if (st.mode !== 'svc' || !st.items?.[i]) throw new Error('Sesi habis, pilih ulang layanan');
    return [st, st.items[i]];
  };

  const detail = (uid, i) => {
    const [st, it] = item(uid, i);
    const fav = (D.users[uid].favs || []).some((f) => f.sv === st.sv && f.cc === st.c && f.p === it.p && f.o === it.o);
    return {
      text: `🧾 *Konfirmasi Order*\n\nLayanan: *${it.n}*\nServer: ${srv(st.sv)?.nama || st.sv}\nNegara: ${st.cn}\nStok: ${it.cnt.toLocaleString('id-ID')}\nHarga: *${rp(it.sell)}*\n\nSaldo Anda: ${rp(D.users[uid].balance)}`,
      buttons: [[B('✅ Beli ' + rp(it.sell), 'b:' + i)], [fav ? B('⭐ Sudah di Favorit', 'fav') : B('⭐ Simpan Favorit', 'fv:' + i)], [B('⬅️ Kembali', 'vp:0'), ...home]],
    };
  };

  // ---------- Favorit & beli lagi ----------
  const short = (s) => (s.length > 18 ? s.slice(0, 17) + '…' : s);
  const favAdd = (uid, i) => {
    const [st, it] = item(uid, i);
    const u = D.users[uid];
    u.favs = (u.favs || []).filter((f) => !(f.sv === st.sv && f.cc === st.c && f.p === it.p && f.o === it.o));
    if (u.favs.length >= 10) return { alert: 'Favorit penuh (maks 10). Hapus salah satu dulu.', screen: favList(uid) };
    u.favs.push({ sv: st.sv, cc: st.c, cn: st.cn, p: it.p, o: it.o, n: it.n });
    db.save();
    return { alert: '⭐ Disimpan ke Favorit', screen: detail(uid, i) };
  };
  const favList = (uid) => {
    const f = D.users[uid].favs || [];
    if (!f.length) return { text: '⭐ *Favorit*\n\nBelum ada layanan favorit.\n_Buka layanan lalu tekan ⭐ Simpan Favorit._', buttons: [[B('🛒 Beli Nomor', 'buy'), ...home]] };
    return {
      text: '⭐ *Favorit*\nPilih layanan untuk beli (harga terbaru dicek dulu):\n\n' + f.map((x, k) => `${k + 1}. ${x.n} · ${x.cn} · ${srv(x.sv)?.nama || 'Server ' + x.sv}`).join('\n'),
      buttons: [...f.map((x, k) => [B(`🛒 ${short(x.n)} ${short(x.cn)}`, 'fb:' + k), B('🗑️ Hapus', 'fd:' + k)]), home],
    };
  };
  // Muat ulang daftar layanan (harga & stok terbaru) lalu cari layanan yang sama.
  const findSame = async (uid, sv, cc, p, o) => {
    if (!srv(sv)) throw new Error('Server ini sudah tidak dijual');
    await loadServices(uid, sv, cc);
    const i = (sess(uid).items || []).findIndex((x) => x.p === p && x.o === (o || ''));
    if (i < 0) throw new Error('Layanan ini sedang kosong / stok habis');
    return i;
  };
  const favOpen = async (uid, k) => {
    if (D.meta.maint) return maintScreen();
    const f = (D.users[uid].favs || [])[k];
    if (!f) throw new Error('Favorit tidak ditemukan');
    return detail(uid, await findSame(uid, f.sv, f.cc, f.p, f.o));
  };
  const favDel = (uid, k) => {
    const u = D.users[uid];
    if (!(u.favs || [])[k]) throw new Error('Favorit tidak ditemukan');
    u.favs.splice(k, 1);
    db.save();
    return { alert: 'Favorit dihapus', screen: favList(uid) };
  };
  const buyAgain = async (uid, id) => {
    if (D.meta.maint) return maintScreen();
    const o = myOrder(uid, id);
    if (!o.p) throw new Error('Order lama, silakan pilih ulang lewat Beli Nomor');
    return buy(uid, await findSame(uid, o.server, o.cc, o.p, o.o));
  };

  const statusLabel = (o) => (o.resendWaiting ? '📨 Menunggu SMS Baru' : { pending: '⏳ Menunggu OTP', success: '✅ Berhasil', canceled: '❌ Dibatalkan', expired: '⌛ Kadaluarsa' }[o.status] || o.status);
  const orderText = (o) => `📲 *${o.service}*\nNomor: \`${o.number || '-'}\`\nHarga: ${rp(o.price)}\nStatus: *${statusLabel(o)}*`
    + (o.otp ? `\n\n🔑 OTP${o.resendWaiting ? ' terakhir' : ''}: \`${o.otp}\`` : '')
    + (o.refunded ? `\n\n💰 Saldo ${rp(o.price)} sudah dikembalikan.` : '')
    + (o.status === 'pending' && o.waReady ? '\n\n📲 *Cara pakai:* masukkan nomor di WhatsApp resmi sampai layar *"Gunakan ponsel lain"* (kode 6 digit), lalu tekan *🔑 Minta Kode* (maks 5 menit setelah beli).' : '')
    + (o.status === 'pending' && !o.waReady ? '\n\n_OTP dikirim otomatis ke chat ini begitu masuk._' : '')
    + (o.resendWaiting ? '\n\n_Resend dikirim. OTP baru dikirim otomatis begitu masuk._' : '');
  const orderKb = (o) => {
    const again = o.p ? [[B('🔁 Beli Lagi ' + short(o.service), 'ba:' + o.id)]] : [];
    if (o.status === 'pending') return [...(o.waReady ? [[B('🔑 Minta Kode', 'w:' + o.id)]] : []), [B('🔄 Cek OTP', 'k:' + o.id), B('❌ Batalkan', 'x:' + o.id)], home];
    if (o.status === 'success') return [...(o.canResend ? [[B('🔁 Resend OTP', 'r:' + o.id)]] : o.resendWaiting ? [[B('🔄 Cek OTP Baru', 'k:' + o.id)]] : []), ...again, [B('🛒 Beli Lain', 'buy'), ...home]];
    return [...again, [B('🛒 Beli Lain', 'buy'), ...home]];
  };
  const orderScreen = (o) => ({ text: orderText(o), buttons: orderKb(o) });

  const myOrder = (uid, id) => {
    const o = D.orders[id];
    if (!o || o.user !== String(uid)) throw new Error('Order tidak ditemukan');
    return o;
  };

  // Samakan order lokal dengan status di web OTP; refund saldo pembeli sekali bila dibatalkan / kadaluarsa.
  const apply = (o, r) => {
    if (['canceled', 'expired'].includes(o.status) || (o.status === 'success' && r.status === 'pending')) return false;
    const before = JSON.stringify([o.status, o.otp, o.resendWaiting]);
    if (r.number) o.number = String(r.number);
    const otpVal = r.otp && r.otp !== 'Waiting' ? String(r.otp) : '';
    if (otpVal) o.otp = otpVal;
    o.status = ['pending', 'success', 'canceled', 'expired'].includes(r.status) ? r.status : o.status;
    o.resendWaiting = !!r.resend_waiting;
    o.canResend = !!r.can_resend;
    o.waReady = !!r.wa_ready;
    if (r.expires_at_ms) o.expires = Number(r.expires_at_ms);
    if (['canceled', 'expired'].includes(o.status) && !o.refunded && !o.otp) {
      o.refunded = true;
      addBal(o.user, o.price);
      D.users[o.user].spent = Math.max(0, (D.users[o.user].spent || 0) - o.price);
    }
    db.save();
    return before !== JSON.stringify([o.status, o.otp, o.resendWaiting]);
  };

  const buy = (uid, i) => lock('u:' + uid, async () => {
    if (D.meta.maint) return maintScreen();
    const [st, it] = item(uid, i);
    const u = D.users[uid];
    if (u.balance < it.sell) {
      return { text: `⚠️ *Saldo tidak cukup*\nHarga: ${rp(it.sell)}\nSaldo: ${rp(u.balance)}\n\nSilakan deposit dulu.`, buttons: [[B('💳 Deposit', 'dep')], [B('⬅️ Kembali', 'v:' + i), ...home]] };
    }
    addBal(uid, -it.sell);
    let r;
    try {
      r = await otp('order', { server: st.sv, country: st.c, produk: it.p, ...(it.o ? { provider: it.o } : {}) });
    } catch (e) {
      addBal(uid, it.sell);
      const msg = String(e.message);
      if (/saldo|balance/i.test(msg)) {
        alertOwners(`⚠️ Order pembeli gagal karena saldo akun web OTP kurang.\nLayanan: ${it.n} (${rp(it.price)})\nSegera isi saldo web OTP.`);
        return { text: '⚠️ Layanan sedang gangguan, saldo Anda tidak terpotong. Silakan coba beberapa saat lagi atau hubungi admin.', buttons: [home] };
      }
      return { text: `⚠️ Order gagal: ${clean(msg)}\nSaldo Anda tidak terpotong.`, buttons: [[B('⬅️ Kembali', 'va'), ...home]] };
    }
    const o = D.orders[r.id] = { id: String(r.id), user: String(uid), service: it.n, server: st.sv, cc: st.c, p: it.p, o: it.o, country: st.cn, price: it.sell, cost: Number(r.price || it.price), status: 'pending', created: now(), otp: '' };
    u.spent = (u.spent || 0) + it.sell;
    apply(o, r);
    return orderScreen(o);
  });

  const check = async (uid, id) => {
    const o = myOrder(uid, id);
    if (['pending', 'success'].includes(o.status)) apply(o, await otp('status', { id }));
    if (o.status === 'pending') return { alert: 'Belum ada SMS masuk, tunggu sebentar.', screen: orderScreen(o) };
    if (o.resendWaiting) return { alert: 'Belum ada SMS baru, tunggu sebentar.', screen: orderScreen(o) };
    return { screen: orderScreen(o) };
  };

  const cancel = (uid, id) => lock('o:' + id, async () => {
    const o = myOrder(uid, id);
    if (o.status !== 'pending') return { alert: 'Order tidak bisa dibatalkan', screen: orderScreen(o) };
    const r = await otp('cancel', { id });
    apply(o, { ...r, status: r.status || 'canceled' });
    if (o.status === 'pending') apply(o, await otp('status', { id }));
    return { alert: o.refunded ? 'Order dibatalkan, saldo dikembalikan' : 'Permintaan batal dikirim', screen: orderScreen(o) };
  });

  const resend = async (uid, id) => {
    const o = myOrder(uid, id);
    apply(o, await otp('resend', { id }));
    return { alert: 'Resend dikirim, tunggu SMS baru', screen: orderScreen(o) };
  };

  const reqCode = async (uid, id) => {
    const o = myOrder(uid, id);
    apply(o, await otp('request-code', { id }));
    return { alert: 'Kode diminta, tunggu ±3 menit', screen: orderScreen(o) };
  };

  const active = (uid) => {
    const list = Object.values(D.orders).filter((o) => o.user === String(uid) && (o.status === 'pending' || o.resendWaiting)).sort((a, b) => b.created - a.created).slice(0, 10);
    if (!list.length) return { text: '📋 Tidak ada order aktif.', buttons: [[B('🛒 Beli Nomor', 'buy'), ...home]] };
    return { text: '📋 *Order Aktif*\n\n' + list.map((o, i) => `${i + 1}. ${o.service} · \`${o.number}\` · ${statusLabel(o)}`).join('\n'), buttons: [...list.map((o) => [B(`🔎 ${o.service.slice(0, 20)} ${String(o.number).slice(-4)}`, 'o:' + o.id)]), home] };
  };

  const balance = (uid) => {
    const u = D.users[uid];
    const ord = Object.values(D.orders).filter((o) => o.user === String(uid)).sort((a, b) => b.created - a.created).slice(0, 8);
    const dep = Object.values(D.deposits).filter((d) => d.user === String(uid)).sort((a, b) => b.created - a.created).slice(0, 5);
    const dt = (t) => new Date(t).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return {
      text: `👛 *Saldo: ${rp(u.balance)}*\n🆔 ID: \`${u.id}\`\nTotal belanja: ${rp(u.spent || 0)}\n\n*Order terakhir:*\n${ord.length ? ord.map((o) => `• ${dt(o.created)} ${o.service} ${rp(o.price)} · ${statusLabel(o)}${o.otp ? ' · OTP ' + o.otp : ''}`).join('\n') : '-'}\n\n*Deposit terakhir:*\n${dep.length ? dep.map((d) => `• ${dt(d.created)} ${rp(d.amount)} · ${{ pending: '⏳ Menunggu', paid: '✅ Berhasil', expired: '⌛ Kadaluarsa' }[d.status] || d.status}`).join('\n') : '-'}`,
      buttons: [[B('💳 Deposit', 'dep'), ...home]],
    };
  };

  // ---------- Deposit QRIS Dipay ----------
  const depMin = () => Math.max(1, Number(S.deposit?.min) || 1000);
  const depMax = () => Math.max(depMin(), Number(S.deposit?.max) || 5000000);
  const depMenu = (uid) => {
    sess(uid, { mode: 'dep' });
    const pre = (S.deposit?.pilihan || [10000, 20000, 50000, 100000]).filter((n) => n >= depMin() && n <= depMax());
    const rows = [];
    for (let i = 0; i < pre.length; i += 2) rows.push(pre.slice(i, i + 2).map((n) => B(rp(n), 'd:' + n)));
    rows.push(home);
    return { text: `💳 *Deposit Saldo (QRIS)*\nMinimal ${rp(depMin())}, maksimal ${rp(depMax())}.\n\nPilih nominal atau *ketik nominal lain*, contoh: 25000`, buttons: rows };
  };

  const deposit = (uid, n) => lock('d:' + uid, async () => {
    n = Math.round(Number(n));
    if (!(n >= depMin() && n <= depMax())) return { text: `⚠️ Nominal deposit ${rp(depMin())} sampai ${rp(depMax())}.`, buttons: [[B('💳 Deposit', 'dep'), ...home]] };
    const open = Object.values(D.deposits).filter((d) => d.user === String(uid) && d.status === 'pending');
    if (open.length >= 3) return { text: '⚠️ Masih ada 3 deposit menunggu pembayaran. Bayar atau tunggu kadaluarsa dulu.', buttons: [...open.map((d) => [B('🔄 Cek ' + rp(d.amount), 'dc:' + d.id)]), home] };
    sess(uid, {});
    const ref = `${platform}-${String(uid).replace(/\W/g, '').slice(-20)}-${now().toString(36)}`;
    const inv = await dipay.create(n, ref, `Deposit ${S.botName}`);
    if (inv.status === 'paid') throw new Error('Tagihan sudah dibayar');
    D.deposits[inv.id] = { id: String(inv.id), user: String(uid), amount: Number(inv.amount), total: Number(inv.total), status: 'pending', created: now(), expires: Date.parse(inv.expires_at) || now() + 1800000 };
    db.save();
    return depScreen(D.deposits[inv.id], inv);
  });

  const depScreen = (d, inv) => ({
    photo: inv?.qris_image,
    text: `💳 *Tagihan Deposit*\nID: \`${d.id}\`\nSaldo masuk: *${rp(d.amount)}*\nTotal bayar: *${rp(d.total)}*\n_Bayar tepat ${rp(d.total)} (termasuk kode unik)._\nBerlaku sampai: ${new Date(d.expires).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })} WIB${inv?.pay_url ? `\n\n🔗 Halaman bayar: ${inv.pay_url}` : ''}\n\nScan QRIS dengan e-wallet / m-banking. Saldo masuk otomatis setelah bayar.`,
    buttons: [[B('🔄 Cek Pembayaran', 'dc:' + d.id)], home],
  });

  const depApply = (d, inv) => {
    if (d.status !== 'pending') return false;
    if (inv.status === 'paid') {
      d.status = 'paid';
      d.paidAt = now();
      addBal(d.user, d.amount);
      db.save();
      return true;
    }
    if (inv.status === 'expired') {
      d.status = 'expired';
      db.save();
      return true;
    }
    return false;
  };
  const depDone = (d) => d.status === 'paid'
    ? { text: `✅ *Deposit Berhasil*\n${rp(d.amount)} sudah masuk.\nSaldo sekarang: *${rp(D.users[d.user].balance)}*`, buttons: [[B('🛒 Beli Nomor', 'buy'), ...home]] }
    : { text: `⌛ Tagihan deposit ${rp(d.amount)} (\`${d.id}\`) kadaluarsa. Buat deposit baru bila ingin mengisi saldo.`, buttons: [[B('💳 Deposit Lagi', 'dep'), ...home]] };

  const depCheck = (uid, id) => lock('dep:' + id, async () => {
    const d = D.deposits[id];
    if (!d || d.user !== String(uid)) throw new Error('Deposit tidak ditemukan');
    if (d.status === 'pending' && depApply(d, await dipay.status(id))) return { screen: depDone(d) };
    if (d.status !== 'pending') return { screen: depDone(d) };
    return { alert: 'Belum dibayar. Scan QRIS lalu tunggu sebentar.' };
  });

  // ---------- Pemilik ----------
  const alertOwners = (text) => {
    for (const o of S.owners || []) notify(String(o), { text }).catch(() => {});
  };
  const ownPanel = async (uid) => {
    if (!isOwner(uid)) throw new Error('Menu khusus pemilik');
    let web = '-';
    try { web = rp((await otp('profile')).balance); } catch (e) { web = 'gagal cek (' + clean(e.message) + ')'; }
    const us = Object.values(D.users);
    const day = now() - 86400000;
    const od = Object.values(D.orders).filter((o) => o.created > day && o.status === 'success');
    const dp = Object.values(D.deposits).filter((d) => d.status === 'paid' && d.paidAt > day);
    const pf = platform === 'wa' ? '' : '/';
    return {
      text: `👑 *Panel Pemilik*\n\nSaldo web OTP: *${web}*\nPengguna: ${us.length}\nTotal saldo pengguna: ${rp(us.reduce((a, u) => a + u.balance, 0))}\nOrder: ${D.meta.maint ? '🛠️ MAINTENANCE' : '✅ Buka'}\nBackup terakhir: ${D.meta.lastBackup || '-'}\n\n*24 jam terakhir:*\nOrder sukses: ${od.length}\nOmzet: ${rp(od.reduce((a, o) => a + o.price, 0))}\nUntung: ${rp(od.reduce((a, o) => a + o.price - o.cost, 0))}\nDeposit masuk: ${rp(dp.reduce((a, d) => a + d.amount, 0))}\n\n*Perintah:*\n${pf}addsaldo ID NOMINAL\n${pf}kurangsaldo ID NOMINAL\n${pf}cekuser ID\n${pf}bc PESAN (kirim ke semua pengguna)\n${pf}maintenance on PESAN / ${pf}maintenance off\n${pf}backup (kirim file data sekarang)`,
      buttons: [[B(D.meta.maint ? '✅ Buka Order' : '🛠️ Maintenance', D.meta.maint ? 'mt:off' : 'mt:on')], [B('💾 Backup Sekarang', 'bk'), B('🔄 Muat Ulang', 'own')], home],
    };
  };

  const setMaint = (uid, on, msg = '') => {
    if (!isOwner(uid)) throw new Error('Menu khusus pemilik');
    D.meta.maint = on;
    D.meta.maintMsg = on ? clean(msg).slice(0, 300) : '';
    db.save();
    return on ? '🛠️ Maintenance AKTIF. Pembelian nomor ditutup, deposit & cek OTP tetap jalan.' : '✅ Maintenance dimatikan, order dibuka kembali.';
  };

  const wibNow = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
  };
  const backup = async (to) => {
    if (!sendFile) throw new Error('Backup tidak didukung');
    db.flush();
    const { day } = wibNow();
    const cap = `💾 Backup data ${S.botName} ${day}\nPengguna: ${Object.keys(D.users).length} · Order: ${Object.keys(D.orders).length}\nSimpan file ini. Untuk memulihkan: matikan bot, ganti data/database.json dengan file ini, jalankan lagi.`;
    let ok = 0;
    for (const o of to) {
      try { await sendFile(String(o), dataFile, `backup-${platform}-${day}.json`, cap); ok++; } catch (e) { console.error('[backup]', e.message); }
    }
    return ok;
  };
  const autoBackup = async () => {
    if (S.backup?.aktif === false || !(S.owners || []).length) return;
    const { day, hour } = wibNow();
    if (hour !== Math.max(0, Math.min(23, Number(S.backup?.jam ?? 0))) || D.meta.lastBackup === day) return;
    D.meta.lastBackup = day;
    db.save();
    await backup(S.owners);
  };
  const checkWeb = async () => {
    const min = Number(S.peringatanSaldoWeb) || 0;
    if (min <= 0) return;
    const bal = Number((await otp('profile')).balance);
    if (bal < min && !D.meta.lowAlert) {
      D.meta.lowAlert = true;
      db.save();
      alertOwners(`⚠️ *Saldo web OTP menipis*\nSisa: *${rp(bal)}* (batas peringatan ${rp(min)}).\nSegera isi saldo web OTP agar order pembeli tidak gagal.`);
    } else if (bal >= min && D.meta.lowAlert) {
      D.meta.lowAlert = false;
      db.save();
    }
  };

  const ownerCmd = async (uid, cmd, args) => {
    if (!isOwner(uid)) return null;
    if (cmd === 'addsaldo' || cmd === 'kurangsaldo') {
      const [id, nom] = args;
      const n = Math.round(Number(String(nom || '').replace(/\D/g, '')));
      if (!D.users[id] || !(n > 0)) return { text: `Format: ${cmd} ID NOMINAL\nID pengguna terlihat di menu Saldo pengguna.` };
      const bal = addBal(id, cmd === 'addsaldo' ? n : -n);
      notify(id, { text: `${cmd === 'addsaldo' ? '✅ Saldo ditambah' : '➖ Saldo dikurangi'} ${rp(n)} oleh admin.\nSaldo sekarang: *${rp(bal)}*`, buttons: [home] }).catch(() => {});
      return { text: `✅ Saldo ${D.users[id].name || id} sekarang ${rp(bal)}` };
    }
    if (cmd === 'cekuser') {
      const u = D.users[args[0]];
      return { text: u ? `👤 ${u.name || '-'}\nID: \`${u.id}\`\nSaldo: ${rp(u.balance)}\nBelanja: ${rp(u.spent || 0)}\nGabung: ${new Date(u.joined).toLocaleDateString('id-ID')}` : 'Pengguna tidak ditemukan' };
    }
    if (cmd === 'maintenance') {
      const on = (args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(on)) return { text: 'Format: maintenance on PESAN  /  maintenance off' };
      return { text: setMaint(uid, on === 'on', args.slice(1).join(' ')) };
    }
    if (cmd === 'backup') {
      const n = await backup([uid]);
      return { text: n ? '💾 File backup dikirim.' : '⚠️ Backup gagal dikirim, cek log.' };
    }
    if (cmd === 'bc') {
      const msg = args.join(' ').trim();
      if (!msg) return { text: 'Format: bc PESAN' };
      const ids = Object.keys(D.users);
      (async () => {
        let ok = 0;
        for (const id of ids) {
          try { await notify(id, { text: '📢 ' + msg, buttons: [home] }); ok++; } catch {}
          await sleep(platform === 'wa' ? 3000 : 60);
        }
        notify(String(uid), { text: `📢 Broadcast selesai: ${ok}/${ids.length} terkirim.` }).catch(() => {});
      })();
      return { text: `📢 Broadcast dikirim ke ${ids.length} pengguna di latar belakang...` };
    }
    return null;
  };

  // ---------- Router ----------
  const onButton = async (uid, name, id) => {
    user(uid, name);
    const [k, a, b] = id.split(':');
    const wrap = (screen, alert) => ({ screen, alert });
    switch (k) {
      case 'm': sess(uid, {}); return wrap(menu(uid, false));
      case 'help': return wrap(help());
      case 'buy': sess(uid, {}); return wrap(serverList());
      case 's': return wrap(await countries(uid, a, Number(b) || 0));
      case 'cq': return wrap(await countries(uid, a, Number(b) || 0, sess(uid).q || ''));
      case 'c': return wrap(await loadServices(uid, a, id.split(':').slice(2).join(':')));
      case 'vp': return wrap(services(uid, Number(a) || 0, sess(uid).q || ''));
      case 'va': return wrap(services(uid, 0, ''));
      case 'q': { const st = sess(uid); if (st.mode !== 'svc') throw new Error('Sesi habis, pilih ulang server'); return wrap(null, 'Ketik nama layanan yang dicari, contoh: whatsapp'); }
      case 'v': return wrap(detail(uid, Number(a)));
      case 'b': return wrap(await buy(uid, Number(a)));
      case 'o': return wrap(orderScreen(myOrder(uid, id.slice(2))));
      case 'k': return check(uid, id.slice(2));
      case 'x': return cancel(uid, id.slice(2));
      case 'r': return resend(uid, id.slice(2));
      case 'w': return reqCode(uid, id.slice(2));
      case 'act': return wrap(active(uid));
      case 'bal': return wrap(balance(uid));
      case 'dep': return wrap(depMenu(uid));
      case 'd': return wrap(await deposit(uid, Number(a)));
      case 'dc': return depCheck(uid, id.slice(3));
      case 'own': return wrap(await ownPanel(uid));
      case 'mt': setMaint(uid, a === 'on', ''); return wrap(await ownPanel(uid), a === 'on' ? 'Maintenance aktif' : 'Order dibuka');
      case 'bk': if (!isOwner(uid)) throw new Error('Menu khusus pemilik'); return wrap(null, (await backup([uid])) ? 'File backup dikirim' : 'Backup gagal');
      case 'fav': return wrap(favList(uid));
      case 'fv': return favAdd(uid, Number(a));
      case 'fb': return wrap(await favOpen(uid, Number(a)));
      case 'fd': return favDel(uid, Number(a));
      case 'ba': return wrap(await buyAgain(uid, id.slice(3)));
      default: return wrap(menu(uid, false));
    }
  };

  const onText = async (uid, name, text) => {
    const isNew = !D.users[uid];
    user(uid, name);
    const t = String(text || '').trim().replace(/^[/.!]/, '');
    const [cmd0, ...args] = t.split(/\s+/);
    const cmd = (cmd0 || '').toLowerCase();
    if (['start', 'menu'].includes(cmd)) { sess(uid, {}); return menu(uid, cmd === 'start' || isNew); }
    if (['help', 'bantuan'].includes(cmd)) return help();
    if (['saldo', 'riwayat'].includes(cmd)) return balance(uid);
    if (['order', 'aktif'].includes(cmd)) return active(uid);
    if (cmd === 'beli') { sess(uid, {}); return serverList(); }
    if (cmd === 'favorit') return favList(uid);
    if (cmd === 'deposit') return args[0] ? deposit(uid, Number(args[0].replace(/\D/g, ''))) : depMenu(uid);
    if (cmd === 'cari' && args.length) {
      const st = sess(uid);
      if (st.mode === 'svc') return services(uid, 0, args.join(' '));
      if (st.mode === 'country') return countries(uid, st.sv, 0, args.join(' '));
      return { text: 'Pilih server & negara dulu, lalu ketik nama layanan.', buttons: [[B('🛒 Beli Nomor', 'buy'), ...home]] };
    }
    const own = await ownerCmd(uid, cmd, args);
    if (own) return own;
    const st = sess(uid);
    if (st.mode === 'dep' && /^[\d.,]+$/.test(t)) return deposit(uid, Number(t.replace(/\D/g, '')));
    if (st.mode === 'svc' && t.length >= 2) return services(uid, 0, t.slice(0, 40));
    if (st.mode === 'country' && t.length >= 2) return countries(uid, st.sv, 0, t.slice(0, 40));
    return isNew ? menu(uid, true) : null;
  };

  // ---------- Pemantau latar belakang ----------
  let busy = false;
  const watch = async () => {
    if (busy) return;
    busy = true;
    try {
      const act = Object.values(D.orders).filter((o) => (o.status === 'pending' || o.resendWaiting) && now() - o.created < 3 * 3600000);
      for (const o of act) {
        try {
          const r = await otp('status', { id: o.id });
          await lock('o:' + o.id, async () => {
            const hadOtp = o.otp;
            const was = o.status;
            if (apply(o, r) && (o.otp !== hadOtp || was !== o.status)) {
              await notify(o.user, o.otp && o.otp !== hadOtp
                ? { text: `🔔 *OTP Masuk!*\n\n${orderText(o)}`, buttons: orderKb(o) }
                : { text: orderText(o), buttons: orderKb(o) });
            }
          });
        } catch (e) {
          if (e.status === 404) { o.status = 'expired'; db.save(); }
        }
        await sleep(300);
      }
      for (const d of Object.values(D.deposits).filter((x) => x.status === 'pending')) {
        try {
          await lock('dep:' + d.id, async () => {
            if (depApply(d, await dipay.status(d.id))) {
              await notify(d.user, depDone(d));
              if (d.status === 'paid') alertOwners(`💰 Deposit masuk ${rp(d.amount)} dari ${D.users[d.user]?.name || d.user} (${d.user})`);
            }
          });
        } catch (e) {
          if (e.status === 404 || now() > d.expires + 3600000) { d.status = 'expired'; db.save(); }
        }
        await sleep(300);
      }
    } finally {
      busy = false;
    }
  };

  const start = () => {
    for (const [k, v] of [['otp.apikey', S.otp.apikey], ['dipay.apikey', S.dipay.apikey]]) if (!v || /^ISI_/.test(v)) console.warn(`[!] ${k} belum diisi di setting.js`);
    setInterval(() => watch().catch((e) => console.error('[pemantau]', e.message)), Math.max(3, Number(S.cekSetiapDetik) || 5) * 1000);
    setInterval(() => autoBackup().catch((e) => console.error('[backup]', e.message)), 60000);
    const web = () => checkWeb().catch((e) => console.error('[cek saldo web]', e.message));
    setTimeout(web, 15000);
    setInterval(web, 600000);
    otp('profile').then((p) => console.log(`[web OTP] terhubung sebagai ${p.email}, saldo ${rp(p.balance)}`)).catch((e) => console.error('[web OTP] gagal terhubung:', e.message));
    http(dpBase + '/api/profile?' + new URLSearchParams({ apikey: S.dipay.apikey })).then((p) => console.log(`[Dipay] terhubung sebagai ${p.email}${p.sandbox ? ' (MODE UJI COBA)' : ''}`)).catch((e) => console.error('[Dipay] gagal terhubung:', e.message));
  };

  const safe = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      console.error('[error]', e.message);
      return { error: clean(e.message) || 'Terjadi gangguan, coba lagi' };
    }
  };

  return {
    start,
    button: (uid, name, id) => safe(() => onButton(String(uid), name, id)),
    text: (uid, name, text) => safe(() => onText(String(uid), name, text)),
    home,
  };
}
