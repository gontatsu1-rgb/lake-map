'use strict';
/* 海の水深。app.js より先に読み込む（getTile, toBitmap, tileCanvas, opt は app.js にある）。
   広域: GEBCO_2026 を加工した sea/8/{x}/{y}.png（約450m間隔のデータ）から等深線をその場で描く。
   東京湾・相模湾: 内閣府の地形データ（岸沿い10m間隔）を加工した sea/11, sea/13 を優先して使う。場所は fine.js の FINE。
   沿岸: 国土地理院の沿岸海域土地条件図（ccm1, ccm2）。一部の海岸だけにある。 */

// [名称, 緯度, 経度, 縮尺]
const SEAS = [
  ['噴火湾', 42.3, 140.6, 10], ['陸奥湾', 41.05, 140.85, 10], ['仙台湾', 38.2, 141.15, 10], ['鹿島灘', 36.2, 140.8, 10],
  ['外房', 35.15, 140.45, 10], ['東京湾', 35.45, 139.83, 11], ['相模湾', 35.18, 139.35, 11], ['駿河湾', 34.9, 138.6, 10],
  ['遠州灘', 34.5, 137.7, 10], ['伊勢湾・三河湾', 34.75, 136.85, 10], ['熊野灘', 34.0, 136.5, 10], ['大阪湾', 34.5, 135.2, 11],
  ['播磨灘', 34.5, 134.6, 10], ['備讃瀬戸', 34.35, 133.8, 11], ['広島湾', 34.2, 132.4, 11], ['土佐湾', 33.3, 133.6, 10],
  ['豊後水道', 33.0, 132.1, 10], ['新潟沖', 38.1, 138.9, 10], ['富山湾', 36.95, 137.2, 10], ['若狭湾', 35.75, 135.75, 10],
  ['隠岐周辺', 36.0, 133.2, 10], ['響灘・玄界灘', 33.9, 130.4, 10], ['壱岐・対馬', 34.1, 129.5, 10], ['有明海', 32.95, 130.3, 11],
  ['五島灘', 32.8, 129.3, 10], ['鹿児島湾', 31.45, 130.65, 11], ['奄美大島周辺', 28.3, 129.4, 10], ['沖縄本島周辺', 26.4, 127.8, 10]
];

/* ---------- 広域データ ---------- */
const SEA_Z = 8, SEA_W = 260;
const seaUrl = (z, x, y) => new URL(`sea/${z}/${x}/${y}.png`, document.baseURI).href;
// タイル(z,x,y)を描くのに使える水深タイルを、細かい順に返す
function seaSources(z, x, y) {
  const out = [];
  for (const k of [13, 11]) if (z >= k && FINE[k].has((x >> (z - k)) + '/' + (y >> (z - k)))) out.push(k);
  return [...out, SEA_Z].map(k => ({ z: k, x: x >> (z - k), y: y >> (z - k) }));
}
async function bestSea(z, x, y) { // 細かいタイルが未保存で圏外なら、粗いタイルで代用する
  let err = null;
  for (const t of seaSources(z, x, y)) {
    try { const g = await seaGrid(t); if (g) return { g, z: t.z }; } catch (e) { err = e; }
  }
  if (err) throw err;
  return null;
}
const seaCache = new Map();
async function loadSea(z, x, y) {
  const buf = await getTile(seaUrl(z, x, y));
  if (!buf) return null;
  const bm = await toBitmap(buf), cv = document.createElement('canvas');
  cv.width = cv.height = SEA_W;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(bm, 0, 0);
  bm.close();
  const d = g.getImageData(0, 0, SEA_W, SEA_W).data, out = new Float32Array(SEA_W * SEA_W), unit = z === SEA_Z ? 2 : 20;
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (d[j] * 256 + d[j + 1]) / unit - 40;
  return out;
}
function seaGrid({ z, x, y }) {
  const k = z + '/' + x + '/' + y;
  let p = seaCache.get(k);
  if (!p) {
    p = loadSea(z, x, y);
    p.catch(() => seaCache.delete(k));
    seaCache.set(k, p);
    if (seaCache.size > 48) seaCache.delete(seaCache.keys().next().value);
  }
  return p;
}
// タイル内の位置(0-256)の水深。3次Bスプラインで滑らかにつなぐ
function seaValue(g, px, py) {
  const u = px + 1.5, v = py + 1.5, i = Math.min(257, Math.floor(u)), j = Math.min(257, Math.floor(v));
  const w = t => { const s = 1 - t; return [s * s * s / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * s * s * s - 6 * s * s + 4) / 6, t * t * t / 6]; };
  const a = w(u - i), b = w(v - j);
  let r = 0;
  for (let m = 0; m < 4; m++) {
    const o = (j - 1 + m) * SEA_W + i - 1;
    r += b[m] * (a[0] * g[o] + a[1] * g[o + 1] + a[2] * g[o + 2] + a[3] * g[o + 3]);
  }
  return r;
}
function splineAt(start, step, m) { // 各位置で使う4点の先頭と重み
  const at = new Int32Array(m), w = new Float64Array(m * 4);
  for (let i = 0; i < m; i++) {
    const u = start + i * step + 1.5, f = Math.min(257, Math.floor(u)), t = u - f, v = 1 - t;
    at[i] = f - 1;
    w.set([v * v * v / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * v * v * v - 6 * v * v + 4) / 6, t * t * t / 6], i * 4);
  }
  return { at, w };
}
// 重い描画は1枚ずつ順番に行い、間に画面の操作を受け付ける
const mapBusy = () => map._animatingZoom || (map._panAnim && map._panAnim._inProgress);
// first: 背景の地図など、先に出したいもの。ときどき手を止めて画面の操作と描き替えを通す。触れている間は細かく区切る
let touched = 0;
for (const n of ['pointerdown', 'pointermove', 'touchmove', 'wheel']) addEventListener(n, () => { touched = performance.now(); }, { passive: true, capture: true });
const turns = [[], []];
let turning = false;
const inTurn = (fn, first) => new Promise((ok, ng) => { turns[first ? 0 : 1].push([fn, ok, ng]); if (!turning) { turning = true; runTurns(); } });
let worked = 0; // 前に手を止めてから描いた時間(ms)
async function runTurns() {
  for (;;) {
    if (worked > (performance.now() - touched < 400 ? 10 : 45) || mapBusy()) {
      for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, i ? 40 : 0)); if (!mapBusy()) break; } // 地図が動いている間は待つ
      worked = 0;
    } else await null;
    const job = turns[0].shift() || turns[1].shift();
    if (!job) { turning = false; return; }
    const t = performance.now();
    try { job[1](job[0]()); } catch (e) { job[2](e); }
    worked += performance.now() - t;
  }
}
// 画面から外れて捨てられた地図タイルは描かない
const tileGone = (layer, c, cv) => { const t = layer._tiles && layer._tiles[c.x + ':' + c.y + ':' + c.z]; return !layer._map || !t || t.el !== cv; };
// 地図タイル c (縮尺8以上) を n 等分した格子点 (n+1)^2 の水深 v。海のデータがなければ null
async function seaLattice(c, n) {
  const src = await bestSea(c.z, c.x, c.y);
  if (!src) return null;
  const g = src.g, k = 2 ** (c.z - src.z);
  // seaValue と同じ補間を、横と縦に分けてまとめて計算する
  const s = 256 / k, x0 = (c.x % k) * s, y0 = (c.y % k) * s, m = n + 1, out = new Float32Array(m * m);
  const X = splineAt(x0, s / n, m), Y = splineAt(y0, s / n, m), r0 = Y.at[0], rows = Y.at[n] + 4 - r0, tmp = new Float32Array(rows * m);
  for (let r = 0, o = 0; r < rows; r++) for (let i = 0, q = 0; i < m; i++, q += 4, o++) {
    const t = (r0 + r) * SEA_W + X.at[i], w = X.w;
    tmp[o] = w[q] * g[t] + w[q + 1] * g[t + 1] + w[q + 2] * g[t + 2] + w[q + 3] * g[t + 3];
  }
  for (let j = 0, o = 0; j < m; j++) {
    const t = (Y.at[j] - r0) * m, q = j * 4, a = Y.w[q], b = Y.w[q + 1], d = Y.w[q + 2], e = Y.w[q + 3];
    for (let i = 0; i < m; i++, o++) out[o] = a * tmp[t + i] + b * tmp[t + m + i] + d * tmp[t + 2 * m + i] + e * tmp[t + 3 * m + i];
  }
  return { v: out, fine: src.z > SEA_Z };
}
async function seaDepthAt(ll) { // 数値 / NaN=海ではない / 例外=未保存かつ圏外
  const q = L.CRS.EPSG3857.latLngToPoint(ll, 13).divideBy(256), src = await bestSea(13, Math.floor(q.x), Math.floor(q.y));
  if (!src) return NaN;
  const p = L.CRS.EPSG3857.latLngToPoint(ll, src.z), fine = src.z > SEA_Z, d = seaValue(src.g, p.x % 256, p.y % 256);
  if (d <= (fine ? .5 : 1)) return NaN;
  return fine && d < 100 ? +d.toFixed(1) : Math.round(d);
}

/* ---------- 等深線 ---------- */
const range = (a, b, s) => Array.from({ length: Math.floor((b - a) / s) + 1 }, (_, i) => a + i * s);
const LEVELS = {
  far: [50, 100, 200, 500, ...range(1000, 10000, 1000)],
  mid: [10, 20, 30, 50, 70, 100, 150, 200, 300, 400, 500, 700, ...range(1000, 10000, 500)],
  near: [...range(10, 200, 10), ...range(250, 1000, 50), ...range(1100, 10000, 100)]
};
const DEEP = [...range(250, 1000, 50), ...range(1100, 10000, 100)];
const FINE_LEVELS = {
  11: [5, 10, 15, 20, 30, 40, 50, 70, 100, 150, ...range(200, 10000, 100)],
  12: [...range(5, 50, 5), ...range(60, 200, 10), ...DEEP],
  13: [...range(2, 30, 2), ...range(35, 100, 5), ...range(110, 200, 10), ...DEEP],
  14: [...range(1, 30, 1), ...range(32, 60, 2), ...range(65, 100, 5), ...range(110, 200, 10), ...DEEP]
};
const levelsFor = (z, fine) => fine ? FINE_LEVELS[Math.min(14, z)] : z < 10 ? LEVELS.far : z < 12 ? LEVELS.mid : LEVELS.near;
const isMajor = (v, fine) => fine && v <= 50 ? v % 10 === 0 : v === 50 || v % 100 === 0;
// マーチングスクエア法。格子を1回だけ走査し、深さごとの線分 [x1,y1,x2,y2,...] を格子単位で返す
function contours(v, n, levels) {
  const out = levels.map(() => []), w = n + 1, top = levels.length;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * w + i, a = v[o], b = v[o + 1], c = v[o + w + 1], d = v[o + w];
    const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
    if (hi < levels[0] || lo >= levels[top - 1]) continue;
    let q = 0, e = top; // lo より大きい最初の深さ
    while (q < e) { const m = (q + e) >> 1; if (levels[m] > lo) e = m; else q = m + 1; }
    for (; q < top && levels[q] <= hi; q++) {
      const lv = levels[q], k = (a >= lv) | (b >= lv) << 1 | (c >= lv) << 2 | (d >= lv) << 3, s = out[q];
      const tx = i + (lv - a) / (b - a), ry = j + (lv - b) / (c - b), mx = i + (lv - d) / (c - d), ly = j + (lv - a) / (d - a);
      if (k === 1 || k === 14) s.push(i, ly, tx, j);
      else if (k === 2 || k === 13) s.push(tx, j, i + 1, ry);
      else if (k === 3 || k === 12) s.push(i, ly, i + 1, ry);
      else if (k === 4 || k === 11) s.push(i + 1, ry, mx, j + 1);
      else if (k === 6 || k === 9) s.push(tx, j, mx, j + 1);
      else if (k === 7 || k === 8) s.push(i, ly, mx, j + 1);
      else if (k === 5) s.push(i, ly, tx, j, i + 1, ry, mx, j + 1);
      else if (k === 10) s.push(tx, j, i + 1, ry, i, ly, mx, j + 1);
    }
  }
  return out;
}
const SeaLayer = L.GridLayer.extend({
  createTile(c, done) { return tileCanvas(this, c, done, 1); }, // 線のない所では絵の領域を持たない
  async paint(cv, c) {
    if (opt.ccm && c.z >= CCM_MIN && await ccmExists(c)) return; // 詳しい図がある所では、粗い線を重ねない
    const n = c.z < 10 || (c.z > 10 && c.z < 15) ? 128 : 64, sea = await seaLattice(c, n);
    if (sea) await inTurn(() => { if (!tileGone(this, c, cv)) this.draw(cv, c, n, sea); });
  },
  draw(cv, c, n, { v, fine }) {
    const levels = levelsFor(c.z, fine), segs = contours(v, n, levels);
    if (!segs.some(x => x.length)) return;
    cv.width = cv.height = 512;
    const g = cv.getContext('2d'), s = 256 / n, lines = [], labels = [];
    g.scale(2, 2);
    g.lineCap = 'round';
    for (const [q, seg] of segs.entries()) {
      if (!seg.length) continue;
      const lv = levels[q], major = isMajor(lv, fine);
      lines.push({ lv, seg, major });
      g.beginPath();
      for (let i = 0; i < seg.length; i += 4) { g.moveTo(seg[i] * s, seg[i + 1] * s); g.lineTo(seg[i + 2] * s, seg[i + 3] * s); }
      g.strokeStyle = '#ffffff99';
      g.lineWidth = major ? 3.4 : 2.4;
      g.stroke();
      g.strokeStyle = '#0a4f86';
      g.lineWidth = major ? 1.7 : .8;
      g.stroke();
    }
    // 数字は線ごとに1か所、太い線を優先し、タイルの端と他の数字を避けて置く
    for (const { lv, seg } of lines.sort((a, b) => b.major - a.major)) {
      let best = null, bd = Infinity;
      for (let i = 0; i < seg.length; i += 4) {
        const a = seg[i], b = seg[i + 1], p = seg[i + 2], q = seg[i + 3], x = (a + p) / 2 * s, y = (b + q) / 2 * s, d = Math.hypot(x - 128, y - 128);
        if (d < bd && x > 22 && x < 234 && y > 14 && y < 242 && !labels.some(t => Math.hypot(t.x - x, t.y - y) < 38)) {
          let r = Math.atan2(q - b, p - a);
          if (r > Math.PI / 2) r -= Math.PI; else if (r < -Math.PI / 2) r += Math.PI;
          best = { x, y, r, lv }; bd = d;
        }
      }
      if (best) labels.push(best);
    }
    g.font = '600 12px -apple-system, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const t of labels) {
      g.save();
      g.translate(t.x, t.y);
      g.rotate(t.r);
      g.strokeStyle = '#fff';
      g.lineWidth = 4;
      g.strokeText(t.lv, 0, 0);
      g.fillStyle = '#083b66';
      g.fillText(t.lv, 0, 0);
      g.restore();
    }
  }
});

/* ---------- 沿岸の詳しい図 ---------- */
const CCM_MIN = 14, CCM_MAX = 16;
const covSet = new Set(COV.map(c => c.join('/')));
function inCov(z, x, y) { // 調査は3枚おきなので、隣の区画まで含めて判定する
  const k = 2 ** (z - 14), cx = Math.floor(x / k / 3), cy = Math.floor(y / k / 3);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (covSet.has((cx + i) + '/' + (cy + j))) return true;
  return false;
}
async function ccmExists(c) {
  if (!inCov(c.z, c.x, c.y)) return false;
  for (const l of ['ccm2', 'ccm1']) {
    for (let up = Math.max(0, c.z - CCM_MAX); c.z - up >= CCM_MIN; up++) { // 圏外では保存済みの粗い縮尺で判定する
      const b = await getTile(tileUrl(l, c.z - up, c.x >> up, c.y >> up)).catch(() => undefined);
      if (b) return true;
      if (b === null) break;
    }
  }
  return false;
}
const CcmLayer = L.GridLayer.extend({
  createTile(c, done) { return tileCanvas(this, c, done); },
  async paint(cv, c) {
    if (!inCov(c.z, c.x, c.y)) return;
    const g = cv.getContext('2d');
    for (const l of ['ccm2', 'ccm1']) await drawTile(g, l, c, CCM_MIN);
  }
});
// 縮小表示のとき、詳しい図がある区画の外周を示す
function covOutline() {
  const lines = [], ll = (x, y) => L.CRS.EPSG3857.pointToLatLng(L.point(x * 768, y * 768), 14);
  for (const [x, y] of COV) {
    const has = (a, b) => covSet.has(a + '/' + b);
    if (!has(x, y - 1)) lines.push([ll(x, y), ll(x + 1, y)]);
    if (!has(x, y + 1)) lines.push([ll(x, y + 1), ll(x + 1, y + 1)]);
    if (!has(x - 1, y)) lines.push([ll(x, y), ll(x, y + 1)]);
    if (!has(x + 1, y)) lines.push([ll(x + 1, y), ll(x + 1, y + 1)]);
  }
  return L.polyline(lines, { color: '#0f7a4f', weight: 2, dashArray: '5 4', interactive: false });
}
