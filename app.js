'use strict';
const $ = id => document.getElementById(id);
const HOST = 'https://cyberjapandata.gsi.go.jp/xyz/';
const MAX_NATIVE = { std: 18, seamlessphoto: 18, lakedata: 18, lake1: 17, lakedepth: 14, ccm1: 16, ccm2: 16, ort_old10: 17, gazo1: 17 };
const tileUrl = (l, z, x, y) => `${HOST}${l}/${z}/${x}/${y}.${l === 'seamlessphoto' || l === 'gazo1' ? 'jpg' : 'png'}`;

/* ---------- 端末内の保存領域 ---------- */
const dbp = new Promise((ok, ng) => {
  const r = indexedDB.open('lakemap', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('tiles');
    for (const s of ['points', 'tracks', 'areas']) r.result.createObjectStore(s, { keyPath: 'id' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ng(r.error);
});
async function store(name, mode, fn) {
  const t = (await dbp).transaction(name, mode), q = fn(t.objectStore(name));
  return new Promise((ok, ng) => {
    t.oncomplete = () => ok(q && q.result);
    t.onabort = t.onerror = () => ng(t.error || new Error('保存に失敗しました'));
  });
}
const dbAll = n => store(n, 'readonly', s => s.getAll());
const dbPut = (n, v) => store(n, 'readwrite', s => s.put(v));
const dbDel = (n, k) => store(n, 'readwrite', s => s.delete(k));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pref = (k, v) => {
  try {
    if (v === undefined) return JSON.parse(localStorage.getItem(k));
    localStorage.setItem(k, JSON.stringify(v));
  } catch { return null; }
};

let toastTimer;
function toast(m) {
  $('toast').textContent = m;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4000);
}

/* ---------- タイル取得: 端末内 → 通信。null は「データなし(404)」、通信不可は例外 ---------- */
async function fetchTile(url, signal = AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined) {
  const r = await fetch(url, { signal });
  if (r.status === 404) return null;
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { http: true });
  return r.arrayBuffer();
}
const recent = new Map(); // 最近使ったタイル。ズームで行き来しても読み直さない（「データなし」も覚える）
function remember(url, b) {
  recent.delete(url);
  recent.set(url, b);
  if (recent.size > 400) recent.delete(recent.keys().next().value);
  return b;
}
// 端末にあるタイルの一覧。ないものを探しに行かずに済ませる。読み終わるまでは null
let have = null;
const haveReady = store('tiles', 'readonly', s => s.getAllKeys()).then(k => { have = new Set(k); }).catch(() => {});
// 1枚ずつ別に読む。まとめて頼むと、Safari では結果が順番待ちになって遅い
const readTile = url => store('tiles', 'readonly', s => s.get(url)).then(h => h ? h.b : undefined, () => undefined);
async function localTile(url) { // 端末の中だけを探す。undefined=ない
  if (recent.has(url)) return remember(url, recent.get(url));
  if (have && !have.has(url)) return undefined;
  const b = await readTile(url);
  return b === undefined ? b : remember(url, b);
}
/* 電波がないか弱い時は、1枚ごとに長く待たない。続けて失敗したらしばらく通信をやめ、端末の地図だけで描く。
   間を置いて1枚だけ試し、つながったら描き直す */
const net = { bad: 0, until: 0, pause: 20e3, ctl: new AbortController(), missed: '', timer: 0 };
const online = () => navigator.onLine && Date.now() >= net.until;
function netDown() {
  net.until = Date.now() + net.pause;
  net.ctl.abort();
  net.ctl = new AbortController();
  clearTimeout(net.timer);
  net.timer = setTimeout(netProbe, net.pause + 100);
  net.pause = Math.min(120e3, net.pause * 1.5);
}
async function netProbe() {
  if (document.hidden || !navigator.onLine || !net.missed) return;
  net.until = 0;
  try { await viewFetch(net.missed); redrawAll(); } catch { if (online()) netDown(); }
}
async function viewFetch(url) {
  if (!online()) { net.missed = url; throw new Error('圏外'); }
  const a = new AbortController(), group = net.ctl.signal, stop = () => a.abort(), t = setTimeout(stop, net.bad ? 5000 : 8000);
  group.addEventListener('abort', stop);
  try {
    const b = await fetchTile(url, a.signal);
    net.bad = 0; net.pause = 20e3;
    return b;
  } catch (e) {
    if (e.http) { net.bad = 0; throw e; }
    net.missed = url;
    if (!group.aborted && ++net.bad >= 3) netDown();
    throw e;
  } finally { clearTimeout(t); group.removeEventListener('abort', stop); }
}
const loading = new Map();
async function getTile(url) {
  const b = await localTile(url);
  if (b !== undefined) return b;
  if (!loading.has(url)) loading.set(url, viewFetch(url).then(r => { keepSeen(url, r); return remember(url, r); }).finally(() => loading.delete(url)));
  return loading.get(url);
}
/* 一度見た地図は端末に残し、圏外でも出せるようにする。起動ごとに 'seen:時刻' に一覧を置き、
   合計が多くなったら古い回の分から消す（「地図を保存」で保存した範囲の分は消さない） */
const SEEN_MAX = 4000, seenKey = 'seen:' + Date.now(), seen = [];
let seenNew = [], seenTimer = 0;
function keepSeen(url, b) {
  if (!url.startsWith('http') && !url.includes('sea/')) return;
  seenNew.push([url, b]);
  clearTimeout(seenTimer);
  seenTimer = setTimeout(saveSeen, seenNew.length > 80 ? 0 : 3000);
}
async function saveSeen() {
  const list = seenNew;
  seenNew = [];
  if (!list.length) return;
  seen.push(...list.map(x => x[0]));
  try {
    await store('tiles', 'readwrite', s => { for (const [u, b] of list) s.put({ b }, u); s.put(seen, seenKey); });
    if (have) for (const [u] of list) have.add(u);
  } catch { /* 空き容量がない時は残さない */ }
}
async function trimSeen() {
  const keys = have ? [...have].filter(k => k.startsWith('seen:')).sort().reverse() : [];
  let n = 0;
  if (job || !keys.length) return;
  const live = new Set((await dbAll('areas')).flatMap(a => a.urls));
  for (const k of keys) {
    const list = await store('tiles', 'readonly', s => s.get(k)) || [];
    if ((n += list.length) <= SEEN_MAX) { list.forEach(u => live.add(u)); continue; }
    const gone = list.filter(u => !live.has(u));
    await store('tiles', 'readwrite', s => { gone.forEach(u => s.delete(u)); s.delete(k); });
    for (const u of [...gone, k]) have.delete(u);
  }
}
/* 日本全体の粗い地図（縮尺5〜7、約3MB）。保存していない所でも真っ白にしないため、電波のある時に一度だけ取得する */
async function loadOverview() {
  await haveReady;
  if (!have || job || !online()) return;
  const need = [];
  for (let z = 5; z <= 7; z++) for (const t of tilesIn({ n: 45.9, s: 24, w: 123, e: 146 }, z)) { const u = tileUrl('std', z, ...t); if (!have.has(u)) need.push(u); }
  const keep = async list => { // 途中で閉じても無駄にならないよう、少しずつ残す
    await store('tiles', 'readwrite', s => { for (const [u, b] of list) s.put({ b }, u); });
    for (const [u] of list) have.add(u);
  };
  let got = [];
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (need.length && online() && !job) {
      const u = need.shift();
      try { got.push([u, await viewFetch(u)]); } catch { continue; } // 取れなかった分は次の起動で続ける
      if (got.length >= 16) { const list = got; got = []; await keep(list); }
    }
  }));
  if (got.length) await keep(got);
}
const toBitmap = buf => createImageBitmap(new Blob([buf]), { colorSpaceConversion: 'none' })
  .catch(() => createImageBitmap(new Blob([buf])));
function tileCanvas(layer, c, done, size = 256) {
  const cv = L.DomUtil.create('canvas');
  cv.width = cv.height = size;
  let shown = false;
  const show = e => { if (!shown) { shown = true; done(e, cv); } };
  layer.paint(cv, c, () => show(null)).then(() => show(null), show);
  return cv;
}

// 保存していない細かい縮尺は、粗い縮尺のタイルを拡大して埋める
async function drawTile(ctx, name, c, zmin = 5, early) {
  let rough = false;
  const put = async (buf, up) => {
    const bm = await toBitmap(buf), n = 2 ** up, s = 256 / n;
    if (rough) ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bm, (c.x % n) * s, (c.y % n) * s, s, s, 0, 0, 256, 256);
    bm.close();
  };
  const top = Math.max(0, c.z - MAX_NATIVE[name]), url = up => tileUrl(name, c.z - up, c.x >> up, c.y >> up);
  let buf = await localTile(url(top));
  if (buf === undefined) { // 端末にある粗い地図を先に出し、電波があれば細かい地図に差し替える
    for (let up = top + 1; up <= 12 && c.z - up >= zmin; up++) {
      const b = await localTile(url(up));
      if (b === undefined) continue;
      if (b) { await put(b, up); rough = true; if (early) early(); }
      break;
    }
    try { buf = await getTile(url(top)); } catch { return; }
  }
  if (buf) return put(buf, top);
  // データのない縮尺では、ひとつずつ粗い縮尺を試す
  if (name === 'std' || name === 'seamlessphoto') for (let up = top + 1; up <= top + 7 && c.z - up >= zmin; up++) { const b = await getTile(url(up)).catch(() => null); if (b) return put(b, up); }
  if (rough) ctx.clearRect(0, 0, 256, 256);
}
// 通信を待つ間の仮の絵。端末にある一番細かい地形図を出す
async function roughMap(cv, c) {
  for (let up = Math.max(0, c.z - MAX_NATIVE.std); c.z - up >= 5; up++) {
    const b = await localTile(tileUrl('std', c.z - up, c.x >> up, c.y >> up));
    if (!b) continue;
    const bm = await toBitmap(b), n = 2 ** up, s = 256 / n;
    cv.getContext('2d').drawImage(bm, (c.x % n) * s, (c.y % n) * s, s, s, 0, 0, cv.width, cv.width);
    bm.close();
    return true;
  }
  return false;
}
const TileLayer = L.GridLayer.extend({
  initialize(name, o) { this.name = name; L.GridLayer.prototype.initialize.call(this, o); },
  createTile(c, done) { return tileCanvas(this, c, done); },
  async paint(cv, c, early) {
    if (this.options.near && !this.options.near(c)) { cv.width = cv.height = 1; return; }
    return drawTile(cv.getContext('2d'), this.name, c, 5, early);
  }
});
// 使い終わった絵の領域をすぐ返す。iPhone・iPad は絵に使える量に上限があり、超えると描かれない所が出る
L.GridLayer.addInitHook(function () { this.on('tileunload', e => { if (e.tile.tagName === 'CANVAS') e.tile.width = e.tile.height = 0; }); });
L.GridLayer.mergeOptions({ updateWhenZooming: false }); // 指で拡大している途中の縮尺は読み込まない

/* ---------- 水深（湖水深タイル: 縮尺14、RGB値から 0.01m 単位で復元） ---------- */
const depthCache = new Map();
async function loadDepth(x, y) {
  const buf = await getTile(tileUrl('lakedepth', 14, x, y));
  if (!buf) return null;
  const bm = await toBitmap(buf), cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0);
  bm.close();
  const d = g.getImageData(0, 0, 256, 256).data, out = new Float32Array(65536);
  for (let i = 0, j = 0; i < 65536; i++, j += 4) {
    const v = d[j] * 65536 + d[j + 1] * 256 + d[j + 2];
    out[i] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) / 100;
  }
  return out;
}
function depthGrid(x, y) {
  const k = x + '/' + y;
  let p = depthCache.get(k);
  if (p) depthCache.delete(k);
  else { p = loadDepth(x, y); p.catch(() => depthCache.delete(k)); }
  depthCache.set(k, p); // 最近使ったものを後ろへ
  if (depthCache.size > 60) depthCache.delete(depthCache.keys().next().value);
  return p;
}
async function depthAt(ll) { // 数値 / NaN=データなし / 例外=未保存かつ圏外
  const p = L.CRS.EPSG3857.latLngToPoint(ll, 14), x = Math.floor(p.x / 256), y = Math.floor(p.y / 256);
  const g = await depthGrid(x, y);
  return g ? g[Math.floor(p.y - y * 256) * 256 + Math.floor(p.x - x * 256)] : NaN;
}
// {d, coarse} / null=水深データなし / 例外=未保存かつ圏外
async function sounding(ll) {
  let err = null;
  try { const d = await depthAt(ll); if (d === d) return { d: +d.toFixed(1), coarse: false }; } catch (e) { err = e; }
  const s = await seaDepthAt(ll);
  if (s === s) return { d: s, coarse: true };
  if (err) throw err;
  return null;
}
const depthText = p => p.depth ? `${p.coarse ? '約 ' : ''}${p.depth} m` : '';
function sample(g, fx, fy) {
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1), a = fx - x0, b = fy - y0;
  const v = (g[y0 * 256 + x0] * (1 - a) + g[y0 * 256 + x1] * a) * (1 - b) + (g[y1 * 256 + x0] * (1 - a) + g[y1 * 256 + x1] * a) * b;
  return v === v ? v : g[Math.round(fy) * 256 + Math.round(fx)];
}
const clamp = v => Math.min(255, Math.max(0, v));
const BandLayer = L.GridLayer.extend({
  createTile(c, done) { return tileCanvas(this, c, done); },
  async paint(cv, c) {
    const ctx = cv.getContext('2d'), { lo, hi } = this.options;
    // 水深タイル(tx,ty)の (sx,sy) から一辺 sn を、キャンバスの (dx,dy) 一辺 dn に描く
    const draw = async (tx, ty, sx, sy, sn, dx, dy, dn) => {
      const g = await depthGrid(tx, ty).catch(() => null);
      if (!g) return;
      const im = ctx.getImageData(dx, dy, dn, dn);
      for (let j = 0, o = 0; j < dn; j++) for (let i = 0; i < dn; i++, o += 4) {
        const v = sample(g, clamp(sx + (i + .5) * sn / dn - .5), clamp(sy + (j + .5) * sn / dn - .5));
        if (v >= lo && v <= hi) im.data.set([255, 106, 19, 150], o);
      }
      ctx.putImageData(im, dx, dy);
    };
    const n0 = 64, lattice = await seaLattice(c, n0).catch(() => null);
    if (lattice) {
      const sea = lattice.v;
      const im = ctx.createImageData(256, 256), w = n0 + 1;
      for (let y = 0, o = 0; y < 256; y++) for (let x = 0; x < 256; x++, o += 4) {
        const fx = (x + .5) / 4, fy = (y + .5) / 4, i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, k = j * w + i;
        const v = (sea[k] * (1 - a) + sea[k + 1] * a) * (1 - b) + (sea[k + w] * (1 - a) + sea[k + w + 1] * a) * b;
        if (v > 1 && v >= lo && v <= hi) im.data.set([255, 106, 19, 120], o);
      }
      ctx.putImageData(im, 0, 0);
    }
    if (c.z < 12) return; // 湖の水深は縮尺12から
    if (c.z >= 14) {
      const up = c.z - 14, n = 2 ** up, s = 256 / n;
      return draw(c.x >> up, c.y >> up, (c.x % n) * s, (c.y % n) * s, s, 0, 0, 256);
    }
    const n = 2 ** (14 - c.z), s = 256 / n, jobs = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) jobs.push(draw(c.x * n + i, c.y * n + j, 0, 0, 256, i * s, j * s, s));
    await Promise.all(jobs);
  }
});

/* ---------- 地図 ---------- */
// 国土地理院の湖沼図がないダム湖。[..., 最大水深なし, 湖に沈む前の写真]
const DAMS = [
  ['相模湖', '神奈川', 35.612, 139.180, 14, 'lakedata', '', ''],
  ['津久井湖', '神奈川', 35.590, 139.265, 14, 'lakedata', '', '1960年代'],
  ['亀山湖', '千葉', 35.229, 140.090, 14, 'lakedata', '', '1960年代・1970年代']
];
LAKES.push(...DAMS);
const OLD = ['ort_old10', 'gazo1'], OLD_MIN = 10; // 昔の空中写真（1961〜69年、1974〜78年）
const view = pref('view') || { lat: 35.2075, lng: 139.0015, z: 13 };
const map = L.map('map', { zoomControl: false, minZoom: 5, maxZoom: 19 }).setView([view.lat, view.lng], view.z);
map.attributionControl.setPrefix(false).addAttribution('出典: <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院 地理院タイル</a>');
for (const [n, z] of [['old', 230], ['ccm', 240], ['sea', 245], ['lake', 250], ['mine', 255], ['band', 260], ['label', 270]]) map.createPane(n).style.zIndex = z;
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

const opt = Object.assign({ base: 'road', old: '', oldOpacity: .75, img: true, imgOpacity: .7, lakeOpacity: .85, sea: true, ccm: true, bandOn: false, bandMin: 5, bandMax: 10 }, pref('opt'));
if (!opt.roadSeen) { // 道路地図を加えた版の初回だけ、地形図から切り替える
  opt.roadSeen = true;
  if (opt.base === 'std') opt.base = 'road';
  pref('opt', opt);
}
let baseLayer, roadLabels, oldLayer, lakeLayer, bandLayer, seaLayer, ccmLayer, outline, kind;
function setSea() {
  for (const l of [seaLayer, ccmLayer]) if (l) l.remove();
  seaLayer = opt.sea ? new SeaLayer({ pane: 'sea', minZoom: 8, maxZoom: 19, attribution: 'GEBCO, 内閣府' }).addTo(map) : null;
  ccmLayer = opt.ccm ? new CcmLayer({ pane: 'ccm', minZoom: CCM_MIN, maxZoom: 19, opacity: opt.lakeOpacity }).addTo(map) : null;
  setOutline();
}
function setOutline() {
  const on = opt.ccm && !wxMode() && map.getZoom() >= 8 && map.getZoom() < CCM_MIN;
  if (on && !outline) outline = covOutline().addTo(map);
  if (!on && outline) { outline.remove(); outline = null; }
}
function setBase() {
  for (const l of [baseLayer, roadLabels]) if (l) l.remove();
  const wx = wxMode(), road = wx || opt.base === 'road';
  baseLayer = (wx ? new WxBase({ maxZoom: 19, keepBuffer: 1 }) : road ? new RoadLayer({ maxZoom: 19, keepBuffer: 1 }) : new TileLayer(opt.base, { maxZoom: 19 })).addTo(map);
  roadLabels = road ? new RoadLabels().addTo(map) : null;
}
function setOld() {
  if (oldLayer) oldLayer.remove();
  oldLayer = OLD.includes(opt.old) ? new TileLayer(opt.old, { pane: 'old', minZoom: OLD_MIN, maxZoom: 19, opacity: opt.oldOpacity }).addTo(map) : null;
}
const nearestLake = c => LAKES.reduce((a, l) => { const d = c.distanceTo([l[2], l[3]]); return d < a.d ? { d, l } : a; }, { d: Infinity }).l;
const LAKE_REACH = { 12: 35000, 13: 15000, 14: 8000, 15: 5000, 16: 3000 }; // 湖の大きさの目安(m)
const nearLake = c => { // 湖から離れた場所では、湖沼図を問い合わせない
  const ll = L.CRS.EPSG3857.pointToLatLng(L.point((c.x + .5) * 256, (c.y + .5) * 256), c.z), half = 4e7 / 2 ** c.z;
  return LAKES.some(l => Math.abs(l[2] - ll.lat) < 1 && ll.distanceTo([l[2], l[3]]) < LAKE_REACH[l[4]] + half);
};
function setLake() {
  const c = map.getCenter(), l = nearestLake(c), sel = LAKES[$('lake').value];
  if (c.distanceTo([l[2], l[3]]) < LAKE_REACH[l[4]]) {
    // 同じ座標で登録された湖（大沼・小沼）は、選んだ方の表示を保つ
    if (!sel || sel[2] !== l[2] || sel[3] !== l[3]) $('lake').value = LAKES.indexOf(l);
  } else {
    const d = SEAS.map(s => c.distanceTo([s[1], s[2]])), i = d.indexOf(Math.min(...d));
    $('lake').value = d[i] < 45000 ? 's' + i : '';
  }
  $('bandNote').textContent = ownDepthAt(c) > 0 ? '水深は、取り込んだファイルのおおよその値です。この湖では色分けは使えません。' : DAMS.includes(LAKES[$('lake').value]) ? 'この湖には水深データがないため、色分けと水深表示は使えません。'
    : l[5] === 'lake1' ? '近くの湖には水深の数値データがないため、湖での色分けと水深表示は使えません。湖沼図の等深線をご覧ください。'
    : '湖は、地図をある程度拡大すると表示されます。海の色分けは大まかな目安です。';
  if (kind === l[5]) return;
  kind = l[5];
  if (lakeLayer) lakeLayer.remove();
  map.getPane('lake').classList.toggle('lake1', kind === 'lake1'); // 古い湖沼図は白地なので下の地図に掛け合わせる
  lakeLayer = new TileLayer(kind, { near: nearLake, pane: 'lake', minZoom: 11, maxZoom: 19, opacity: opt.lakeOpacity }).addTo(map);
}
function setBand() {
  if (bandLayer) bandLayer.remove();
  bandLayer = null;
  const lo = Math.min(opt.bandMin, opt.bandMax), hi = Math.max(opt.bandMin, opt.bandMax);
  if (opt.bandOn) bandLayer = new BandLayer({ pane: 'band', minZoom: 8, maxZoom: 19, lo, hi }).addTo(map);
}
const groups = {};
$('lake').append(new Option('湖・海を選ぶ', ''));
LAKES.forEach((l, i) => {
  groups[l[1]] ||= Object.assign(document.createElement('optgroup'), { label: l[1] });
  groups[l[1]].append(new Option(l[0] + (l[6] ? `（最大 ${l[6].replace(/[()]/g, '')}m）` : '（水深データなし）'), i));
});
const seaGroup = Object.assign(document.createElement('optgroup'), { label: '海' });
SEAS.forEach((s, i) => seaGroup.append(new Option(s[0], 's' + i)));
$('lake').append(seaGroup, ...Object.values(groups));
$('lake').onchange = e => {
  const v = e.target.value, s = v[0] === 's' && SEAS[v.slice(1)], l = LAKES[v], small = innerWidth < 700 ? 1 : 0;
  if (!s && !l) return;
  setFollow(false);
  if (s) map.setView([s[1], s[2]], s[3] - small, { animate: false });
  else map.setView([l[2], l[3]], Math.max(11, l[4] - small), { animate: false });
  if (l && DAMS.includes(l) && l[7] && !opt.old) toast(`「表示」→「昔の空中写真」で、湖に沈む前の様子（${l[7]}）を重ねられます`);
};
$('zin').onclick = () => map.zoomIn();
$('zout').onclick = () => map.zoomOut();

/* ---------- 計器 ---------- */
let pos = null, follow = false, depthSeq = 0;
async function showDepth() {
  const n = ++depthSeq, live = follow && pos;
  const ll = live ? pos.ll : map.getCenter(), own = ownDepthAt(ll);
  let t;
  if (own === own) t = `約${own.toFixed(1)} m`;
  else try { const s = await sounding(ll); t = !s ? '--' : s.coarse ? `約${s.d} m` : s.d.toFixed(1) + ' m'; } catch { t = '未保存'; }
  if (n !== depthSeq) return;
  $('depthLabel').textContent = live ? '現在地の水深' : '中心の水深';
  $('depth').textContent = t;
  $('depth').style.fontSize = t.length > 6 ? '25px' : '';
}
const DIR = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'];
const dirName = d => DIR[Math.round(d / 22.5) % 16];
const fmtDist = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km';
function bearing(a, b) {
  const r = Math.PI / 180, dl = (b.lng - a.lng) * r, p = a.lat * r, q = b.lat * r;
  return (Math.atan2(Math.sin(dl) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(dl)) / r + 360) % 360;
}

/* ---------- GPS ---------- */
let watch = null, me, ring, courseRef = null, course = null, compass = null, lock = null, firstFix = false;
const ARROW = '<svg viewBox="0 0 44 44"><path d="M22 4 35 38 22 31 9 38Z" fill="#ff6a13" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>';
const DOT = '<svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="11" fill="#ff6a13" stroke="#fff" stroke-width="4"/></svg>';
function setFollow(v) {
  follow = v;
  $('gps').setAttribute('aria-pressed', v);
  $('cross').hidden = !!(v && pos);
  if (v && pos) map.setView(pos.ll, firstFix ? Math.max(map.getZoom(), 15) : map.getZoom(), { animate: false });
  showDepth();
}
async function keepAwake() {
  if (watch === null || document.hidden || lock || !navigator.wakeLock) return;
  try { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; } catch { lock = null; }
}
function startGps() {
  if (watch !== null) return;
  if (!navigator.geolocation) return toast('この端末では位置情報を使えません');
  const D = window.DeviceOrientationEvent;
  if (D && D.requestPermission) D.requestPermission().then(r => { if (r === 'granted') addEventListener('deviceorientation', onCompass); }).catch(() => {});
  watch = navigator.geolocation.watchPosition(onPos, e => {
    if (e.code !== 1) { $('acc').textContent = '受信待ち'; return; }
    navigator.geolocation.clearWatch(watch);
    watch = null;
    stopRec();
    setFollow(false);
    toast('位置情報が許可されていません。端末の「設定」→「プライバシーとセキュリティ」→「位置情報サービス」で許可してください。');
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  firstFix = true;
  toast('GPSを受信しています');
  keepAwake();
}
function onCompass(e) {
  if (!(e.webkitCompassHeading >= 0)) return;
  compass = (e.webkitCompassHeading + ((screen.orientation && screen.orientation.angle) || 0)) % 360;
  turn();
}
function turn() {
  if (!me) return;
  const h = pos.speed > .8 && course !== null ? course : compass ?? course, el = me.getElement().firstChild, k = h === null ? 'dot' : 'arrow';
  if (el.dataset.k !== k) { el.innerHTML = h === null ? DOT : ARROW; el.dataset.k = k; }
  if (h !== null) el.firstChild.style.transform = `rotate(${h}deg)`;
}
function onPos(p) {
  const c = p.coords, ll = L.latLng(c.latitude, c.longitude);
  if (c.heading !== null && c.heading >= 0 && c.speed > .5) { course = c.heading; courseRef = ll; }
  else if (!courseRef) courseRef = ll;
  else if (courseRef.distanceTo(ll) > Math.max(8, c.accuracy)) { course = bearing(courseRef, ll); courseRef = ll; }
  pos = { ll, acc: c.accuracy, speed: c.speed !== null && c.speed >= 0 ? c.speed : null, t: p.timestamp };
  if (!me) {
    ring = L.circle(ll, { radius: c.accuracy, color: '#ff6a13', weight: 1, fillOpacity: .1, interactive: false }).addTo(map);
    me = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [44, 44] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  }
  me.setLatLng(ll);
  ring.setLatLng(ll).setRadius(c.accuracy);
  turn();
  $('speed').textContent = pos.speed === null ? '--' : (pos.speed * 3.6).toFixed(1);
  $('course').textContent = course === null ? '--' : dirName(course);
  $('acc').textContent = '±' + Math.round(c.accuracy) + 'm';
  if (follow) { setFollow(true); firstFix = false; }
  record();
  showTarget();
}
$('gps').onclick = () => { startGps(); setFollow(!(follow && pos)); };
map.on('dragstart', () => { if (follow) setFollow(false); });
setInterval(() => {
  if (pos && Date.now() - pos.t > 20000) { $('acc').textContent = '途絶'; $('speed').textContent = '--'; }
}, 5000);
document.addEventListener('visibilitychange', keepAwake);

/* ---------- 航跡 ---------- */
let track = null, trackLine = null;
const shown = new Map();
const segs = t => t.segs.map(s => s.map(p => [p[0], p[1]]));
const gap = (a, b) => map.distance([a[0], a[1]], [b[0], b[1]]);
const trackLen = t => t.segs.reduce((a, s) => a + s.reduce((d, p, i) => i ? d + gap(s[i - 1], p) : 0, 0), 0);
function record() {
  if (!track || !pos || pos.acc > 50) return;
  const pt = [+pos.ll.lat.toFixed(6), +pos.ll.lng.toFixed(6), pos.t];
  let s = track.segs[track.segs.length - 1];
  const last = s && s[s.length - 1];
  if (last && gap(last, pt) < 5) return;
  // 画面を消すなどして途切れた区間は線でつながない
  if (!last || (pt[2] - last[2] > 60000 && gap(last, pt) > 100)) track.segs.push(s = []);
  s.push(pt);
  trackLine.setLatLngs(segs(track));
  dbPut('tracks', track).catch(() => toast('航跡を保存できません。端末の空き容量を確認してください。'));
}
function stopRec() {
  if (!track) return;
  if (track.segs.length) toast('航跡を保存しました');
  else { trackLine.remove(); shown.delete(track.id); }
  track = trackLine = null;
  $('rec').setAttribute('aria-pressed', false);
}
$('rec').onclick = () => {
  if (track) return stopRec();
  startGps();
  if (watch === null) return;
  track = { id: uid(), name: new Date().toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }), segs: [] };
  trackLine = L.polyline([], { color: '#c2185b', weight: 4 }).addTo(map);
  shown.set(track.id, trackLine);
  $('rec').setAttribute('aria-pressed', true);
  toast('航跡の記録を始めました。画面は点けたままにしてください。');
};

/* ---------- ポイント ---------- */
let points = [], editing = null, target = null, targetLine = null;
const pins = L.layerGroup().addTo(map);
async function loadPoints() {
  points = (await dbAll('points')).filter(p => !p.del);
  pins.clearLayers();
  for (const p of points) {
    const label = document.createElement('span');
    label.textContent = p.name;
    L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: '<div class="pin"></div>', iconSize: [22, 22], iconAnchor: [11, 26] }), alt: p.name })
      .bindTooltip(label, { permanent: true, direction: 'right', offset: [12, -14], className: 'pinlabel' })
      .on('click', () => openEdit(p)).addTo(pins);
  }
  if (target) target = points.find(p => p.id === target.id) || null;
  showTarget();
}
function showTarget() {
  $('target').hidden = !target;
  if (targetLine) { targetLine.remove(); targetLine = null; }
  if (!target) return;
  if (!pos) { $('targetText').textContent = `${target.name}：GPS受信待ち`; return; }
  const to = L.latLng(target.lat, target.lng), d = pos.ll.distanceTo(to), b = bearing(pos.ll, to);
  const min = pos.speed > .5 ? `・約${Math.max(1, Math.round(d / pos.speed / 60))}分` : '';
  $('targetText').textContent = `${target.name}：${fmtDist(d)} ${dirName(b)}（${Math.round(b)}°）${min}`;
  targetLine = L.polyline([pos.ll, to], { color: '#ff6a13', weight: 3, dashArray: '8 8', interactive: false }).addTo(map);
}
$('targetOff').onclick = () => { target = null; showTarget(); };
function openEdit(p) {
  editing = p;
  const isNew = !p.id, where = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`, deep = p.depth ? `　水深 ${depthText(p)}` : '';
  $('editTitle').textContent = isNew ? 'ポイントを登録' : 'ポイント';
  $('pName').value = p.name;
  $('pNote').value = p.note || '';
  $('pPos').textContent = (isNew ? p.from + '　' : '') + where + deep;
  $('pGo').hidden = $('pDel').hidden = isNew;
  $('points').close();
  $('edit').showModal();
}
$('add').onclick = async () => {
  const live = follow && pos, ll = live ? pos.ll : map.getCenter(), s = await sounding(ll).catch(() => null);
  openEdit({
    name: `ポイント${points.length + 1}`, note: '', lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6),
    depth: s && s.d, coarse: !!s && s.coarse, t: Date.now(), from: live ? '現在地' : '画面中央の十字の位置'
  });
};
$('editForm').onsubmit = async e => {
  e.preventDefault();
  const { from, ...p } = editing;
  Object.assign(p, { id: p.id || uid(), name: $('pName').value.trim() || 'ポイント', note: $('pNote').value });
  try { await putPoint(p, !editing.id); } catch { return alert('保存できませんでした。端末の空き容量を確認してください。'); }
  $('edit').close();
  await loadPoints();
  toast('ポイントを保存しました');
};
$('pGo').onclick = () => { target = editing; $('edit').close(); startGps(); showTarget(); };
$('pDel').onclick = async () => {
  if (!confirm(`「${editing.name}」を削除しますか？`)) return;
  await dropPoint(editing);
  $('edit').close();
  loadPoints();
};
function item(title, sub, ...btns) {
  const li = document.createElement('li'), d = document.createElement('div'), s = document.createElement('small');
  d.textContent = title;
  s.textContent = sub;
  d.append(s);
  li.append(d);
  for (const [t, f, c] of btns) {
    const b = document.createElement('button');
    b.textContent = t;
    b.onclick = f;
    if (c) b.className = c;
    li.append(b);
  }
  return li;
}
const empty = t => Object.assign(document.createElement('li'), { className: 'empty', textContent: t });
function toggleTrack(t) {
  if (track && track.id === t.id) return alert('記録中の航跡です');
  if (shown.has(t.id)) { shown.get(t.id).remove(); shown.delete(t.id); return listPoints(); }
  const l = L.polyline(segs(t), { color: '#c2185b', weight: 4 }).addTo(map);
  shown.set(t.id, l);
  setFollow(false);
  $('points').close();
  map.fitBounds(l.getBounds(), { maxZoom: 16 });
}
async function removeTrack(t) {
  if (track && track.id === t.id) return alert('記録を止めてから削除してください');
  if (!confirm(`航跡「${t.name}」を削除しますか？`)) return;
  if (shown.has(t.id)) shown.get(t.id).remove();
  shown.delete(t.id);
  await dbDel('tracks', t.id);
  listPoints();
}
async function listPoints() {
  const here = pos ? pos.ll : map.getCenter(), dist = p => here.distanceTo([p.lat, p.lng]);
  $('pointList').replaceChildren(...[...points].sort((a, b) => dist(a) - dist(b)).map(p =>
    item(p.name, `${pos ? '現在地' : '画面中央'}から ${fmtDist(dist(p))}${p.depth ? `・水深 ${depthText(p)}` : ''}${!sync ? '' : p.sp !== sync.sp ? '・この端末だけ' : p.dirty ? '・未送信' : ''}`,
      ['地図', () => { setFollow(false); $('points').close(); map.setView([p.lat, p.lng], Math.max(15, map.getZoom())); }],
      ['開く', () => openEdit(p)])));
  if (!points.length) $('pointList').append(empty('まだありません。地図の「登録」で追加できます。'));
  const ts = (await dbAll('tracks')).reverse();
  $('trackList').replaceChildren(...ts.map(t =>
    item(t.name, fmtDist(trackLen(t)) + (track && track.id === t.id ? '・記録中' : ''),
      [shown.has(t.id) ? '隠す' : '表示', () => toggleTrack(t)], ['削除', () => removeTrack(t), 'danger'])));
  if (!ts.length) $('trackList').append(empty('まだありません。地図の「航跡」で記録します。'));
}

/* ---------- GPX ---------- */
const esc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[<>&"]/g, c => `&#${c.charCodeAt(0)};`);
function toGpx(ps, ts) {
  const time = t => t ? `<time>${new Date(t).toISOString()}</time>` : '';
  const seg = s => `<trkseg>${s.map(q => `<trkpt lat="${q[0]}" lon="${q[1]}">${time(q[2])}</trkpt>`).join('')}</trkseg>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Lake Fishing Map" xmlns="http://www.topografix.com/GPX/1/1">\n'
    + ps.map(p => `<wpt lat="${p.lat}" lon="${p.lng}">${time(p.t)}<name>${esc(p.name)}</name>${p.note ? `<desc>${esc(p.note)}</desc>` : ''}</wpt>\n`).join('')
    + ts.map(t => `<trk><name>${esc(t.name)}</name>${t.segs.map(seg).join('')}</trk>\n`).join('') + '</gpx>\n';
}
async function fromGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const all = (e, n) => [...e.getElementsByTagNameNS('*', n)];
  if (all(doc, 'parsererror').length || !all(doc, 'gpx').length) throw new Error('GPXファイルとして読めませんでした');
  const txt = (e, n) => { const c = [...e.children].find(k => k.localName === n); return c ? c.textContent.trim() : ''; };
  const at = e => { const a = parseFloat(e.getAttribute('lat')), o = parseFloat(e.getAttribute('lon')); return Math.abs(a) <= 90 && Math.abs(o) <= 180 ? [a, o] : null; };
  const when = e => Date.parse(txt(e, 'time')) || null;
  const same = t => JSON.stringify(segs(t)), known = new Set((await dbAll('tracks')).map(same));
  let np = 0, nt = 0;
  for (const w of all(doc, 'wpt')) {
    const a = at(w), name = txt(w, 'name').slice(0, 60) || 'ポイント';
    if (!a || points.some(p => p.name === name && p.lat === a[0] && p.lng === a[1])) continue;
    const s = await sounding(L.latLng(a)).catch(() => null);
    await putPoint({ id: uid(), name, note: (txt(w, 'desc') || txt(w, 'cmt')).slice(0, 4000), lat: a[0], lng: a[1], depth: s && s.d, coarse: !!s && s.coarse, t: when(w) }, true);
    np++;
  }
  for (const t of all(doc, 'trk')) {
    const s = all(t, 'trkseg').map(g => all(g, 'trkpt').map(q => { const a = at(q); return a && [...a, when(q)]; }).filter(Boolean)).filter(g => g.length);
    if (!s.length || known.has(same({ segs: s }))) continue;
    await dbPut('tracks', { id: uid(), name: txt(t, 'name').slice(0, 60) || '読み込んだ航跡', segs: s });
    nt++;
  }
  return [np, nt];
}
$('gpxOut').onclick = async () => {
  const ts = await dbAll('tracks');
  if (!points.length && !ts.length) return alert('書き出すポイントや航跡がありません');
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const f = new File([toGpx(points, ts)], `lakemap-${day}.gpx`, { type: 'application/gpx+xml' });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare && navigator.canShare({ files: [f] })) {
    try { return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(f);
  a.download = f.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('gpxIn').onclick = () => $('gpxFile').click();
$('gpxFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const [p, t] = await fromGpx(await f.text());
    await loadPoints();
    await listPoints();
    alert(`ポイント${p}件、航跡${t}件を読み込みました`);
  } catch (err) { alert(err.message); }
  e.target.value = '';
};

/* ---------- 地図の保存 ---------- */
let job = null, areas = [], shellOk = false; // shellOk: アプリ本体も端末に保存され、圏外で起動できる
const ZMIN = 8, LIMIT = 12000, FULL = 4000, CCM_LIMIT = 2000; // FULL枚以下の範囲なら、水辺以外の細かい地図も保存する
function tileRange(b, z) {
  const at = (lat, lng) => { const p = L.CRS.EPSG3857.latLngToPoint(L.latLng(lat, lng), z); return [Math.floor(p.x / 256), Math.floor(p.y / 256)]; };
  return [...at(b.n, b.w), ...at(b.s, b.e)];
}
function tilesIn(b, z) {
  const [x0, y0, x1, y1] = tileRange(b, z), out = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y]);
  return out;
}
function upperCount(b, zmax, photo) {
  let n = 0;
  for (let z = ZMIN; z <= zmax; z++) { const [x0, y0, x1, y1] = tileRange(b, z); n += (x1 - x0 + 1) * (y1 - y0 + 1) * (photo ? 2 : 1); }
  return n;
}
// 予報レイヤの下地。縮尺9までは予報に合わせて周囲も含める
const HILL_MAX = 13;
function hillTiles(b, zmax) {
  const out = [], wide = padBox(b);
  for (let z = 5; z <= Math.min(HILL_MAX, zmax); z++) for (const t of tilesIn(z < 10 ? wide : b, z)) out.push(tileUrl('hillshademap', z, ...t));
  for (let z = 5; z <= 8; z++) for (const t of tilesIn(wide, z)) out.push(roadUrl(z, ...t)); // 地名用
  return out;
}
// 縮尺 z の地図タイルに対応する、道路地図のデータ。1枚が地図タイル4枚分
const roadTiles = (list, z) => z - 1 > ROAD_MAX || z - 1 < ROAD_MIN ? [] : [...new Set(list.map(t => `${t[0] >> 1}/${t[1] >> 1}`))].map(k => roadUrl(z - 1, ...k.split('/')));
// 範囲内の海の水深タイル（広域と、東京湾・相模湾の細かいもの）
const seaTiles = b => [SEA_Z, 11, 13].flatMap(z => tilesIn(b, z).filter(t => z === SEA_Z || FINE[z].has(t.join('/'))).map(t => seaUrl(z, ...t)));
// 詳しい沿岸図は1枚が重いので、枚数が収まる縮尺までにする（足りない分は拡大表示で補う）
function ccmPlan(b, zmax) {
  let n = 0, z = CCM_MIN - 1;
  for (let k = CCM_MIN; k <= Math.min(CCM_MAX, zmax); k++) {
    const m = n + tilesIn(b, k).filter(t => inCov(k, ...t)).length;
    if (m > CCM_LIMIT && k > CCM_MIN) break;
    n = m; z = k;
  }
  return { n, z };
}
const LAKE_AREA = { 12: 670, 13: 100, 14: 15, 15: 6, 16: 2 }; // 湖の面積の目安(km2)
// 保存の計画。full: 範囲全体を細かい縮尺まで保存 / false: 細かい縮尺は湖の周辺だけ
function savePlan(b, zmax, photo, old, fc) {
  const all = upperCount(b, zmax, photo), full = all <= FULL;
  if (upperCount(b, 14, photo) > LIMIT) return { over: true };
  const lakeKm = LAKES.reduce((a, l) => a + (l[2] < b.n && l[2] > b.s && l[3] < b.e && l[3] > b.w ? LAKE_AREA[l[4]] : 0), 0);
  const lake = lakeKm * 8 * 4 ** (zmax - 16), ccm = ccmPlan(b, zmax); // 縮尺16のタイルは約0.25km2。粗い縮尺と岸の端数を含めて約8枚/km2
  const n = Math.round((full ? all : upperCount(b, 14, photo) + lake * (photo ? 2 : 1)) + lake + ccm.n + seaTiles(b).length);
  const no = old ? OLD.length * (upperCount(b, full ? zmax : 14) - upperCount(b, OLD_MIN - 1)) : 0;
  const nr = Math.round((full ? upperCount(b, zmax) : upperCount(b, 14) + lake) * .3); // 道路地図のデータ。範囲の端の分を含めて約3割
  const nh = fc ? hillTiles(b, zmax).length : 0;
  return { full, ccmZ: ccm.z, n: n + no + nr + nh, mb: Math.max(1, Math.round((n - ccm.n) * .045 + ccm.n * .1 + no * .055 + nr * .06 + nh * .05)), over: n + no + nr > LIMIT };
}
const viewBox = () => { map.invalidateSize({ animate: false }); const b = map.getBounds(); return { n: b.getNorth(), s: b.getSouth(), w: b.getWest(), e: b.getEast() }; };
function estimate() {
  const box = viewBox(), size = map.getSize();
  if (size.x < 100 || size.y < 100) { // 地図が画面に出ていないと、狭すぎる範囲を保存してしまう
    $('estimate').textContent = '地図の表示が小さすぎます。画面を縦にするか、アプリを開き直してください。';
    $('dl').disabled = true;
    return;
  }
  const p = savePlan(box, +$('zmax').value, $('withPhoto').checked, $('withOld').checked, $('withFc').checked), over = p.over;
  $('estimate').textContent = over ? '範囲が広すぎます。地図を拡大するか、「粗め」を選んでください。'
    : `目安: 約${p.n.toLocaleString()}枚、${p.mb} MB。${p.full ? '' : '範囲が広いため、陸や海の地図は少し粗く保存します。港や釣り場の周りは、拡大してもう一度保存すると細かくなります。'}`;
  $('dl').disabled = over || !!job;
}
// 湖沼図のある場所を粗い縮尺から順にたどり、細かい縮尺は湖の周辺だけを取得する
async function runSave(area) {
  if (job) return;
  const my = job = { stop: false }, urls = new Set();
  let fcBad = '', done = 0, bytes = 0, failed = 0, fatal = null, wl = null, has = null;
  $('dl').disabled = true;
  $('dlStop').hidden = $('bar').hidden = false;
  $('bar').value = 0;
  $('dlMsg').textContent = '保存を始めました。画面を点けたままお待ちください。';
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  try { wl = await navigator.wakeLock.request('screen'); } catch { /* 未対応でも続ける */ }
  const one = async url => { // 戻り値: タイルの中身があるか
    urls.add(url);
    let h = await store('tiles', 'readonly', s => s.get(url));
    for (let i = 0; !h; i++) {
      try {
        h = { b: await fetchTile(url) };
      } catch {
        if (i === 2 || my.stop) { failed++; return false; }
        await new Promise(r => setTimeout(r, 800 * (i + 1)));
        continue;
      }
      try { await store('tiles', 'readwrite', s => s.put(h, url)); if (have) have.add(url); } catch { fatal = '端末の空き容量が足りません'; my.stop = true; failed++; return false; }
    }
    if (h.b) bytes += h.b.byteLength;
    if (++done % 10 === 0) $('dlMsg').textContent = `保存中… ${done.toLocaleString()}枚（${(bytes / 1e6).toFixed(1)} MB）`;
    return !!h.b;
  };
  const pool = async (list, fn) => { // 配信元に負荷をかけないよう同時4件まで
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => { while (i < list.length && !my.stop) await fn(list[i++]); }));
  };
  const { full, ccmZ } = savePlan(area.b, area.zmax, area.photo, area.old);
  try {
    await pool(seaTiles(area.b), one);
    if (area.fc) await pool(hillTiles(area.b, area.zmax), one);
    for (let z = ZMIN; z <= area.zmax && !my.stop; z++) {
      const all = tilesIn(area.b, z), next = new Set(), inLake = t => next.has(t.join('/'));
      if (z >= 11) {
        await pool(all.filter(t => !has || has.has((t[0] >> 1) + '/' + (t[1] >> 1))), async t => { if (await one(tileUrl(area.kind, z, ...t))) next.add(t.join('/')); });
        has = next;
      }
      const land = z <= 14 || full ? all : all.filter(inLake);
      await pool(roadTiles(land, z), one);
      await pool(land, async t => { for (const l of ['std', ...area.photo ? ['seamlessphoto'] : [], ...area.old && z >= OLD_MIN ? OLD : []]) await one(tileUrl(l, z, ...t)); });
      if (z >= CCM_MIN && z <= ccmZ) await pool(all.filter(t => inCov(z, ...t)), async t => { for (const l of ['ccm2', 'ccm1']) await one(tileUrl(l, z, ...t)); });
      if (z === 14 && area.kind === 'lakedata') await pool(full ? all : all.filter(inLake), t => one(tileUrl('lakedepth', 14, ...t)));
      $('bar').value = (z - ZMIN + 1) / (area.zmax - ZMIN + 1);
    }
  } catch { fatal = fatal || '保存中に問題が起きました'; }
  const complete = !my.stop && !failed && !fatal;
  try { await dbPut('areas', { ...area, urls: [...urls], bytes, complete, t: Date.now() }); } catch { fatal = '端末の空き容量が足りません'; }
  if (area.fc && !my.stop && !fatal) try { fcBad = await savePacks([area], t => { $('dlMsg').textContent = t; }, () => my.stop); } catch { fcBad = '予報を保存できませんでした。'; }
  if (wl) wl.release().catch(() => {});
  job = null;
  $('dlStop').hidden = $('bar').hidden = true;
  $('dlMsg').textContent = complete && !fatal ? `保存しました（${(bytes / 1e6).toFixed(1)} MB）。機内モードで開けるか確かめてください。`
    : `${fatal || (my.stop ? '中止しました' : `${failed}枚を取得できませんでした`)}。下の「続きを保存」で再開できます。`;
  if (fcBad) $('dlMsg').textContent += ' ' + fcBad;
  await loadAreas();
  estimate();
  loadOverview().catch(() => {});
}
async function removeArea(a) {
  if (job || packBusy) return alert('保存が終わってから削除してください');
  if (!confirm(`保存した地図「${a.name}」を削除しますか？`)) return;
  const keep = new Set(areas.filter(o => o.id !== a.id).flatMap(o => o.urls));
  await store('tiles', 'readwrite', s => { for (const u of a.urls) if (!keep.has(u)) s.delete(u); s.delete('fc:' + a.id); });
  if (have) for (const u of a.urls) if (!keep.has(u)) { have.delete(u); recent.delete(u); }
  packs = packs.filter(p => p.id !== a.id); drawFc();
  await dbDel('areas', a.id);
  loadAreas();
}
async function loadAreas() {
  areas = await dbAll('areas');
  // 細かい等深線が加わる前に保存した海は、追加の保存を案内する
  const lack = a => !a.complete ? '' : !a.urls.some(u => u.includes('_bvmap/')) ? '道路地図が未保存' : seaTiles(a.b).some(u => u.includes('/sea/1') && !a.urls.includes(u)) ? '細かい等深線が未保存' : '';
  $('areaList').replaceChildren(...areas.map(a =>
    item(a.name, `${(a.bytes / 1e6).toFixed(1)} MB・${lack(a) || (a.complete ? '保存完了' : '途中まで')}${a.photo ? '・写真あり' : ''}${a.old ? '・昔の写真あり' : ''}${packOf(a.id) ? `・予報 ${jst(packOf(a.id).at, { month: 'numeric', day: 'numeric', hour: 'numeric' })}取得` : ''}`,
      lack(a) ? ['追加で保存', () => runSave(a)] : a.complete ? ['地図', () => { setFollow(false); $('offline').close(); map.fitBounds([[a.b.s, a.b.w], [a.b.n, a.b.e]]); }] : ['続きを保存', () => runSave(a)],
      ['削除', () => removeArea(a), 'danger'])));
  if (!areas.length) $('areaList').append(empty('まだありません。'));
  $('fcRow').hidden = !areas.length;
  savedPill();
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(e => { $('usage').textContent = `このアプリの使用容量: 約${(e.usage / 1e6).toFixed(0)} MB`; }).catch(() => {});
  }
}
function savedPill() {
  const c = map.getCenter(), ok = areas.some(a => a.complete && c.lat < a.b.n && c.lat > a.b.s && c.lng > a.b.w && c.lng < a.b.e);
  $('saved').textContent = !ok ? '未保存' : shellOk ? '保存済み' : '要再読込';
  $('saved').classList.toggle('ok', ok && shellOk);
  $('shellWarn').hidden = shellOk;
}
$('dl').onclick = () => {
  if (packBusy) { $('dlMsg').textContent = '予報の更新が終わってから押してください。'; return; }
  if ($('withFc').checked && !opt.wx) $('wxOn').click();
  const v = $('lake').value, c = map.getCenter(), sel = v[0] === 's' ? SEAS[v.slice(1)] : LAKES[v];
  runSave({ id: uid(), name: sel ? sel[0] : `北緯${c.lat.toFixed(2)} 東経${c.lng.toFixed(2)}`, kind, b: viewBox(), zmax: +$('zmax').value, photo: $('withPhoto').checked, old: $('withOld').checked, fc: $('withFc').checked });
};
$('dlStop').onclick = () => { if (job) job.stop = true; };
$('zmax').onchange = $('withPhoto').onchange = $('withOld').onchange = estimate;
$('withFc').onchange = e => { opt.saveFc = e.target.checked; saveOpt(); estimate(); };

/* ---------- 画面 ---------- */
function openSheet(id) {
  if (id === 'points') { listPoints(); runSync(); }
  if (id === 'offline') {
    if (!job) $('withFc').checked = !!opt.wx && opt.saveFc !== false;
    if (!job) $('withOld').checked = !!opt.old || DAMS.some(d => d[7] && d === LAKES[$('lake').value]);
    estimate();
    loadAreas();
  }
  $(id).showModal();
}
document.querySelectorAll('[data-sheet]').forEach(b => { b.onclick = () => openSheet(b.dataset.sheet); });
$('saved').onclick = () => openSheet('offline');
document.querySelectorAll('dialog').forEach(d => {
  const h = document.createElement('div'), b = document.createElement('button');
  h.className = 'head';
  b.textContent = '閉じる';
  b.type = 'button';
  b.onclick = () => d.close();
  h.append(d.querySelector('h2'), b);
  d.prepend(h);
  d.addEventListener('click', e => { // 枠の外を押したら閉じる
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) d.close();
  });
});
const saveOpt = () => pref('opt', opt);
document.querySelectorAll('[name=base]').forEach(r => {
  r.checked = r.value === opt.base;
  r.onchange = () => { opt.base = r.value; saveOpt(); setBase(); };
});
$('lakeOpacity').value = opt.lakeOpacity;
$('lakeOpacity').oninput = e => { opt.lakeOpacity = +e.target.value; lakeLayer.setOpacity(opt.lakeOpacity); if (ccmLayer) ccmLayer.setOpacity(opt.lakeOpacity); saveOpt(); };
document.querySelectorAll('[name=old]').forEach(r => {
  r.checked = r.value === opt.old;
  r.onchange = () => { opt.old = r.value; saveOpt(); setOld(); };
});
$('oldOpacity').value = opt.oldOpacity;
$('oldOpacity').oninput = e => { opt.oldOpacity = +e.target.value; if (oldLayer) oldLayer.setOpacity(opt.oldOpacity); saveOpt(); };
for (const k of ['sea', 'ccm']) { $(k + 'On').checked = opt[k]; $(k + 'On').onchange = e => { opt[k] = e.target.checked; saveOpt(); setSea(); }; }
$('bandOn').checked = opt.bandOn;
$('bandOn').onchange = e => { opt.bandOn = e.target.checked; saveOpt(); setBand(); };
for (const k of ['bandMin', 'bandMax']) {
  $(k).value = opt[k];
  $(k).onchange = e => {
    const v = parseFloat(e.target.value);
    if (v >= 0) { opt[k] = v; saveOpt(); setBand(); } else e.target.value = opt[k];
  };
}

map.on('moveend', () => {
  const c = map.getCenter();
  pref('view', { lat: c.lat, lng: c.lng, z: map.getZoom() });
  setLake();
  setOutline();
  savedPill();
  if (!follow) showDepth();
});
function redrawAll() { baseLayer.redraw(); if (lakeLayer) lakeLayer.redraw(); if (roadLabels) roadLabels.redraw(); for (const l of [oldLayer, seaLayer, ccmLayer, bandLayer]) if (l) l.redraw(); showDepth(); }
addEventListener('online', () => { net.bad = net.until = 0; net.pause = 20e3; redrawAll(); setTimeout(loadOverview, 4000); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && net.until && Date.now() > net.until) netProbe(); });
setTimeout(() => { trimSeen().catch(() => {}).then(loadOverview).catch(() => {}); }, 5000);
new ResizeObserver(() => requestAnimationFrame(() => map.invalidateSize())).observe($('map'));
initFc();
setBase();
setOld();
setSea();
setLake();
setBand();
showDepth();
savedPill();
loadPoints().catch(() => toast('端末内の保存領域を開けません。プライベートブラウズでは使えないことがあります。'));
loadAreas().catch(() => {});
initSync();
initOverlay().catch(() => {});
initWeather();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.ready.then(() => { shellOk = true; savedPill(); });
}
