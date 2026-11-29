import fsPromises from 'fs/promises';
import { existsSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { downloadContentFromMessage, generateWAMessageFromContent, proto } from '@whiskeysockets/baileys';
import { nazeTikTok, nazeYouTube, nazeSocial, askNaze, cleanAI } from './naze_api.js';
export { cleanAI };

const execFileAsync = promisify(execFile);

/* .env: YTDLP_PROXY=http://user:pass@ip:port | YTDLP_COOKIES=./cookies.txt | YTDLP_BIN | COBALT_API | COBALT_KEY */
const MB = 1024 * 1024;
const LOCAL_BIN = path.join(process.cwd(), 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
let YTDLP = process.env.YTDLP_BIN || (existsSync(LOCAL_BIN) ? LOCAL_BIN : 'yt-dlp');

const PROXY = (process.env.YTDLP_PROXY || '').trim();
// Alternatif tanpa file di repo: isi cookies.txt (base64) disimpan di variabel Railway YTDLP_COOKIES_B64
let cookiesFromB64 = '';
if (!process.env.YTDLP_COOKIES && process.env.YTDLP_COOKIES_B64) {
  try {
    cookiesFromB64 = path.join(os.tmpdir(), 'yt_cookies_src.txt');
    writeFileSync(cookiesFromB64, Buffer.from(process.env.YTDLP_COOKIES_B64.trim(), 'base64'), { mode: 0o600 });
  } catch (e) { cookiesFromB64 = ''; console.warn('[yt-dlp] YTDLP_COOKIES_B64 gagal ditulis:', e?.message); }
}
const COOKIES_SRC = process.env.YTDLP_COOKIES ? path.resolve(process.env.YTDLP_COOKIES) : cookiesFromB64;
if (COOKIES_SRC && !existsSync(COOKIES_SRC)) console.warn('[yt-dlp] YTDLP_COOKIES tidak ditemukan:', COOKIES_SRC);
if (PROXY && !/^(https?|socks5h?|socks4a?):\/\//i.test(PROXY)) console.warn('[yt-dlp] YTDLP_PROXY harus diawali http:// atau socks5://');
const ytNet = (cookieFile = '') => [...(PROXY ? ['--proxy', PROXY] : []), ...(cookieFile ? ['--cookies', cookieFile] : [])];
// yt-dlp menulis ulang file cookies → selalu pakai salinan sementara
async function cookieCopy() {
  if (!COOKIES_SRC || !existsSync(COOKIES_SRC)) return '';
  const p = path.join(os.tmpdir(), `ck_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.txt`);
  await fsPromises.copyFile(COOKIES_SRC, p).catch(() => {});
  return existsSync(p) ? p : '';
}
const ytClients = () => (COOKIES_SRC ? [null, 'web_safari', 'mweb', 'tv'] : [null, 'tv,web_safari', 'android_vr', 'mweb']);

const MAX_BYTES = 1900 * MB;
const VIDEO_INLINE_MAX = 60 * MB;
const MAX_PARALLEL = 3;
const YT_TIMEOUT = 3 * 3600 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const lastPlaySession = new Map();
const lastSearch = new Map();

export const DOWNLOAD_COMMANDS = [
  'tiktok', 'tt', 'ttmp3', 'ttslide', 'capcut',
  'ytmp4', 'ytmp3', 'ytdl', 'video', 'play', 'play2', 'song', 'spotify', 'yts',
  'igdl', 'fb', 'twitter', 'mediafire', 'gdrive', 'gitclone', 'tts',
  'downloadmenu', 'dlmenu',
];

/* ───────────────────────── Menu ───────────────────────── */

const MENU_SECTIONS = [
  ['🎵 MUSIK & YOUTUBE', [
    ['play <judul>', 'audio + kartu info'],
    ['play2 <judul>', 'versi video'],
    ['spotify <judul/link>'],
    ['ytmp3 <link/judul/angka>'],
    ['ytmp4 <link/judul> [360|480|720|1080]'],
    ['yts <judul>', 'lalu `.ytmp3 2` untuk pilih hasil ke-2'],
  ]],
  ['📱 SOSIAL MEDIA', [
    ['tiktok <link>', 'video & slide'],
    ['ttmp3 <link>'],
    ['ttslide <link>'],
    ['capcut <link>'],
    ['igdl <link>'],
    ['fb <link>'],
    ['twitter <link>'],
  ]],
  ['📁 FILE & SUARA', [
    ['mediafire <link>'],
    ['gdrive <link>'],
    ['gitclone <link repo>'],
    ['tts [en|id|ja...] <teks>'],
  ]],
];

{
  const bad = MENU_SECTIONS.flatMap(([, rows]) => rows.map(([u]) => u.split(' ')[0])).filter((c) => !DOWNLOAD_COMMANDS.includes(c));
  if (bad.length) console.warn('[download] Menu memuat perintah yang tidak terdaftar:', bad.join(', '));
}

const sec = (title, rows) => `*${title}*\n${rows.map(([u, d]) => `• \`.${u}\`${d ? ` — ${d}` : ''}`).join('\n')}`;
export const DOWNLOAD_MENU = [
  '*╭┈───〔 📥 MENU DOWNLOAD 〕┈───⊷*\n' +
  '*│* _Chat pribadi: tempel link langsung otomatis terunduh_\n' +
  '*│* _Grup: link WAJIB diawali perintah (mis. `.tiktok <link>`), link polos dihapus_\n' +
  '*│* _Reaksi ⏳ → ✅ menandakan proses selesai_\n' +
  '*╰───────────────────────⊷*',
  ...MENU_SECTIONS.map(([title, rows]) => sec(title, rows)),
].join('\n\n');

/* ───────────────────────── Helper jaringan ───────────────────────── */

export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}, timeoutMs = 15000) {
  const res = await fetchWithTimeout(url, options, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchFile(url, referer = '', { maxBytes = MAX_BYTES, rejectHtml = false } = {}) {
  const headers = { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) };
  const res = await fetchWithTimeout(url, { headers, redirect: 'follow' }, 30000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (rejectHtml && contentType.includes('text/html')) throw new Error('NOT_A_FILE');
  if (Number(res.headers.get('content-length') || 0) > maxBytes) throw new Error('FILE_TOO_BIG');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > maxBytes) throw new Error('FILE_TOO_BIG');
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
  let fileName = '';
  if (m) { try { fileName = decodeURIComponent(m[1]); } catch { fileName = m[1]; } }
  return { buffer, contentType, fileName };
}

export const fetchBuffer = async (url, referer = '') => (await fetchFile(url, referer)).buffer;

export function extractUrl(text = '') {
  const m = String(text).match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
  return m ? m[0].replace(/[.,!?)]+$/, '') : '';
}

const safeName = (s = 'file', max = 80) => String(s).replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || 'file';

const EXT_MIME = {
  mp4: 'video/mp4', mp3: 'audio/mpeg', m4a: 'audio/mp4', zip: 'application/zip', rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed', pdf: 'application/pdf', apk: 'application/vnd.android.package-archive',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', txt: 'text/plain',
};
const mimeFor = (name = '', fallback = '') => EXT_MIME[path.extname(name).slice(1).toLowerCase()] || fallback || 'application/octet-stream';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const absTikwm = (u = '') => (u.startsWith('/') ? `https://www.tikwm.com${u}` : u);
const say = (sock, jid, msg, text) => sock.sendMessage(jid, { text }, { quoted: msg });
const fail = async (sock, jid, msg, text) => { await say(sock, jid, msg, text); return false; };

async function raceFirst(tasks) {
  const ac = new AbortController();
  try {
    return await Promise.any(tasks.map(async (t) => {
      const r = await t(ac.signal);
      if (!r) throw new Error('empty');
      return r;
    }));
  } catch (e) {
    // Catat alasan tiap penyedia gagal ('empty' = tak ada tautan unduhan) agar mudah didiagnosis di Logs
    console.error('[unduh] semua penyedia gagal:', (e?.errors || [e]).map((x) => String(x?.message || x).slice(0, 90)).join(' | '));
    return null;
  } finally {
    ac.abort();
  }
}

/* ───────────────────────── Antrian & cache ───────────────────────── */

let active = 0;
const waiting = [];
async function withSlot(fn) {
  if (active >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

const mediaCache = new Map();
function cacheGet(key) {
  const v = mediaCache.get(key);
  if (v) { mediaCache.delete(key); mediaCache.set(key, v); }
  return v;
}
function cacheSet(key, val) {
  if (!val?.buffer || val.buffer.length > 20 * MB) return;
  mediaCache.set(key, val);
  while (mediaCache.size > 15) mediaCache.delete(mediaCache.keys().next().value);
}

/* ───────────────────────── Engine: yt-dlp (auto-update, proxy, cookies) ───────────────────────── */

const YT_ASSET = { win32: 'yt-dlp.exe', darwin: 'yt-dlp_macos', linux: process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux' }[process.platform] || 'yt-dlp';
const OUTDATED = /requested format|n challenge|nsig|js runtime|deno|signature|player response|HTTP Error 403|unable to extract|Unsupported URL/i;

let ytdlpOk;
let ytdlpCheckedAt = 0;
let lastYtError = '';
let ytJs = false;
let updating = null;
let lastUpdate = 0;
let ffOk = false;

async function hasFfmpeg() {
  if (ffOk) return true;
  ffOk = await execFileAsync('ffmpeg', ['-version'], { timeout: 8000 }).then(() => true, () => false);
  return ffOk;
}

async function probe() {
  try {
    await execFileAsync(YTDLP, ['--version'], { timeout: 8000 });
    const { stdout } = await execFileAsync(YTDLP, ['--help'], { timeout: 10000, maxBuffer: 5 * MB });
    ytJs = /--remote-components/.test(stdout) && /--js-runtimes/.test(stdout);
    return true;
  } catch {
    return false;
  }
}

/** yt-dlp -U → pip install -U yt-dlp → binary standalone terbaru (fetch / curl, lewat proxy bila ada). */
export function updateYtdlp(force = false, minGap = 3600000) {
  if (updating) return updating;
  if (!force && Date.now() - lastUpdate < minGap) return Promise.resolve(false);
  lastUpdate = Date.now();
  updating = (async () => {
    try {
      let how = '';
      try {
        const { stdout, stderr } = await execFileAsync(YTDLP, ['-U', ...ytNet()], { timeout: 180000 });
        if (!/pip|pypi|package manager|wheel|ERROR/i.test(`${stdout}${stderr}`)) how = '-U';
      } catch {}

      if (!how) {
        const prev = YTDLP;
        outer: for (const py of ['python3', 'python', 'py']) {
          for (const extra of [['--break-system-packages'], []]) {
            const ok = await execFileAsync(py, ['-m', 'pip', 'install', '-U', ...extra, ...(PROXY ? ['--proxy', PROXY] : []), 'yt-dlp'], { timeout: 240000 }).then(() => true, () => false);
            if (!ok) continue;
            YTDLP = process.env.YTDLP_BIN || 'yt-dlp';
            if (await probe()) { how = 'pip'; break outer; }
            YTDLP = prev;
          }
        }
      }

      if (!how) {
        const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YT_ASSET}`;
        await fsPromises.mkdir(path.dirname(LOCAL_BIN), { recursive: true });
        const tmpBin = `${LOCAL_BIN}.new`;
        let buf = null;
        try { buf = (await fetchFile(url, '', { maxBytes: 300 * MB })).buffer; } catch {}
        if (buf && buf.length > MB) await fsPromises.writeFile(tmpBin, buf, { mode: 0o755 });
        else await execFileAsync('curl', ['-fsSL', ...(PROXY ? ['--proxy', PROXY] : []), '-o', tmpBin, url], { timeout: 240000 });
        if ((await fsPromises.stat(tmpBin)).size < MB) throw new Error('bad binary');
        await fsPromises.chmod(tmpBin, 0o755);
        await fsPromises.rename(tmpBin, LOCAL_BIN);
        YTDLP = LOCAL_BIN;
        how = 'binary lokal';
      }

      ytdlpOk = await probe();
      ytdlpCheckedAt = Date.now();
      console.log('[yt-dlp] update selesai, via', how);
      return ytdlpOk;
    } catch (e) {
      console.error('[yt-dlp] update gagal:', e?.message);
      return false;
    } finally {
      updating = null;
    }
  })();
  return updating;
}

async function hasYtdlp() {
  if (ytdlpOk === true) return true;
  if (ytdlpOk === false && Date.now() - ytdlpCheckedAt < 60000) return false;
  ytdlpOk = (await probe()) || ((await updateYtdlp(true)) && (await probe()));
  if (!ytdlpOk) {
    lastYtError = 'yt-dlp tidak terpasang / tidak ada di PATH';
    console.error('[yt-dlp]', lastYtError);
  }
  ytdlpCheckedAt = Date.now();
  return ytdlpOk;
}

setTimeout(() => updateYtdlp(true).catch(() => {}), 5000).unref?.();
setInterval(() => updateYtdlp(true).catch(() => {}), 12 * 3600 * 1000).unref?.();

function ytErrorHint(raw = lastYtError) {
  const e = String(raw || '');
  if (!e) return '';
  if (/tidak terpasang/i.test(e)) return 'yt-dlp belum terpasang di server.';
  if (/sign in to confirm|not a bot|login required|cookies/i.test(e)) return COOKIES_SRC
    ? 'Cookies YouTube kedaluwarsa. Owner: export ulang cookies.txt dari browser yang login (akun cadangan) lalu perbarui `YTDLP_COOKIES_B64` di Railway.'
    : 'YouTube sedang memblokir server bot (bot check). Coba lagi nanti. Owner: isi variabel Railway `YTDLP_COOKIES_B64` (cookies.txt akun cadangan, base64) dan/atau `YTDLP_PROXY` (IP residensial). Jangan taruh cookies.txt di repo GitHub.';
  if (/proxy|tunnel|407|connection refused|unable to connect|name resolution/i.test(e)) return 'Proxy gagal / salah format. Cek `YTDLP_PROXY=http://user:pass@ip:port`.';
  if (/confirm your age|age[- ]restricted|inappropriate/i.test(e)) return 'Video dibatasi usia (butuh cookies akun).';
  if (/private|members-only|membership/i.test(e)) return 'Video privat / khusus member.';
  if (OUTDATED.test(e)) return 'yt-dlp usang / butuh JS runtime. Bot sudah mencoba update otomatis, coba lagi sebentar.';
  if (/unavailable|removed|not available|blocked|copyright|country/i.test(e)) return 'Video tidak tersedia / diblokir di wilayah server.';
  if (/ffmpeg|ffprobe/i.test(e)) return 'ffmpeg belum terpasang di server.';
  if (/max-filesize|larger than/i.test(e)) return 'File melebihi batas ±1.9GB WhatsApp.';
  if (/timed out|timeout|connection|network/i.test(e)) return 'Koneksi ke YouTube timeout.';
  return '';
}
const ytFailText = (what = 'video YouTube') => {
  const hint = ytErrorHint();
  return `❌ Gagal mengunduh ${what}.${hint ? `\nℹ️ ${hint}` : '\nCoba lagi, atau pakai resolusi lebih rendah, mis. `.ytmp4 <link> 360`.'}`;
};

const isYouTubeUrl = (u = '') => /(^|\/\/|\.)(youtube\.com|youtu\.be)/i.test(u);

async function ytdlpOnce(url, { audio, height, signal }, client) {
  const base = `ytdlp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmp = (f = '') => path.join(os.tmpdir(), f);
  const mine = async () => (await fsPromises.readdir(os.tmpdir())).filter((f) => f.startsWith(`${base}.`));
  const h = `height<=${height}`;
  const ff = await hasFfmpeg();
  const ck = await cookieCopy();
  const fmt = audio
    ? (ff ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '128K'] : ['-f', 'bestaudio[ext=m4a]/bestaudio/best'])
    : (ff
      ? ['-f', `bv*[${h}][ext=mp4]+ba[ext=m4a]/b[${h}][ext=mp4]/bv*[${h}]+ba/b[${h}]/bv*+ba/b`, '--merge-output-format', 'mp4']
      : ['-f', `b[${h}][ext=mp4]/b[${h}]/b[ext=mp4]/b`]);
  const args = [
    '--no-playlist', '--no-warnings', '--no-simulate', '--no-part', '--no-mtime',
    '--print', 'after_move:%(title)s',
    '--max-filesize', `${Math.floor(MAX_BYTES / MB)}M`,
    '--socket-timeout', '15', '--retries', '3', '--concurrent-fragments', '4',
    '-o', tmp(`${base}.%(ext)s`),
    ...ytNet(ck),
    ...(client ? ['--extractor-args', `youtube:player_client=${client}`] : []),
    ...(ytJs && isYouTubeUrl(url) ? ['--remote-components', 'ejs:github', '--js-runtimes', `node:${process.execPath}`, '--js-runtimes', 'deno'] : []),
    ...fmt,
    url,
  ];
  try {
    const { stdout, stderr } = await execFileAsync(YTDLP, args, { timeout: YT_TIMEOUT, maxBuffer: 10 * MB, signal });
    let best = null;
    for (const f of await mine()) {
      const st = await fsPromises.stat(tmp(f)).catch(() => null);
      if (st && (!best || st.size > best.size)) best = { f, size: st.size };
    }
    if (!best || best.size < 1024) {
      lastYtError = String(stderr || '').trim().split('\n').pop() || 'Tidak ada file yang dihasilkan';
      return null;
    }
    return {
      buffer: await fsPromises.readFile(tmp(best.f)),
      title: stdout.trim().split('\n').filter(Boolean)[0] || 'Media',
      ext: path.extname(best.f).slice(1),
    };
  } catch (e) {
    const err = String(e?.stderr || e?.message || '').trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    lastYtError = err || 'yt-dlp gagal';
    console.error(`[yt-dlp${client ? `:${client}` : ''}]`, lastYtError.slice(0, 300));
    return null;
  } finally {
    if (ck) await fsPromises.unlink(ck).catch(() => {});
    for (const f of await mine().catch(() => [])) await fsPromises.unlink(tmp(f)).catch(() => {});
  }
}

async function ytdlp(url, { audio = false, height = 720, signal } = {}, retried = false) {
  if (!(await hasYtdlp())) return null;
  const clients = isYouTubeUrl(url) ? ytClients() : [null];
  for (const client of clients) {
    if (signal?.aborted) return null;
    const r = await ytdlpOnce(url, { audio, height, signal }, client);
    if (r) return r;
    if (/private|unavailable|removed|max-filesize|larger than|ffmpeg|tidak terpasang/i.test(lastYtError)) return null;
  }
  if (!retried && !signal?.aborted && OUTDATED.test(lastYtError) && (await updateYtdlp(false, 600000))) {
    return ytdlp(url, { audio, height, signal }, true);
  }
  return null;
}

async function searchViaYtdlp(query) {
  if (!(await hasYtdlp())) return [];
  const ck = await cookieCopy();
  try {
    const { stdout } = await execFileAsync(YTDLP, [
      '--no-warnings', '--flat-playlist', '-J',
      ...ytNet(ck),
      `ytsearch6:${query}`,
    ], { timeout: 30000, maxBuffer: 10 * MB });
    return (JSON.parse(stdout)?.entries || [])
      .filter((e) => e?.id)
      .slice(0, 6)
      .map((e) => ({
        id: e.id,
        title: e.title || 'YouTube Video',
        duration: fmtDuration(e.duration),
        channel: e.channel || e.uploader || '',
        views: e.view_count ? `${Number(e.view_count).toLocaleString('id-ID')} x ditonton` : '',
        thumb: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
        url: `https://youtu.be/${e.id}`,
      }));
  } catch {
    return [];
  } finally {
    if (ck) await fsPromises.unlink(ck).catch(() => {});
  }
}

function fmtDuration(sec) {
  if (!sec && sec !== 0) return 'LIVE';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/* ───────────────────────── Engine: API cadangan ───────────────────────── */

async function cobaltResolve(url, { audio = false, height = 720 } = {}) {
  const base = (process.env.COBALT_API || '').replace(/\/$/, '');
  if (!base) return null;
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json', ...(process.env.COBALT_KEY ? { Authorization: `Api-Key ${process.env.COBALT_KEY}` } : {}) };
  const r = await fetchJson(`${base}/`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url, downloadMode: audio ? 'audio' : 'auto', audioFormat: 'mp3', videoQuality: String(height) }),
  }, 20000);
  if (['tunnel', 'redirect'].includes(r?.status) && r.url) return { url: r.url, title: r.filename || '' };
  if (r?.status === 'picker' && Array.isArray(r.picker)) return { picker: r.picker };
  return null;
}

const siputzx = (name, url, timeout = 15000) => fetchJson(`https://api.siputzx.my.id/api/d/${name}?url=${encodeURIComponent(url)}`, {}, timeout);
const IMG_RX = /\.(jpg|jpeg|png|webp)(\?|$)/i;
const kindOf = (u) => (IMG_RX.test(u) ? 'image' : 'video');

/* ───────────────────────── Downloader ───────────────────────── */

export async function downloadTikTok(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const json = await fetchJson('https://www.tikwm.com/api/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': UA },
        body: new URLSearchParams({ url, hd: '1' }),
      });
      const d = json?.data;
      if (!d) {
        if (/limit/i.test(json?.msg || '')) { await sleep(1300); continue; }
        break;
      }
      const musicUrl = absTikwm(d.music || d.music_info?.play || '');
      const author = d.author?.nickname || d.author?.unique_id || '';
      if (Array.isArray(d.images) && d.images.length) return { type: 'image', title: d.title || 'TikTok Slide', author, images: d.images.map(absTikwm), musicUrl };
      const videoUrl = absTikwm(d.hdplay || d.play || d.wmplay || '');
      if (videoUrl) return { type: 'video', title: d.title || 'TikTok Video', author, videoUrl, musicUrl };
      break;
    } catch {
      if (attempt === 0) await sleep(500);
    }
  }
  const nz = await nazeTikTok(url).catch(() => null);
  if (nz) return nz;
  const y = await ytdlp(url);
  return y?.buffer ? { type: 'video', title: y.title, author: '', videoBuffer: y.buffer, musicUrl: '' } : null;
}

export async function downloadCapCut(url) {
  try {
    const j = await siputzx('capcut', url);
    const vUrl = j?.data?.videoUrl || j?.data?.url || j?.result?.url;
    if (vUrl) return { url: vUrl, title: j?.data?.title || j?.result?.title || 'CapCut Template' };
  } catch {}
  try {
    const html = await (await fetchWithTimeout(url, { headers: { 'User-Agent': UA } }, 12000)).text();
    const m = html.match(/"video_url":"(https:[^"]+)"/) || html.match(/property="og:video"\s+content="([^"]+)"/);
    if (m?.[1]) return { url: m[1].replace(/\\u002F/g, '/').replace(/&amp;/g, '&'), title: 'CapCut Video' };
  } catch {}
  const y = await ytdlp(url);
  return y?.buffer ? { buffer: y.buffer, title: y.title || 'CapCut Video' } : null;
}

async function scrapeYouTube(query) {
  try {
    const res = await fetchWithTimeout(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=id`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'id,en;q=0.8', Cookie: 'CONSENT=YES+1; SOCS=CAI' },
    });
    const match = (await res.text()).match(/var ytInitialData = (\{.*?\});<\/script>/s);
    if (!match) return [];
    const sections = JSON.parse(match[1])?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    return sections
      .flatMap((s) => s.itemSectionRenderer?.contents || [])
      .map((i) => i.videoRenderer)
      .filter((v) => v?.videoId)
      .slice(0, 6)
      .map((v) => ({
        id: v.videoId,
        title: v.title?.runs?.[0]?.text || 'YouTube Video',
        duration: v.lengthText?.simpleText || 'LIVE',
        channel: v.ownerText?.runs?.[0]?.text || '',
        views: v.viewCountText?.simpleText || '',
        thumb: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        url: `https://youtu.be/${v.videoId}`,
      }));
  } catch {
    return [];
  }
}

export async function searchYouTube(query) {
  const r = await scrapeYouTube(query);
  return r.length ? r : searchViaYtdlp(query);
}

const ytId = (u = '') => (u.match(/(?:youtu\.be\/|v=|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || u;

export async function downloadYouTube(url, audioOnly = false, { height = 720 } = {}) {
  const key = `${ytId(url)}|${audioOnly ? 'a' : `v${height}`}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  lastYtError = '';
  const y = await ytdlp(url, { audio: audioOnly, height });
  let out = y?.buffer ? { buffer: y.buffer, title: y.title, ext: y.ext } : null;

  out ||= await raceFirst([
    async () => {
      const r = await siputzx(audioOnly ? 'ytmp3' : 'ytmp4', url, 20000);
      const dl = r?.data?.dl || r?.data?.url || r?.result?.url;
      if (!dl) return null;
      const f = await fetchFile(dl, '', { rejectHtml: true });
      return f.buffer.length > 1024 ? { buffer: f.buffer, title: r?.data?.title || r?.result?.title || 'YouTube Media', ext: audioOnly ? 'mp3' : 'mp4' } : null;
    },
    async () => {
      const n = await nazeYouTube(url, audioOnly, height);
      if (!n?.url) return null;
      const f = await fetchFile(n.url, '', { rejectHtml: true });
      return f.buffer.length > 1024 ? { buffer: f.buffer, title: n.title || 'YouTube Media', ext: audioOnly ? 'mp3' : 'mp4' } : null;
    },
    async () => {
      const c = await cobaltResolve(url, { audio: audioOnly, height });
      if (!c?.url) return null;
      const f = await fetchFile(c.url, '', { rejectHtml: true });
      return f.buffer.length > 1024 ? { buffer: f.buffer, title: c.title || 'YouTube Media', ext: audioOnly ? 'mp3' : 'mp4' } : null;
    },
  ]);
  if (out) cacheSet(key, out);
  return out;
}

export async function downloadSocialMedia(url, platform = '') {
  const p = platform.toLowerCase();
  let items = null;

  if (p === 'gdrive') {
    const id = (url.match(/\/d\/([\w-]+)/) || url.match(/[?&]id=([\w-]+)/) || [])[1];
    if (id) items = [{ type: 'document', url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`, fileName: `gdrive_${id}`, rejectHtml: true }];
  } else if (p === 'mediafire') {
    items = await raceFirst([
      () => nazeSocial('mediafire', url),
      async () => {
        const j = await siputzx('mediafire', url);
        const f = Array.isArray(j?.data) ? j.data[0] : (j?.data || j?.result);
        const dl = f?.downloadLink || f?.url || f?.link;
        return dl ? [{ type: 'document', url: dl, fileName: f?.fileName || f?.filename || f?.name }] : null;
      },
      async () => {
        const html = await (await fetchWithTimeout(url, { headers: { 'User-Agent': UA } })).text();
        const m = html.match(/href="((?:https?:)?\/\/download\d*\.mediafire\.com[^"]+)"/i);
        if (!m) return null;
        const link = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
        return [{ type: 'document', url: link, fileName: decodeURIComponent(link.split('/').pop().split('?')[0]) }];
      },
    ]);
  } else {
    const apiName = { igdl: 'igdl', fb: 'facebook', twitter: 'twitter' }[p];
    items = await raceFirst([
      () => nazeSocial(p, url),
      async () => {
        if (!apiName) return null;
        const j = await siputzx(apiName, url);
        const list = Array.isArray(j?.data) ? j.data : [j?.data || j?.result].filter(Boolean);
        const out = list
          .map((x) => (typeof x === 'string' ? x : x?.url || x?.hd || x?.sd || x?.downloadLink || ''))
          .filter(Boolean)
          .slice(0, 10)
          .map((u) => ({ type: kindOf(u), url: u }));
        return out.length ? out : null;
      },
      async (signal) => {
        const y = await ytdlp(url, { signal });
        return y?.buffer ? [{ type: 'video', buffer: y.buffer, title: y.title }] : null;
      },
      async () => {
        const c = await cobaltResolve(url);
        if (c?.url) return [{ type: kindOf(c.url), url: c.url }];
        return c?.picker?.slice(0, 10).map((x) => ({ type: x.type === 'photo' ? 'image' : 'video', url: x.url })) || null;
      },
    ]);
  }

  if (!items?.length) return null;
  return { items, url: items[0].url, filename: items[0].fileName, isImage: items[0].type === 'image' };
}

/* ───────────────────────── Pengiriman media ───────────────────────── */

const react = (sock, jid, msg, emoji) => sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }).catch(() => {});

async function sendItem(sock, jid, item, msg, caption = '') {
  const q = { quoted: msg };
  let { buffer, type, fileName, mimetype } = item;

  if (!buffer && item.url) {
    const f = await fetchFile(item.url, item.referer || '', { rejectHtml: !!item.rejectHtml }).catch((err) => ({ err }));
    if (f.buffer) {
      ({ buffer } = f);
      fileName ||= f.fileName;
      mimetype ||= f.contentType;
    } else if (f.err?.message === 'FILE_TOO_BIG' || type === 'document') {
      await say(sock, jid, msg, `📦 File terlalu besar untuk dikirim lewat WhatsApp.\n🔗 ${item.url}`);
      return true;
    } else {
      await sock.sendMessage(jid, { [type]: { url: item.url }, ...(caption && type !== 'audio' ? { caption } : {}) }, q);
      return true;
    }
  }
  if (!buffer) return false;

  if (type === 'video' && buffer.length > VIDEO_INLINE_MAX) {
    type = 'document';
    fileName ||= `${safeName(item.title || 'video')}.mp4`;
    mimetype = 'video/mp4';
  }
  const cap = caption ? { caption } : {};
  const name = safeName(fileName || 'file', 120);
  const audioMime = /^audio\//.test(mimetype || '') ? mimetype : 'audio/mpeg';
  const content = {
    image: { image: buffer, ...cap },
    video: { video: buffer, mimetype: 'video/mp4', ...cap },
    audio: { audio: buffer, mimetype: audioMime, ptt: !!item.ptt, ...(fileName ? { fileName } : {}) },
  }[type] || { document: buffer, fileName: name, mimetype: mimeFor(name, mimetype), ...cap };
  await sock.sendMessage(jid, content, q);
  return true;
}

async function sendItems(sock, jid, items, msg, caption = '') {
  await Promise.all(items.map(async (it) => {
    if (it.buffer || !it.url) return;
    const f = await fetchFile(it.url, it.referer || '', { rejectHtml: !!it.rejectHtml }).catch(() => null);
    if (f?.buffer) {
      it.buffer = f.buffer;
      it.fileName ||= f.fileName;
      it.mimetype ||= f.contentType;
    }
  }));
  let sent = 0;
  for (let i = 0; i < items.length; i++) {
    if (await sendItem(sock, jid, items[i], msg, i === 0 ? caption : '').catch(() => false)) sent++;
  }
  return sent > 0;
}

const audioItem = (yt, name) => ({
  type: 'audio',
  buffer: yt.buffer,
  fileName: `${name}.${yt.ext || 'mp3'}`,
  mimetype: yt.ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg',
});

/* ───────────────────────── Deteksi platform ───────────────────────── */

const PLATFORMS = [
  ['tiktok', /(^|\/\/|\.)tiktok\.com/],
  ['capcut', /(^|\/\/|\.)capcut\.com/],
  ['youtube', /(^|\/\/|\.)youtube\.com\/(watch|shorts|live|embed)|(^|\/\/)youtu\.be\//],
  ['igdl', /(^|\/\/|\.)instagram\.com\/(p|reel|reels|tv|stories)\//],
  ['fb', /(^|\/\/|\.)facebook\.com|(^|\/\/)fb\.watch|(^|\/\/)fb\.com/],
  ['twitter', /(^|\/\/|\.)(twitter|x)\.com\/[^/]+\/status\//],
  ['mediafire', /(^|\/\/|\.)mediafire\.com/],
  ['gdrive', /(^|\/\/)drive\.google\.com|(^|\/\/)docs\.google\.com\/uc/],
];
const detectPlatform = (url = '') => PLATFORMS.find(([, rx]) => rx.test(url.toLowerCase()))?.[0] || null;

/* ───────────────────────── Handler terpadu ───────────────────────── */

async function runTikTok(sock, jid, url, msg, mode = 'auto') {
  const res = await downloadTikTok(url);
  if (!res) return fail(sock, jid, msg, '❌ Gagal mengunduh TikTok. Pastikan link publik & coba lagi.');
  const title = (res.title || '').slice(0, 300);

  if (mode === 'audio') {
    if (!res.musicUrl) return fail(sock, jid, msg, '❌ Audio tidak tersedia untuk video ini.');
    return sendItems(sock, jid, [{ type: 'audio', url: res.musicUrl, referer: 'https://www.tiktok.com/', fileName: `${safeName(res.title || 'tiktok')}.mp3` }], msg);
  }
  if (res.type === 'image') {
    const items = res.images.slice(0, 10).map((u) => ({ type: 'image', url: u, referer: 'https://www.tiktok.com/' }));
    return sendItems(sock, jid, items, msg, `🖼️ *TikTok Slide* (${items.length} foto)\n${title.slice(0, 200)}`);
  }
  if (mode === 'slide') return fail(sock, jid, msg, 'ℹ️ Link ini video biasa, bukan slide. Pakai `.tiktok` untuk video.');
  const item = res.videoBuffer
    ? { type: 'video', buffer: res.videoBuffer, title: res.title }
    : { type: 'video', url: res.videoUrl, referer: 'https://www.tiktok.com/', title: res.title };
  return sendItems(sock, jid, [item], msg, `🎬 *TikTok*${res.author ? ` — ${res.author}` : ''}\n${title}`);
}

async function runGeneric(sock, jid, platform, url, msg, { height = 480 } = {}) {
  if (platform === 'tiktok') return runTikTok(sock, jid, url, msg);

  if (platform === 'capcut') {
    const cc = await downloadCapCut(url);
    if (!cc) return fail(sock, jid, msg, '❌ Video CapCut tidak ditemukan atau privat.');
    const item = cc.buffer ? { type: 'video', buffer: cc.buffer } : { type: 'video', url: cc.url, referer: 'https://www.capcut.com/' };
    return sendItems(sock, jid, [item], msg, `🎬 *${cc.title || 'CapCut'}*`);
  }

  if (platform === 'youtube') {
    const yt = await downloadYouTube(url, false, { height });
    if (!yt?.buffer) return fail(sock, jid, msg, ytFailText('video YouTube'));
    return sendItems(sock, jid, [{ type: 'video', buffer: yt.buffer, title: yt.title }], msg, `🎬 *${yt.title || 'YouTube'}*`);
  }

  const res = await downloadSocialMedia(url, platform);
  if (!res?.items?.length) return fail(sock, jid, msg, '❌ Tautan gagal diunduh. Pastikan konten publik.');
  return sendItems(sock, jid, res.items, msg, ['mediafire', 'gdrive'].includes(platform) ? '' : '✅ Berhasil diunduh');
}

const withReaction = (sock, jid, msg, fn, onError) => withSlot(async () => {
  await react(sock, jid, msg, '⏳');
  let ok = false;
  try { ok = await fn(); } catch (e) { await onError?.(e); }
  await react(sock, jid, msg, ok ? '✅' : '❌');
  return true;
});

export async function handleDirectUrlAutoDownload(sock, jid, url, msg) {
  const platform = detectPlatform(url);
  if (!platform) return false;
  return withReaction(sock, jid, msg, () => runGeneric(sock, jid, platform, url, msg));
}

/* ───────────────────────── Perintah download ───────────────────────── */

async function resolveYouTubeTarget(jid, param) {
  const text = (param || '').trim();
  const link = extractUrl(text);

  if (link && /open\.spotify\.com/i.test(link)) {
    try {
      const j = await fetchJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(link)}`, {}, 10000);
      if (j?.title) return (await searchYouTube(`${j.title} audio`))[0] || null;
    } catch {}
    return null;
  }
  if (link) return { url: link, title: '' };
  if (/^[1-6]$/.test(text) && lastSearch.get(jid)?.[Number(text) - 1]) return lastSearch.get(jid)[Number(text) - 1];
  if (text) return (await searchYouTube(text))[0] || null;
  return lastPlaySession.get(jid) || null;
}

const TT = 'https://vt.tiktok.com/...';
const NEED_URL = {
  tiktok: TT, tt: TT, ttmp3: TT, ttslide: TT, capcut: 'https://www.capcut.com/tv2/...',
  igdl: 'https://www.instagram.com/reel/...', fb: 'https://fb.watch/...', twitter: 'https://x.com/user/status/...',
  mediafire: 'https://www.mediafire.com/file/...', gdrive: 'https://drive.google.com/file/d/...',
};
const NEED_TEXT = { play: 'komang raim laode', play2: 'komang raim laode', song: 'komang raim laode', spotify: 'komang raim laode', yts: 'lofi chill', tts: 'halo semuanya' };
const HELP = (cmd, ex) => `⚠️ Contoh: \`.${cmd} ${ex}\``;

export async function handleDownloadCommand({ sock, jid, cmd, param = '', msg }) {
  if (!DOWNLOAD_COMMANDS.includes(cmd)) return false;
  param = String(param || '').trim();
  const reply = (text) => say(sock, jid, msg, text);

  if (cmd === 'downloadmenu' || cmd === 'dlmenu') { await reply(DOWNLOAD_MENU); return true; }

  if (NEED_URL[cmd] && !extractUrl(param)) { await reply(HELP(cmd, NEED_URL[cmd])); return true; }
  if (NEED_TEXT[cmd] && !param) { await reply(HELP(cmd, NEED_TEXT[cmd])); return true; }
  if (cmd === 'gitclone' && !/github\.com\/[^/\s]+\/[^/\s]+/i.test(param)) { await reply(HELP(cmd, 'https://github.com/user/repo')); return true; }

  return withReaction(sock, jid, msg, () => dispatch({ sock, jid, cmd, param, msg, reply }), (e) =>
    reply(e?.message === 'FILE_TOO_BIG' ? '📦 File terlalu besar untuk WhatsApp (maks ±1.9GB).' : '❌ Terjadi kesalahan saat memproses. Coba lagi sebentar.'));
}

async function dispatch({ sock, jid, cmd, param, msg, reply }) {
  const failMsg = async (text) => { await reply(text); return false; };

  if (['tiktok', 'tt', 'ttmp3', 'ttslide'].includes(cmd)) {
    return runTikTok(sock, jid, extractUrl(param), msg, { ttmp3: 'audio', ttslide: 'slide' }[cmd] || 'auto');
  }
  if (['capcut', 'igdl', 'fb', 'twitter', 'mediafire', 'gdrive'].includes(cmd)) return runGeneric(sock, jid, cmd, extractUrl(param), msg);

  if (['ytmp4', 'ytmp3', 'ytdl', 'video'].includes(cmd)) {
    const hMatch = param.match(/\b(144|240|360|480|720|1080)p?\b\s*$/);
    const height = hMatch ? Number(hMatch[1]) : 720;
    const t = await resolveYouTubeTarget(jid, hMatch ? param.slice(0, hMatch.index).trim() : param);
    if (!t?.url) return failMsg(HELP(cmd, 'https://youtu.be/... atau judul lagu'));
    const isAud = cmd === 'ytmp3';
    const yt = await downloadYouTube(t.url, isAud, { height });
    if (!yt?.buffer) return failMsg(ytFailText(isAud ? 'audio YouTube' : 'video YouTube'));
    lastPlaySession.set(jid, { url: t.url, title: yt.title });
    const name = safeName(yt.title || t.title || 'media');
    const item = isAud ? audioItem(yt, name) : { type: 'video', buffer: yt.buffer, title: name };
    return sendItems(sock, jid, [item], msg, isAud ? '' : `🎬 *${yt.title || t.title}*\n_${height}p_`);
  }

  if (['play', 'play2', 'song', 'spotify'].includes(cmd)) {
    const t = await resolveYouTubeTarget(jid, param);
    if (!t?.url) return failMsg('❌ Lagu tidak ditemukan.');
    const asVideo = cmd === 'play2';
    lastPlaySession.set(jid, { url: t.url, title: t.title || param });
    const card = `🎵 *${t.title || param}*\n${t.channel ? `👤 ${t.channel}\n` : ''}${t.duration ? `⏱️ ${t.duration}` : ''}${t.views ? `  •  👁️ ${t.views}` : ''}\n⏳ _Mengirim ${asVideo ? 'video' : 'audio'}..._`;
    const cardP = (t.thumb ? sock.sendMessage(jid, { image: { url: t.thumb }, caption: card }, { quoted: msg }).catch(() => reply(card)) : reply(card)).catch(() => {});
    const [, yt] = await Promise.all([cardP, downloadYouTube(t.url, !asVideo, { height: 480 })]);
    if (!yt?.buffer) return failMsg(ytFailText(`${asVideo ? 'video' : 'audio'} *${t.title || param}*`));
    const name = safeName(yt.title || t.title || 'lagu');
    const item = asVideo ? { type: 'video', buffer: yt.buffer, title: name } : audioItem(yt, name);
    return sendItems(sock, jid, [item], msg, asVideo ? `🎬 *${name}*` : '');
  }

  if (cmd === 'yts') {
    const list = await searchYouTube(param);
    if (!list.length) return failMsg('❌ Tidak ditemukan.');
    lastSearch.set(jid, list);
    await reply(`${list.map((v, i) => `*${i + 1}. ${v.title}*\n⏱️ ${v.duration}${v.channel ? ` • ${v.channel}` : ''}\n🔗 ${v.url}`).join('\n\n')}\n\n_Balas dengan_ \`.ytmp3 <angka>\` _atau_ \`.ytmp4 <angka>\``);
    return true;
  }

  if (cmd === 'gitclone') {
    const m = param.match(/github\.com\/([^/\s]+)\/([^/\s?#]+)(?:\/tree\/([^\s?#]+))?/i);
    const [owner, repo] = [m[1], m[2].replace(/\.git$/i, '')];
    let branch = m[3];
    let sizeKb = 0;
    try {
      const info = await fetchJson(`https://api.github.com/repos/${owner}/${repo}`, { headers: { 'User-Agent': 'WHUXEN-BOT', Accept: 'application/vnd.github+json' } }, 10000);
      branch ||= info.default_branch;
      sizeKb = info.size || 0;
    } catch (e) {
      if (/404/.test(String(e?.message))) return failMsg('❌ Repo tidak ditemukan atau privat.');
    }
    branch ||= 'HEAD';
    const zipUrl = `https://codeload.github.com/${owner}/${repo}/zip/${branch === 'HEAD' ? 'HEAD' : `refs/heads/${branch}`}`;
    if (sizeKb * 1024 > MAX_BYTES) return failMsg(`📦 Repo terlalu besar untuk WhatsApp.\n🔗 ${zipUrl}`);
    return sendItems(sock, jid, [{ type: 'document', url: zipUrl, fileName: `${repo}-${branch}.zip`, mimetype: 'application/zip' }], msg, `📦 *${owner}/${repo}* (${branch})`);
  }

  if (cmd === 'tts') {
    const LANGS = ['id', 'en', 'ja', 'ko', 'ar', 'es', 'fr', 'de', 'hi', 'ru', 'pt', 'zh', 'zh-CN', 'th', 'tr', 'ms', 'jw', 'su'];
    const lm = param.match(/^([a-z]{2}(?:-[A-Z]{2})?)\s+([\s\S]+)/);
    const [lang, text] = lm && LANGS.includes(lm[1]) ? [lm[1], lm[2]] : ['id', param];
    const chunks = [];
    let cur = '';
    for (const w of text.replace(/\s+/g, ' ').trim().split(' ')) {
      if (`${cur} ${w}`.trim().length > 180) { if (cur) chunks.push(cur); cur = w.slice(0, 180); } else cur = `${cur} ${w}`.trim();
    }
    if (cur) chunks.push(cur);
    const parts = await Promise.all(chunks.slice(0, 8).map((c) =>
      fetchBuffer(`https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(c)}&tl=${lang}&client=tw-ob`).catch(() => null)));
    const good = parts.filter(Boolean);
    if (!good.length) return failMsg('❌ Gagal membuat suara. Coba lagi.');
    return sendItems(sock, jid, [{ type: 'audio', buffer: Buffer.concat(good), ptt: true }], msg);
  }

  return true;
}

/* ───────────────────────── Stiker, ViewOnce, AI & UI ───────────────────────── */

// Ambil audio dari video (maks 10 detik) sebagai pesan suara ogg/opus; null jika video tanpa audio atau ffmpeg gagal
export async function videoBufferToVoiceNote(buffer, maxSec = 10) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inPath = path.join(os.tmpdir(), `va_${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `va_${id}.ogg`);
  try {
    await fsPromises.writeFile(inPath, buffer);
    await execFileAsync('ffmpeg', ['-y', '-i', inPath, '-vn', '-t', String(maxSec), '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1', '-f', 'ogg', outPath], { timeout: 60000 });
    const out = await fsPromises.readFile(outPath);
    return out.length > 200 ? out : null; // file terlalu kecil = tidak ada audio
  } catch {
    return null;
  } finally {
    await Promise.all([inPath, outPath].map((f) => fsPromises.unlink(f).catch(() => {})));
  }
}

// .saudio: video → satu pesan video pendek yang berulang (gaya GIF/stiker) dengan suara tetap menyatu di dalamnya.
// H.264 baseline + AAC + faststart agar diputar semua HP; tanpa suara jika video asal memang tanpa audio.
async function hasAudioStream(file) {
  try { await execFileAsync('ffmpeg', ['-hide_banner', '-i', file], { timeout: 15000 }); return false; }
  catch (e) { return /Stream #\d+:\d+.*Audio:/.test(String(e?.stderr || '')); } // ffmpeg -i tanpa output selalu "error", infonya ada di stderr
}
export async function videoBufferToLoopingSound(buffer, maxSec = 8) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inPath = path.join(os.tmpdir(), `sa_${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `sa_${id}_out.mp4`);
  try {
    await fsPromises.writeFile(inPath, buffer);
    const hasAudio = await hasAudioStream(inPath);
    await execFileAsync('ffmpeg', [
      '-y', '-i', inPath, '-t', String(maxSec),
      '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0'] : ['-an']),
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24,format=yuv420p',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.1', '-preset', 'veryfast', '-crf', '27',
      ...(hasAudio ? ['-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '2'] : []),
      '-movflags', '+faststart', outPath,
    ], { timeout: 90000 });
    const out = await fsPromises.readFile(outPath);
    return out.length > 1024 ? { buffer: out, hasAudio } : null;
  } catch {
    return null;
  } finally {
    await Promise.all([inPath, outPath].map((f) => fsPromises.unlink(f).catch(() => {})));
  }
}

export async function mediaBufferToWebpSticker(buffer, isVideo = false) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inPath = path.join(os.tmpdir(), `in_${id}.${isVideo ? 'mp4' : 'png'}`);
  const outPath = path.join(os.tmpdir(), `out_${id}.webp`);
  const fit = 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
  try {
    await fsPromises.writeFile(inPath, buffer);
    await execFileAsync('ffmpeg', isVideo
      ? ['-y', '-i', inPath, '-t', '6', '-vf', `fps=12,${fit}`, '-loop', '0', '-an', '-vsync', '0', outPath]
      : ['-y', '-i', inPath, '-vf', fit, outPath]);
    return await fsPromises.readFile(outPath);
  } catch {
    return null;
  } finally {
    await Promise.all([inPath, outPath].map((f) => fsPromises.unlink(f).catch(() => {})));
  }
}

export async function createBratSticker(text, isVideo = false) {
  try {
    return await mediaBufferToWebpSticker(await fetchBuffer(`https://api.siputzx.my.id/api/m/brat?text=${encodeURIComponent(text)}${isVideo ? '&isVideo=true' : ''}`), isVideo);
  } catch {
    return null;
  }
}

export async function urlOrTextToWebpSticker(input) {
  try {
    const imgUrl = extractUrl(input) || `https://dummyimage.com/512x512/ffffff/000000.png&text=${encodeURIComponent(input.slice(0, 60))}`;
    return await mediaBufferToWebpSticker(await fetchBuffer(imgUrl), false);
  } catch {
    return null;
  }
}

/* ── View Once: WhatsApp kini sering TIDAK menyertakan isi media pada pesan yang dibalas (kunci media kosong),
   jadi .rvo gagal. Solusinya: saat pesan View Once masuk ke bot, isinya diunduh sebentar ke memori (bukan disk)
   dan dicari lewat id pesan ketika .rvo dipakai. Otomatis terhapus setelah 30 menit. Matikan dengan RVO_CACHE=off. ── */
const VO_TTL = 30 * 60 * 1000;
const VO_MAX_ITEMS = 12;
const VO_MAX_ITEM_BYTES = 25 * MB;
const VO_MAX_TOTAL_BYTES = 60 * MB;
const voCache = new Map(); // id pesan → { type, buffer, caption, mimetype, t }
const voEnabled = () => !/^(off|0|false|no)$/i.test(String(process.env.RVO_CACHE || 'on').trim());

function voPrune() {
  const now = Date.now();
  for (const [k, v] of voCache) if (now - v.t > VO_TTL) voCache.delete(k);
  let total = [...voCache.values()].reduce((a, v) => a + v.buffer.length, 0);
  while (voCache.size > VO_MAX_ITEMS || total > VO_MAX_TOTAL_BYTES) {
    const k = voCache.keys().next().value;
    if (k === undefined) break;
    total -= voCache.get(k).buffer.length;
    voCache.delete(k);
  }
}

// Cari isi media di dalam pesan; `viaWrapper` true bila dibungkus View Once
function unwrapViewOnce(raw) {
  let m = raw || {};
  let viaWrapper = false;
  for (let i = 0; i < 5; i++) {
    const w = m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.viewOnceMessageV2Extension?.message;
    if (w) { m = w; viaWrapper = true; continue; }
    const n = m.ephemeralMessage?.message || m.documentWithCaptionMessage?.message;
    if (!n) break;
    m = n;
  }
  const type = m.imageMessage ? 'image' : m.videoMessage ? 'video' : m.audioMessage ? 'audio' : null;
  return { m, type, media: type ? m[`${type}Message`] : null, viaWrapper };
}

async function downloadMediaBuffer(media, type, maxBytes = Infinity) {
  const chunks = [];
  let size = 0;
  for await (const chunk of await downloadContentFromMessage(media, type)) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('media terlalu besar');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Dipanggil untuk setiap pesan masuk (tanpa await). Hanya menyimpan pesan View Once; pesan biasa diabaikan.
export function cacheViewOnce(msg) {
  try {
    if (!voEnabled() || !msg?.message || !msg.key?.id) return;
    const { type, media, viaWrapper } = unwrapViewOnce(msg.message);
    if (!type || !(viaWrapper || media?.viewOnce)) return;
    const id = msg.key.id;
    const tag = `id=${String(id).slice(0, 8)} tipe=${type} kunciMedia=${media.mediaKey?.length || 0}B url=${media.url ? 'ada' : 'tidak'} directPath=${media.directPath ? 'ada' : 'tidak'} ukuran=${media.fileLength ?? '?'}`;
    if (Number(media.fileLength || 0) > VO_MAX_ITEM_BYTES) { console.log(`[rvo] View Once terlalu besar, dilewati: ${tag}`); return; }
    downloadMediaBuffer(media, type, VO_MAX_ITEM_BYTES)
      .then((buffer) => {
        if (buffer.length < 100) { console.log(`[rvo] unduhan terlalu kecil (${buffer.length}B): ${tag}`); return; }
        voCache.set(id, { type, buffer, caption: media.caption || '', mimetype: media.mimetype || '', t: Date.now() });
        voPrune();
        console.log(`[rvo] View Once tersimpan ${buffer.length}B: ${tag}`);
      })
      .catch((e) => console.log(`[rvo] View Once GAGAL diunduh (${String(e?.message || e).slice(0, 80)}): ${tag}`));
  } catch {}
}

export async function extractAndDownloadViewOnce(quotedMessage, stanzaId = '') {
  voPrune();
  const hit = stanzaId && voCache.get(stanzaId);
  console.log(`[rvo] .rvo dipakai: stanzaId=${String(stanzaId || '-').slice(0, 8)} cocokCache=${Boolean(hit)} isiCache=${voCache.size} [${[...voCache.keys()].slice(-5).map((k) => String(k).slice(0, 8)).join(',')}] kutipan=[${Object.keys(quotedMessage || {}).join(',')}]`);
  if (hit) return { type: hit.type, buffer: hit.buffer, caption: hit.caption, mimetype: hit.mimetype };
  try {
    const { type, media } = unwrapViewOnce(quotedMessage);
    if (!type || !media) { console.log('[rvo] kutipan tidak berisi media yang dikenal'); return null; }
    console.log(`[rvo] coba unduh dari kutipan: tipe=${type} kunciMedia=${media.mediaKey?.length || 0}B url=${media.url ? 'ada' : 'tidak'} directPath=${media.directPath ? 'ada' : 'tidak'}`);
    const buffer = await downloadMediaBuffer(media, type);
    return buffer.length ? { type, buffer, caption: media.caption || '', mimetype: media.mimetype || '' } : null;
  } catch (e) {
    console.log(`[rvo] unduh dari kutipan gagal: ${String(e?.message || e).slice(0, 100)}`);
    return null;
  }
}

export async function sendNativeInteractiveButtons(sock, jid, payload, quoted) {
  const { title = '', body = '', footer = '', buttons = [], sections = [], listTitle = 'Menu' } = payload || {};
  try {
    const nativeButtons = [
      ...(sections.length ? [{ name: 'single_select', buttonParamsJson: JSON.stringify({ title: listTitle, sections }) }] : []),
      ...buttons.map((b) => ({ name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: b.text, id: b.id }) })),
    ];
    const IM = proto.Message.InteractiveMessage;
    const interactive = IM.create({
      header: title ? IM.Header.create({ title, hasMediaAttachment: false }) : undefined,
      body: IM.Body.create({ text: body }),
      footer: footer ? IM.Footer.create({ text: footer }) : undefined,
      nativeFlowMessage: IM.NativeFlowMessage.create({ buttons: nativeButtons }),
    });
    const waMsg = generateWAMessageFromContent(jid, {
      viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: interactive } },
    }, { quoted, userJid: sock.user?.id });
    await sock.relayMessage(jid, waMsg.message, {
      messageId: waMsg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }],
    });
  } catch (e) {
    console.error('[tombol] kirim pesan interaktif gagal, pakai teks:', e?.message || e);
    const lines = (rows) => rows.join('\n');
    const fallback = [
      title && `*${title}*`, body,
      lines(sections.flatMap((s) => s.rows || []).map((r) => `• \`.${String(r.id).replace(/^\./, '')}\` — ${r.title}`)),
      lines(buttons.map((b) => `• \`.${String(b.id).replace(/^\./, '')}\` — ${b.text}`)),
      footer && `_${footer}_`,
    ].filter(Boolean).join('\n\n');
    await sock.sendMessage(jid, { text: fallback }, { quoted });
  }
}

export async function panggilServerAISatSet(prompt, systemInstruction = 'Jawab singkat dan akurat dalam Bahasa Indonesia.') {
  // Cadangan Pollinations
  const pollinations = async () => {
    try {
      const res = await fetchWithTimeout(`https://text.pollinations.ai/${encodeURIComponent(`${systemInstruction}\n\nPertanyaan: ${prompt}`)}?model=openai`, {
        headers: { 'User-Agent': 'WHUXEN-BOT/1.0' },
      }, 18000);
      if (!res.ok) return null;
      const text = (await res.text()).trim();
      return text && !/<!doctype|<html/i.test(text) ? cleanAI(text) : null;
    } catch {
      return null;
    }
  };
  // Penyedia utama (Neosantara → naze). Jika belum menjawab dalam 3,5 dtk, cadangan ikut dijalankan paralel
  // dan jawaban pertama yang berisi yang dipakai (hedged request), jadi tidak menunggu penyedia yang lambat.
  const primary = askNaze(prompt, systemInstruction).catch(() => null);
  const early = await Promise.race([primary.then((r) => ({ r })), new Promise((res) => setTimeout(() => res(null), 3500))]);
  if (early?.r) return early.r;
  const backup = pollinations();
  if (early) return backup; // utama sudah selesai tetapi kosong
  return new Promise((resolve) => {
    let left = 2;
    const done = (v) => { if (v) resolve(v); else if (--left === 0) resolve(null); };
    primary.then(done);
    backup.then(done);
  });
}

export async function getAnimeImageUrl(category = 'waifu') {
  try {
    const res = await fetchJson(`https://api.waifu.pics/sfw/${encodeURIComponent(category === 'kickanime' ? 'kick' : category)}`, {}, 10000);
    return res?.url || null;
  } catch {
    return null;
  }
}
