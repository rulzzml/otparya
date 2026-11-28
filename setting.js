// ===============================================
//  PENGATURAN BOT TELEGRAM ORDER NOMOR OTP
//  Isi semua bagian bertanda ISI_ lalu simpan.
// ===============================================
export default {
  botName: 'Toko OTP',
  welcome: 'Beli nomor OTP murah, otomatis 24 jam.',
  helpText: 'Ada kendala order, deposit, atau OTP tidak masuk? Hubungi admin.',
  adminWa: '', // contoh: '6281234567890' (tampil di menu Bantuan)

  telegram: {
    token: '9241019535:AAE7p7KWuDMYMxWLxHovS7JGkrb4LuYt8x4',
  },

  // ID Telegram pemilik (bisa lebih dari satu). Lihat ID Anda lewat @userinfobot
  owners: ['7161146780','8643124170'],

  // Web OTP: API key dari menu Profil / Dokumentasi API di web OTP
  otp: {
    baseUrl: 'https://www.ditznesia.com',
    apikey: 'otp_81b58bbccdd70468d0c740cf1e6cec9a61465fee',
  },

  // Dipay: API key dari menu Integrasi & Akun di Dipay
  dipay: {
    baseUrl: 'https://www.dipayuk.com',
    apikey: 'dp_7ea44cd18680b63bbe8b82768f129ce9079187d55d6e727f',
  },

  // Untung tetap per nomor (Rp). Harga jual = harga web OTP + markup
  markup: 500,

  deposit: {
    min: 1000,
    max: 5000000,
    pilihan: [2000, 5000, 10000, 20000],
  },

  // Kirim peringatan ke pemilik bila saldo web OTP di bawah nominal ini (0 = mati). Dicek tiap 10 menit.
  peringatanSaldoWeb: 30000,

  // Backup otomatis file data ke chat pemilik setiap hari pada jam ini (WIB, 0-23)
  backup: {
    aktif: true,
    jam: 0,
  },

  // Server yang dijual. aktif:false untuk menyembunyikan.
  // tanpaNegara:true = langsung ke daftar layanan (server 8)
  servers: [
    { id: '1', nama: 'Server 1', aktif: true },
    { id: '2', nama: 'Server 2', aktif: true },
    { id: '3', nama: 'Server 3', aktif: true },
    { id: '4', nama: 'Server 4', aktif: true, negaraDefault: 'id' },
    { id: '5', nama: 'Server 5', aktif: true },
    { id: '6', nama: 'Server 6', aktif: true },
    { id: '7', nama: 'Server 7', aktif: true },
    { id: '8', nama: 'Server 8 · WA Siap Pakai', aktif: false, tanpaNegara: true, negaraDefault: 'ID' },
  ],

  // Layanan yang ditampilkan paling atas
  layananPopuler: ['whatsapp', 'telegram', 'shopee', 'gojek', 'tiktok'],

  // Jeda cek OTP & pembayaran (detik)
  cekSetiapDetik: 5,
};
