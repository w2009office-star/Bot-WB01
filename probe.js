// PROBE DIAGNOSTIK (sementara): mencatat STRUKTUR mentah pesan WhatsApp yang belum dikenal Baileys,
// yaitu stiker bersuara (Sound Sticker, beta Android) dan pesan View Once. Yang dicatat hanya nomor field,
// jenis data, dan ukuran (mis. "8:bytes(32)"), TIDAK ada isi pesan, teks, URL, atau kunci media.
// Hasilnya muncul di log Railway dengan awalan [probe]. Matikan dengan variabel PROBE=off.
import { proto, downloadContentFromMessage } from '@whiskeysockets/baileys';

const OFF = /^(off|0|false|no)$/i.test(String(process.env.PROBE || 'on').trim());
const MIME = /^(audio|image|video|application)\/[\w.+-]+(?:;\s*codecs=[\w.,]+)?$/;
const WRAPPERS = new Map([[26, 'sticker'], [134, 'audioSticker'], [37, 'viewOnce'], [55, 'viewOnceV2'], [59, 'viewOnceV2Ext'], [31, 'deviceSent'], [40, 'ephemeral']]);
const left = { sticker: 12, viewonce: 12 }; // batas jumlah log supaya tidak membanjiri

function varint(buf, pos) {
  let r = 0n; let shift = 0n;
  while (pos < buf.length && shift < 70n) {
    const b = buf[pos++];
    r |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [r, pos];
    shift += 7n;
  }
  return [null, -1];
}

// Urai satu tingkat wire-format protobuf; null jika bukan protobuf yang valid
export function parseFields(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    let tag; [tag, p] = varint(buf, p);
    if (p < 0) return null;
    const no = Number(tag >> 3n); const wt = Number(tag & 7n);
    if (no < 1 || no > 3000) return null;
    if (wt === 0) { let v; [v, p] = varint(buf, p); if (p < 0) return null; out.push({ no, wt, v }); }
    else if (wt === 1) { p += 8; if (p > buf.length) return null; out.push({ no, wt, bits: 64 }); }
    else if (wt === 5) { p += 4; if (p > buf.length) return null; out.push({ no, wt, bits: 32 }); }
    else if (wt === 2) {
      let l; [l, p] = varint(buf, p);
      if (p < 0) return null;
      l = Number(l);
      if (p + l > buf.length) return null;
      out.push({ no, wt, bytes: buf.subarray(p, p + l) });
      p += l;
    } else return null;
  }
  return out;
}

const isText = (b) => b.length >= 2 && b.reduce((n, c) => n + (c >= 32 && c < 127 ? 1 : 0), 0) / b.length >= 0.95;

// Ringkasan struktur: "26{1:str(88) 5:'image/webp' 8:bytes(32) 13=1}"
export function describe(buf, depth = 0) {
  const f = parseFields(buf);
  if (!f) return null;
  return f.map((x) => {
    if (x.wt === 0) return `${x.no}=${x.v > 100000n ? 'besar' : x.v}`;
    if (x.wt !== 2) return `${x.no}:fixed${x.bits}`;
    if (isText(x.bytes)) { const s = Buffer.from(x.bytes).toString('latin1'); return MIME.test(s) ? `${x.no}:'${s}'` : `${x.no}:str(${x.bytes.length})`; }
    if (depth < 6 && x.bytes.length > 1) { const inner = describe(x.bytes, depth + 1); if (inner) return `${x.no}{${inner}}`; }
    return `${x.no}:bytes(${x.bytes.length})`;
  }).join(' ');
}

// Cari field 26 di dalam field 26 (StickerMessage.audioMessage), di kedalaman mana pun
export function findAudioInSticker(buf, depth = 0) {
  const f = parseFields(buf);
  if (!f || depth > 6) return null;
  for (const x of f) {
    if (x.wt !== 2) continue;
    if (x.no === 26) {
      const inner = parseFields(x.bytes);
      const audio = inner?.find((y) => y.no === 26 && y.wt === 2);
      if (audio) return audio.bytes;
    }
    const deeper = findAudioInSticker(x.bytes, depth + 1);
    if (deeper) return deeper;
  }
  return null;
}

async function tryDecryptAudio(audioBytes) {
  let a;
  try { a = proto.Message.AudioMessage.decode(audioBytes); } catch (e) { console.log(`[probe] AudioMessage tertanam tak bisa didekode: ${e?.message}`); return; }
  const info = `mimetype=${a.mimetype || '-'} detik=${a.seconds ?? '-'} ptt=${a.ptt ?? '-'} kunci=${a.mediaKey?.length || 0}B url=${a.url ? 'ada' : 'tidak'} directPath=${a.directPath ? 'ada' : 'tidak'}`;
  console.log(`[probe] audio dalam stiker: ${info}`);
  for (const type of ['audio', 'sticker', 'image', 'video']) {
    try {
      let n = 0;
      for await (const c of await downloadContentFromMessage({ url: a.url, directPath: a.directPath, mediaKey: a.mediaKey }, type)) n += c.length;
      if (n > 0) { console.log(`[probe] audio dalam stiker BERHASIL diunduh+didekripsi dengan domain kunci "${type}" (${n} byte)`); return; }
    } catch (e) { console.log(`[probe] domain kunci "${type}" gagal: ${String(e?.message || e).slice(0, 80)}`); }
  }
}

// Dipanggil untuk setiap plaintext pesan yang baru didekripsi (hanya baca, tidak mengubah apa pun)
export function probeRaw(buf) {
  const top = parseFields(buf);
  if (!top) return;
  const hits = top.filter((f) => WRAPPERS.has(f.no) && f.wt === 2).map((f) => f.no);
  if (!hits.length) return;
  const isStickerKind = hits.some((n) => n === 26 || n === 134);
  const isViewOnce = hits.some((n) => n === 37 || n === 55 || n === 59);
  const audio = isStickerKind ? findAudioInSticker(buf) : null;
  const KNOWN_STICKER = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 21, 22, 23]); // field StickerMessage yang dikenal Baileys
  const stickerFields = hits.includes(26) ? parseFields(top.find((f) => f.no === 26).bytes) : null;
  const newStickerFields = stickerFields ? stickerFields.filter((f) => !KNOWN_STICKER.has(f.no)).map((f) => f.no) : [];
  if (audio || hits.includes(134) || newStickerFields.length) {
    if (left.sticker-- <= 0) return;
    console.log(`[probe] STIKER dengan field baru/bersuara terdeteksi (field baru di stiker: [${newStickerFields.join(',')}]). field teratas=[${top.map((f) => f.no).join(',')}] struktur: ${(describe(buf) || '?').slice(0, 1800)}`);
    if (audio) tryDecryptAudio(audio).catch(() => {});
    return;
  }
  if (isViewOnce && left.viewonce-- > 0) {
    console.log(`[probe] VIEW ONCE masuk. field teratas=[${top.map((f) => f.no).join(',')}] struktur: ${(describe(buf) || '?').slice(0, 1500)}`);
  }
}

if (!OFF) {
  const original = proto.Message.decode;
  proto.Message.decode = function patchedDecode(reader, length, ...rest) {
    const result = original.call(this, reader, length, ...rest);
    try { if (reader instanceof Uint8Array && length === undefined) probeRaw(reader); } catch {}
    return result;
  };
  console.log('[probe] aktif: mencatat struktur stiker bersuara & View Once (tanpa isi pesan). Matikan: PROBE=off');
}
