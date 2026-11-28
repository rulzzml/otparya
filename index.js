// Bot Telegram order nomor OTP + deposit QRIS Dipay. Jalankan: npm start
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import setting from './setting.js';
import { createCore } from './lib/core.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = String(setting.telegram?.token || '');
if (!/^\d+:[\w-]{30,}$/.test(TOKEN)) {
  console.error('[!] Token bot Telegram belum benar di setting.js (telegram.token). Buat bot lewat @BotFather.');
  process.exit(1);
}
const API = 'https://api.telegram.org/bot' + TOKEN + '/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tg(method, body, timeout = 30000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(API + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
    const j = await r.json();
    if (!j.ok) {
      if (j.error_code === 429) await sleep(((j.parameters?.retry_after) || 3) * 1000);
      const e = new Error(j.description || 'Telegram error');
      e.code = j.error_code;
      throw e;
    }
    return j.result;
  } finally {
    clearTimeout(t);
  }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (s) => esc(s)
  .replace(/`([^`\n]+)`/g, '<code>$1</code>')
  .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
  .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,)!?]|$)/gm, '$1<i>$2</i>');
const kb = (rows) => (rows?.length ? { inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.label.slice(0, 60), callback_data: b.id.slice(0, 64) }))) } : undefined);

async function send(chat, s) {
  const markup = kb(s.buttons);
  if (s.photo) {
    try {
      return await tg('sendPhoto', { chat_id: chat, photo: s.photo, caption: html(s.text).slice(0, 1024), parse_mode: 'HTML', reply_markup: markup });
    } catch (e) {
      console.error('[tg] kirim QR gagal, kirim teks saja:', e.message);
    }
  }
  return tg('sendMessage', { chat_id: chat, text: html(s.text).slice(0, 4096), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: markup });
}

async function edit(chat, msg, s) {
  if (s.photo || msg.photo) {
    await send(chat, s);
    return;
  }
  try {
    await tg('editMessageText', { chat_id: chat, message_id: msg.message_id, text: html(s.text).slice(0, 4096), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: kb(s.buttons) });
  } catch (e) {
    if (!/not modified/i.test(e.message)) await send(chat, s);
  }
}

const core = createCore({
  setting,
  platform: 'tg',
  dataFile: path.join(DIR, 'data', 'database.json'),
  notify: (uid, s) => send(uid, s),
  sendFile: async (uid, file, name, caption) => {
    const fd = new FormData();
    fd.append('chat_id', String(uid));
    fd.append('caption', caption.slice(0, 1024));
    fd.append('document', new Blob([fs.readFileSync(file)], { type: 'application/json' }), name);
    const j = await (await fetch(API + 'sendDocument', { method: 'POST', body: fd })).json();
    if (!j.ok) throw new Error(j.description || 'Telegram error');
  },
});

const nameOf = (f) => [f?.first_name, f?.last_name].filter(Boolean).join(' ') || f?.username || '';

async function onUpdate(u) {
  if (u.message) {
    const m = u.message;
    if (m.chat.type !== 'private' || !m.text) return;
    const r = await core.text(m.chat.id, nameOf(m.from), m.text);
    if (r?.error) await send(m.chat.id, { text: '⚠️ ' + r.error, buttons: [core.home] });
    else if (r?.text) await send(m.chat.id, r);
    return;
  }
  if (u.callback_query) {
    const q = u.callback_query;
    const msg = q.message;
    if (!msg || msg.chat.type !== 'private') return tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    const r = await core.button(msg.chat.id, nameOf(q.from), String(q.data || 'm'));
    const alert = r?.error || r?.alert;
    await tg('answerCallbackQuery', { callback_query_id: q.id, ...(alert ? { text: String(alert).slice(0, 190), show_alert: !!r?.error } : {}) }).catch(() => {});
    if (r?.screen) await edit(msg.chat.id, msg, r.screen);
  }
}

async function poll() {
  let offset = 0;
  const me = await tg('getMe', {});
  await tg('deleteWebhook', {}).catch(() => {});
  await tg('setMyCommands', { commands: [
    { command: 'start', description: 'Menu utama' }, { command: 'cari', description: 'Cari layanan, contoh: /cari whatsapp' }, { command: 'favorit', description: 'Layanan favorit' },
    { command: 'saldo', description: 'Saldo & riwayat' }, { command: 'deposit', description: 'Deposit saldo QRIS' }, { command: 'help', description: 'Bantuan' },
  ] }).catch(() => {});
  console.log(`[Telegram] bot @${me.username} berjalan`);
  core.start();
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 40000);
      for (const u of ups) {
        offset = u.update_id + 1;
        onUpdate(u).catch((e) => console.error('[update]', e.message));
      }
    } catch (e) {
      if (e.code === 409) console.error('[Telegram] bot ini sedang dijalankan di tempat lain, matikan salah satunya.');
      else if (e.code === 401) {
        console.error('[Telegram] token salah. Periksa telegram.token di setting.js');
        process.exit(1);
      } else console.error('[Telegram] koneksi:', e.message);
      await sleep(3000);
    }
  }
}

process.on('unhandledRejection', (e) => console.error('[unhandled]', e?.message || e));
poll().catch((e) => {
  console.error('[Telegram] gagal start:', e.message);
  process.exit(1);
});
