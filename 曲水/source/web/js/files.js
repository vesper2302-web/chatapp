/* 文件一放进来就认出是什么，不等上传。认得多细，主机收到后还会再核一遍。 */
import { S, shots } from './store.js';
import { clock, esc, ic, size } from './util.js';

const ext = n => (n.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
const has = (s, x) => s.split(' ').includes(x);
const CODE = 'js mjs cjs ts tsx jsx py pyw rs go java kt swift c h cc cpp hpp cs rb php pl lua r m scala dart sh bash zsh ps1 bat cmd sql css scss less html htm xml vue svelte toml yaml yml ini cfg conf env gradle cmake proto graphql tex ipynb diff patch';
export const ICON = { image: 'image', pdf: 'doc', word: 'doc', ppt: 'slides', sheet: 'sheet', text: 'doc', code: 'code', video: 'play', audio: 'sound', zip: 'box', other: 'doc' };
const WORD = { pdf: 'PDF', word: 'Word', ppt: 'PPT', sheet: '表格', code: '代码', text: '文本', video: '视频', audio: '录音', zip: '压缩包', image: '图片', other: '文件' };

export function kindOf(name, type = '') {
  const x = ext(name);
  return type.startsWith('image/') || has('png jpg jpeg jfif gif webp bmp tif tiff heic heif avif', x) ? 'image' : type.startsWith('video/') || has('mp4 mov webm mkv avi m4v wmv flv 3gp mpg mpeg', x) ? 'video'
    : type.startsWith('audio/') || has('mp3 m4a wav ogg flac aac opus amr wma', x) ? 'audio' : x === 'pdf' ? 'pdf' : has('docx doc rtf odt docm', x) ? 'word' : has('pptx ppt odp ppsx pps pptm', x) ? 'ppt'
    : has('xlsx xls xlsm csv tsv ods', x) ? 'sheet' : has(CODE, x) ? 'code' : has('txt log md markdown json jsonl srt vtt rst epub', x) || type.startsWith('text/') ? 'text' : has('zip', x) ? 'zip' : 'other';
}

/* 只翻目录，读一两个条目，不解整个包。 */
async function unzip(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 66000)).arrayBuffer()), out = {};
  let e = tail.byteLength - 22; while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) return out;
  const n = tail.getUint16(e + 10, true), at = tail.getUint32(e + 16, true), v = new DataView(await file.slice(at, at + tail.getUint32(e + 12, true)).arrayBuffer()), td = new TextDecoder();
  for (let i = 0, o = 0; i < n && v.getUint32(o, true) === 0x02014b50; i++) {
    const m = v.getUint16(o + 10, true), c = v.getUint32(o + 20, true), nl = v.getUint16(o + 28, true), x = v.getUint16(o + 30, true), k = v.getUint16(o + 32, true), l = v.getUint32(o + 42, true);
    out[td.decode(new Uint8Array(v.buffer, o + 46, nl))] = async () => {
      const h = new DataView(await file.slice(l, l + 30).arrayBuffer()), s = l + 30 + h.getUint16(26, true) + h.getUint16(28, true), b = file.slice(s, s + c);
      return m ? new Response(b.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : b.text(); };
    o += 46 + nl + x + k;
  }
  return out;
}
const film = url => new Promise(res => {
  const v = document.createElement('video'); v.muted = v.playsInline = true; v.preload = 'auto'; v.src = url;
  v.onloadedmetadata = () => { v.currentTime = Math.min(v.duration * .12 || 0, 8); };
  v.onseeked = () => { let src; try { const c = document.createElement('canvas'); c.width = 640; c.height = 640 * v.videoHeight / v.videoWidth || 360; c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); src = c.toDataURL('image/jpeg', .8); } catch {} res({ src, dur: v.duration, w: v.videoWidth, h: v.videoHeight }); };
  v.onerror = () => res({}); setTimeout(() => res({ dur: v.duration || undefined }), 4000);
});
export async function look(file) {
  const name = file.name || '截图.png', kind = kindOf(name, file.type), x = ext(name), d = { kind, name, size: file.size }; let facts = '';
  try {
    if (kind === 'image') { const src = URL.createObjectURL(file), i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = src; }); d.src = src; d.w = i.naturalWidth; d.h = i.naturalHeight; facts = `${d.w}×${d.h}`; }
    else if (kind === 'video') { const u = URL.createObjectURL(file); Object.assign(d, await film(u)); URL.revokeObjectURL(u); if (d.dur) facts = clock(d.dur); }
    else if (kind === 'pdf' && file.size < 4e7) { const s = new TextDecoder('latin1').decode(await file.arrayBuffer()), n = (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length || Math.max(0, ...[...s.matchAll(/\/Count\s+(\d+)/g)].map(m => +m[1])); if (n) facts = `${n} 页`; }
    else if (x === 'docx') { const z = await unzip(file), n = ((await z['word/document.xml']?.() || '').replace(/<[^>]+>/g, '').match(/[\u4e00-\u9fff]|[A-Za-z0-9]+/g) || []).length; if (n) facts = `约 ${n.toLocaleString()} 字`; }
    else if (x === 'pptx') { const n = Object.keys(await unzip(file)).filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).length; if (n) facts = `${n} 页`; }
    else if (x === 'xlsx') { const n = ((await (await unzip(file))['xl/workbook.xml']?.() || '').match(/<sheet\b/g) || []).length; if (n) facts = `${n} 张工作表`; }
    else if (kind === 'text' || kind === 'code' || has('csv tsv', x)) facts = `${(await file.slice(0, 5e6).text()).split('\n').length.toLocaleString()} 行`;
  } catch {}
  d.label = [has('md markdown', x) ? 'Markdown' : WORD[kind], facts, size(file.size)].filter(Boolean).join(' · ');
  return d;
}

/* ---- 卡片 */
export const thumb = f => shots.get(f.id) || (f.thumb ? `/f/${f.id}/thumb` : f.poster ? `/f/${f.id}/poster` : '');
const up = f => f.p < 1 && !f.rev ? `正在上传 ${Math.round((f.p || 0) * 100)}%` : f.label || '';
export const card = f => `<button class="card" data-act="file" data-f="${f.id}"><span class="ft">${ic(ICON[f.kind] || 'doc')}</span><span><b>${esc(f.name)}</b><small data-up="${f.id}">${esc(up(f))}</small></span></button>`;
export function filmCard(f) {
  const t = thumb(f), title = f.title || (f.link ? f.name : f.name), sub = f.link ? [f.host, f.author].filter(Boolean).join(' · ') : up(f);
  return t ? `<button class="film" data-act="file" data-f="${f.id}"><span class="th" style="background-image:url('${esc(t)}')">${ic('play')}${f.dur ? `<time>${clock(f.dur)}</time>` : ''}</span><span><b>${esc(title)}</b><small data-up="${f.id}">${esc(sub)}</small></span></button>`
    : `<button class="card" data-act="file" data-f="${f.id}"><span class="ft">${ic('play')}</span><span><b>${esc(title)}</b><small data-up="${f.id}">${esc(f.state === 'reading' ? '正在认这个视频' : ['视频', f.dur && clock(f.dur), sub].filter(Boolean).join(' · '))}</small></span></button>`;
}
export const file = id => S.files.get(id);
