'use strict';
/* 道路地図。国土地理院のベクトルタイル（道路や建物の形のデータ）を、見やすい配色で自分で描く。app.js より先に読み込む。
   ベクトルタイルの縮尺は画像の地図より1つ小さく、1枚が512px四方にあたる。データが取れない所は地形図で補う */
const ROAD_MIN = 8, ROAD_MAX = 16; // 7以下のデータには海の面がないので、広い範囲では地形図を使う
const roadUrl = (z, x, y) => `${HOST}experimental_bvmap/${z}/${x}/${y}.pbf`;
const ROAD = {
  land: '#f1f3ee', water: '#a5d5f5', stream: '#93c8ec', building: '#e2e1dc', tall: '#d6d6d3', pier: '#dcdddb', sand: '#f4ecd2', marsh: '#dcebdc',
  rail: '#a3a8ae', border: '#b3a9bd', text: '#4b5056', halo: '#ffffffe8'
};
// 道路の種類ごとの [中の色, 縁の色]
const ROAD_COLOR = { ex: ['#f7ae5b', '#dd8a2e'], nat: ['#fbd978', '#e0b03f'], pref: ['#fff0b8', '#dccb8b'], town: ['#ffffff', '#cfd2d4'], walk: ['#cfccc0', ''] };

/* ---------- ベクトルタイル(MVT)の読み取り ---------- */
const ROAD_LAYERS = new Set(['road', 'railway', 'building', 'waterarea', 'river', 'label', 'symbol', 'transp', 'boundary', 'landforma', 'wstructurea', 'structurel']);
function readMvt(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), td = new TextDecoder(), layers = {};
  let p = 0;
  const vi = () => { let r = 0, s = 1, c; do { c = b[p++]; r += (c & 127) * s; s *= 128; } while (c > 127); return r; };
  const each = (end, fn) => { // fn(番号, 値) 長さ付きの項目では、値は終わりの位置
    while (p < end) {
      const t = vi(), w = t & 7, n = t >> 3;
      if (w === 0) fn(n, vi());
      else if (w === 2) { const e = vi() + p; fn(n, e); p = e; }
      else if (w === 5) { fn(n, dv.getFloat32(p, true)); p += 4; }
      else if (w === 1) { fn(n, dv.getFloat64(p, true)); p += 8; }
      else throw new Error('地図データを読めません');
    }
  };
  const str = e => td.decode(b.subarray(p, e));
  each(b.length, (n, end) => {
    if (n !== 3) return;
    const l = { keys: [], vals: [], feats: [], ext: 4096 };
    let name = '';
    each(end, (n, e) => {
      if (n === 1) name = str(e);
      else if (n === 3) l.keys.push(str(e));
      else if (n === 5) l.ext = e;
      else if (n === 2) l.feats.push([p, e]);
      else if (n === 4) { let v; each(e, (n, x) => { v = n === 1 ? str(x) : n === 6 ? (x % 2 ? -(x + 1) / 2 : x / 2) : n === 7 ? !!x : x; }); l.vals.push(v); }
    });
    if (ROAD_LAYERS.has(name)) layers[name] = l;
  });
  const walk = (name, fn) => { // fn(属性, 形をたどる関数)
    const l = layers[name];
    if (!l) return;
    for (const [s, e] of l.feats) {
      const a = {};
      let gs = 0, ge = 0, type = 0;
      p = s;
      each(e, (n, x) => {
        if (n === 2) while (p < x) { const k = vi(); a[l.keys[k]] = l.vals[vi()]; }
        else if (n === 3) type = x;
        else if (n === 4) { gs = p; ge = x; }
      });
      fn(a, (move, line, close) => {
        let x = 0, y = 0;
        const zz = () => { const v = vi(); return v & 1 ? -((v + 1) / 2) : v / 2; }, k = 4096 / l.ext;
        p = gs;
        while (p < ge) {
          const c = vi(), op = c & 7, n = c >> 3;
          if (op === 7) { if (close) close(); continue; }
          for (let i = 0; i < n; i++) { x += zz(); y += zz(); (op === 1 ? move : line)(x * k, y * k); }
        }
      }, type);
    }
  };
  return walk;
}

/* ---------- 描く単位にまとめる。同じ描き方の線や面は1つの Path2D にする ---------- */
function buildRoad(buf) {
  const walk = readMvt(new Uint8Array(buf)), g = new Map(), labels = [];
  const path = key => { let q = g.get(key); if (!q) g.set(key, q = new Path2D()); return q; };
  const add = (key, geo, area) => { const q = path(key); let sx = 0, sy = 0; geo((x, y) => { q.moveTo(sx = x, sy = y); }, (x, y) => q.lineTo(x, y), area ? () => q.lineTo(sx, sy) : null); };
  const at = geo => { let r = null; geo((x, y) => { r ||= [x, y]; }, () => {}); return r; };
  walk('waterarea', (a, geo) => add('water', geo, true));
  walk('landforma', (a, geo) => add(a.ftCode === 7401 ? 'marsh' : a.ftCode === 7403 ? 'sand' : 'other', geo, true));
  walk('wstructurea', (a, geo, t) => { if (t === 3) add('pier', geo, true); });
  walk('structurel', (a, geo) => { if (a.ftCode === 5501 || a.ftCode === 5514) add('dam', geo); });
  walk('river', (a, geo) => { if (a.ftCode === 5301 || a.ftCode >= 55301) add('stream', geo); });
  walk('building', (a, geo, t) => { if (t === 3) add(a.ftCode === 3102 || a.ftCode === 3103 ? 'tall' : 'building', geo, true); });
  walk('boundary', (a, geo) => { if (a.ftCode === 1211 || a.ftCode === 51221) add('pref', geo); else if (a.ftCode === 1212) add('city', geo); });
  walk('railway', (a, geo) => add(a.ftCode === 58203 ? 'rail:jr' : a.railState === 2 || a.railState === 3 || a.ftCode === 58204 || a.ftCode === 2804 ? 'rail:under' : a.railState === 100 ? 'rail:station' : 'rail:line', geo));
  walk('road', (a, geo) => {
    const c = a.ftCode;
    if (c < 2700 || (c > 2734 && c < 52000)) return; // 道の縁の線は使わない
    const big = c === 52703 || c === 52704, kind = big || a.motorway === 1 || a.rdCtg === 3 ? 'ex' : c === 52701 || a.rdCtg === 0 && c < 2711 ? 'nat' : c >= 2721 ? 'walk' : a.rdCtg === 1 ? 'pref' : 'town';
    const under = c === 2704 || c === 2714 || c === 2724 || c === 2734 || c === 52704, w = a.rnkWidth >= 0 && a.rnkWidth <= 4 ? a.rnkWidth : kind === 'ex' ? 3 : 1;
    add(`road:${under ? -1 : a.lvOrder || 0}:${kind}:${w}`, geo);
  });
  walk('label', (a, geo) => {
    let t = String(a.knj || ''), d = a.dspPos;
    const full = String(a.annoChar || '');
    if (t.length === 1 && full.length > 1) { // 1文字ずつ離して置かれた名前は、真ん中の文字の所にまとめて書く
      const m = (full.length - 1) / 2, i = [...full].map((c, k) => k).filter(k => full.indexOf(full[k]) === full.lastIndexOf(full[k])).sort((p, q) => Math.abs(p - m) - Math.abs(q - m))[0] ?? 0;
      if (full[i] !== t) return;
      t = full; d = '';
    }
    const q = t && at(geo);
    if (q) labels.push({ t, k: +a.annoCtg || 0, x: q[0], y: q[1], v: a.arrng === 2 && !!d, d });
  });
  walk('symbol', (a, geo) => {
    const c = a.ftCode, q = (c >= 51301 && c <= 51303 && a.knj || c === 3221 || c === 6362) && at(geo);
    if (q) labels.push(c > 51300 ? { t: String(a.knj), k: c, x: q[0], y: q[1], d: a.dspPos } : { t: '', k: c, x: q[0], y: q[1] });
  });
  walk('transp', (a, geo) => {
    const n = a.ftCode === 2901 ? a.nRNo : a.ftCode === 2903 || a.ftCode === 2904 ? a.uRNo || a.nRNo : a.name, q = n && at(geo);
    if (q) labels.push({ t: String(n), k: a.ftCode, x: q[0], y: q[1] });
  });
  return { g, labels, roads: [...g.keys()].filter(k => k.startsWith('road:')).map(k => { const [, lv, kind, w] = k.split(':'); return { lv: +lv, kind, w: +w, p: g.get(k) }; }) };
}
const roadCache = new Map(); // 読み取り済みのデータ。1枚から複数の地図タイルと文字を描く
function roadData(z, x, y) { // null=データなし / 例外=未保存かつ圏外
  const k = roadUrl(z, x, y);
  let q = roadCache.get(k);
  if (q) roadCache.delete(k);
  else { q = getTile(k).then(b => b && inTurn(() => buildRoad(b), true)); q.catch(() => roadCache.delete(k)); }
  roadCache.set(k, q);
  if (roadCache.size > 40) roadCache.delete(roadCache.keys().next().value);
  return q;
}
// 縮尺 z の (x,y) を含むデータを、細かいものから探す。{d, z, x, y} / 例外=どれもない
async function findRoad(z, x, y, min = ROAD_MIN) {
  const top = Math.max(0, z - ROAD_MAX);
  try { return { d: await roadData(z - top, x >> top, y >> top), z: z - top, x: x >> top, y: y >> top }; }
  catch (e) { const f = await localRoad(z, x, y, min); if (f) return f; throw e; }
}
async function localRoad(z, x, y, min = ROAD_MIN) { // 端末の中だけを探す。exact=ちょうどの縮尺があった / null=ない
  const top = Math.max(0, z - ROAD_MAX);
  for (let up = top; z - up >= min; up++) {
    const t = [z - up, x >> up, y >> up];
    if (await localTile(roadUrl(...t)) !== undefined) return { d: await roadData(...t), z: t[0], x: t[1], y: t[2], exact: up === top };
  }
  return null;
}

/* ---------- 面と線 ---------- */
const ROAD_ORDER = ['walk', 'town', 'pref', 'nat', 'ex'];
function roadWidth(r, z, mpp) { // 画面での太さ(px)。拡大すると実際の幅に近づける
  const real = [2.5, 4.5, 8, 15, 22][r.w] / mpp;
  if (r.kind === 'walk') return z < 15 ? 0 : z < 17 ? 1 : 1.6;
  const [z0, base] = { ex: [5, 1], nat: [7, .8], pref: [9, .7], town: [r.w >= 2 ? 12 : r.w === 1 ? 13 : 14, .6] }[r.kind];
  if (z < z0) return 0;
  return Math.max(real, Math.min({ ex: 7, nat: 6, pref: 5, town: 3.4 + r.w * .5 }[r.kind], base + (z - z0) * .6));
}
function drawRoad(ctx, f, c, size) {
  const n = 2 ** (c.z - 1 - f.z), px = size / 256, k = 512 * n / 4096 * px; // k: データの1目盛りが何画素か
  ctx.fillStyle = f.d ? ROAD.land : ROAD.water;
  ctx.fillRect(0, 0, size, size);
  if (!f.d) return;
  const { g, roads } = f.d, z = c.z, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (c.y + .5) / 2 ** z))), mpp = 40075017 * Math.cos(lat) / 256 / 2 ** z;
  ctx.setTransform(k, 0, 0, k, -(c.x * 256 - f.x * 512 * n) * px, -(c.y * 256 - f.y * 512 * n) * px);
  ctx.lineJoin = 'round';
  const fill = (key, col) => { const p = g.get(key); if (p) { ctx.fillStyle = col; ctx.fill(p, 'evenodd'); } };
  const line = (p, col, w, dash = []) => { if (!p || !(w > 0)) return; ctx.strokeStyle = col; ctx.lineWidth = w * px / k; ctx.setLineDash(dash.map(v => v * px / k)); ctx.stroke(p); };
  fill('sand', ROAD.sand);
  fill('marsh', ROAD.marsh);
  line(g.get('stream'), ROAD.stream, z < 9 ? .5 : z < 14 ? .9 : 1.5);
  fill('water', ROAD.water);
  fill('pier', ROAD.pier);
  if (z >= 15) { fill('building', ROAD.building); fill('tall', ROAD.tall); }
  line(g.get('dam'), '#8f979e', z < 15 ? 1.5 : 3);
  if (z >= 11) line(g.get('city'), ROAD.border, .8, [4, 3]);
  line(g.get('pref'), ROAD.border, z < 9 ? 1 : 1.5, [6, 3, 1.5, 3]);
  const rails = () => {
    if (z < 8 && !g.has('rail:jr')) return;
    const w = z < 11 ? .8 : z < 14 ? 1.3 : z < 17 ? 2 : 3;
    line(g.get('rail:jr'), ROAD.rail, 1);
    if (z >= 13) line(g.get('rail:under'), '#c9ccd0', w * .7, [5, 4]);
    line(g.get('rail:line'), ROAD.rail, w);
    if (z >= 14) line(g.get('rail:line'), '#fff', w * .5, [6, 6]);
    if (z >= 13) line(g.get('rail:station'), '#9aa0a7', w * (z < 16 ? 1.5 : 2.2));
  };
  const by = new Map();
  for (const r of roads) { const w = roadWidth(r, z, mpp); if (w) (by.get(r.lv) || by.set(r.lv, []).get(r.lv)).push({ ...r, px: w }); }
  let done = false;
  for (const lv of [...by.keys()].sort((a, b) => a - b)) { // 低い道から順に、縁→中の色
    if (lv > 0 && !done) { rails(); done = true; }
    const rs = by.get(lv).sort((a, b) => ROAD_ORDER.indexOf(a.kind) - ROAD_ORDER.indexOf(b.kind) || a.w - b.w), under = lv < 0;
    ctx.lineCap = under ? 'butt' : 'round';
    ctx.globalAlpha = under ? .55 : 1;
    if (z >= 11) for (const r of rs) if (ROAD_COLOR[r.kind][1]) line(r.p, ROAD_COLOR[r.kind][1], r.px + (z < 14 ? 1 : 1.6), under ? [5, 3] : []);
    for (const r of rs) line(r.p, z < 11 && r.kind !== 'ex' ? ROAD_COLOR[r.kind][1] : ROAD_COLOR[r.kind][0], r.px, r.kind === 'walk' ? [3, 2.5] : []);
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }
  if (!done) rails();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
const RoadLayer = L.GridLayer.extend({
  createTile(c, done) { return tileCanvas(this, c, done, 256 * Math.min(2, Math.ceil(devicePixelRatio || 1))); },
  async paint(cv, c, early) {
    const ctx = cv.getContext('2d');
    const put = f => inTurn(() => { if (!tileGone(this, c, cv)) drawRoad(ctx, f, c, cv.width); }, true);
    if (c.z > ROAD_MIN) {
      const near = await localRoad(c.z - 1, c.x >> 1, c.y >> 1).catch(() => null);
      if (near) { await put(near); if (near.exact || !online()) return; early(); } // 通信を待つ間、粗い地図を出しておく
      else if (online() && await roughMap(cv, c)) early();
      try { const f = await findRoad(c.z - 1, c.x >> 1, c.y >> 1); if (!near || f.z > near.z) await put(f); return; } catch { if (near) return; }
    }
    // 広い範囲と、圏外で道路地図を保存していない所は、地形図を出す
    ctx.scale(cv.width / 256, cv.width / 256);
    return drawTile(ctx, 'std', c, 5, early);
  }
});

/* ---------- 文字。画面全体で重なりを調べ、大事なものから置く ---------- */
// 種類(annoCtg など) → [出し始める縮尺, 優先度(小さいほど先), 文字の大きさ, 色, 太字]
const C_WATER = '#2f78b0', C_GREEN = '#3d7d4e', C_CITY = '#33383d', C_STATION = '#3b4f7d', C_PLACE = '#6b7076', C_POI = '#80655a';
function labelStyle(k, z) {
  if (k === 140) return z >= 7 && z <= 10 ? [7, 1, 15, '#5b5f66', 1] : null;
  if (k >= 51301 && k <= 51303) return [5, k - 51299, 14 - (k - 51301), C_CITY, 1];
  if (k === 110) return z <= 14 ? [9, 4, z < 11 ? 12 : 15, C_CITY, 1] : null;
  if (k === 321 || k === 820) return [7, 3, 14, C_WATER, 1];
  if (k === 344 || k === 341 || k === 345 || k === 840 || k === 841) return [6, 6, 13, C_WATER, 0];
  if (k === 322 || k === 323 || k === 822) return [k === 322 ? 10 : 15, 14, 12, C_WATER, 0];
  if (k === 422) return [12, 7, 12, C_STATION, 1];
  if (k === 521 || k === 522) return [11, 8, 12, C_CITY, 1];
  if (k === 431 || k === 432 || k === 533) return [12, 9, 12, C_WATER, 1];
  if (k === 413) return [14, 10, 11, '#6d5b45', 0];
  if (k === 351 || k === 352 || k === 850) return [8, 9, 12, C_PLACE, 1];
  if (k === 343 || k === 346 || k === 342 || k === 347 || k === 842 || k === 843) return [k === 346 ? 8 : 12, 13, 11, C_PLACE, 0];
  if (k === 311 || k === 312 || k === 333 || k === 810) return [9, 15, 11, C_GREEN, 0];
  if (k === 441) return [9, 9, 12, C_STATION, 1];
  if (k === 2901 || k === 2903 || k === 2904) return [k === 2901 ? 10 : 8, 12, 10, '', 1];
  if (k >= 2941 && k <= 2945) return [12, 13, 11, '#4b7a55', 1];
  if (k === 411 || k === 412) return [14, 16, 11, C_PLACE, 0];
  if (k === 800 || k === 210) return [k === 210 ? 13 : 15, 17, 12, C_PLACE, 0];
  if (k === 220) return [14, 18, 11, C_PLACE, 0];
  if (k === 3221 || k === 6362) return [13, 11, 11, '', 0];
  if (k === 534 || k === 531 || k === 532 || k === 870 || k === 331) return [14, 19, 11, C_GREEN, 0];
  if (k === 860 || k === 621 || k === 631 || k === 651 || k === 661 || k === 662 || k === 671 || k === 681 || k === 673 || k === 511) return [15, 20, 11, C_POI, 0];
  if (k >= 880 && k <= 899) return [16, 21, 11, C_POI, 0];
  return null;
}
const RoadLabels = L.Layer.extend({
  onAdd(m) {
    this.cv = L.DomUtil.create('canvas', '', m.getPane('label'));
    this.cv.style.pointerEvents = 'none';
    this.area = null;
    m.on('moveend resize', this.check, this).on('zoomstart', this.hide, this);
    this.check();
  },
  onRemove(m) { m.off('moveend resize', this.check, this).off('zoomstart', this.hide, this); this.seq = -1; this.cv.remove(); this.cv.width = this.cv.height = 0; },
  hide() { this.cv.style.visibility = 'hidden'; this.area = null; },
  redraw() { this.area = null; if (this._map) this.check(); },
  check() { // 描いた範囲の中を動くだけなら、描き直さない
    const m = this._map, b = m.getPixelBounds(), z = m.getZoom();
    if (this.area && this.areaZ === z && this.area.contains(b)) return;
    this.draw(z, b).catch(() => {});
  },
  async draw(z, view) {
    const seq = this.seq = (this.seq || 0) + 1, m = this._map, pad = view.getSize().multiplyBy(.2).round(), box = L.bounds(view.min.subtract(pad), view.max.add(pad)), sz = 512, max = 2 ** (z - 1), cells = [];
    this.area = box;
    this.areaZ = z;
    const wx = wxMode(); // 予報レイヤの上では白い文字にし、道路番号や施設名は省く
    if (wx || z > ROAD_MIN) for (let y = Math.max(0, Math.floor(box.min.y / sz)); y <= Math.min(max - 1, Math.floor(box.max.y / sz)); y++)
      for (let x = Math.max(0, Math.floor(box.min.x / sz)); x <= Math.min(max - 1, Math.floor(box.max.x / sz)); x++) cells.push([z - 1, x, y, wx ? 4 : ROAD_MIN]);
    const near = await Promise.all(cells.map(t => localRoad(...t).catch(() => null)));
    if (seq !== this.seq || !this._map) return;
    const rest = near.some(f => !f || !f.exact);
    if (!rest || near.some(Boolean) || !cells.length) await inTurn(() => { if (seq === this.seq && this._map) this.paint(z, box, wx, near); });
    if (!rest || !online()) return;
    const all = await Promise.all(cells.map((t, i) => near[i] && near[i].exact ? near[i] : findRoad(...t).catch(() => null))); // 通信で取れた分を加えて書き直す
    if (seq !== this.seq || !this._map) return;
    if (all.some(f => !f)) this.area = null; // 取れなかった所は、次に動かした時に試し直す
    await inTurn(() => { if (seq === this.seq && this._map) this.paint(z, box, wx, all); });
  },
  paint(z, box, wx, tiles) {
    const m = this._map, found = new Map();
    for (const f of tiles) if (f) found.set(`${f.z}/${f.x}/${f.y}`, f);
    const size = box.getSize(), dpr = Math.min(2, devicePixelRatio || 1, Math.max(1.25, Math.sqrt(3.2e6 / (size.x * size.y)))), cv = this.cv, ctx = cv.getContext('2d'), list = [];
    cv.width = Math.round(size.x * dpr); cv.height = Math.round(size.y * dpr);
    cv.style.width = size.x + 'px'; cv.style.height = size.y + 'px';
    L.DomUtil.setPosition(cv, box.min.subtract(m.getPixelOrigin()).round());
    ctx.scale(dpr, dpr);
    for (const f of found.values()) if (f.d) {
      const s = 512 * 2 ** (z - 1 - f.z), k = s / 4096;
      for (const l of f.d.labels) {
        const st = labelStyle(l.k, z), x = f.x * s + l.x * k - box.min.x, y = f.y * s + l.y * k - box.min.y;
        if (st && !(wx && (l.k === 140 || l.k > 2900 && l.k < 2950 || st[1] > 18)) && z >= st[0] && x > -60 && y > -20 && x < size.x + 60 && y < size.y + 20) list.push({ l, st, x, y });
      }
    }
    list.sort((a, b) => a.st[1] - b.st[1] || a.l.t.length - b.l.t.length || a.y - b.y);
    const used = [], shown = new Map(), hit = r => used.some(u => r[0] < u[2] && r[2] > u[0] && r[1] < u[3] && r[3] > u[1]);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const { l, st: [, , fs, col, bold], x, y } of list) {
      const near = shown.get(l.k + l.t); // 同じ名前を近くに繰り返さない
      if (near && near.some(q => Math.hypot(q[0] - x, q[1] - y) < 260)) continue;
      ctx.font = `${bold ? 700 : 500} ${fs}px system-ui, -apple-system, "Hiragino Sans", "Yu Gothic UI", sans-serif`;
      const w = l.t ? ctx.measureText(l.t).width : 14, shield = l.k === 2901 || l.k === 2903 || l.k === 2904, dot = l.k === 422;
      let cx = x, cy = y;
      if (l.v) cy += l.t.length * fs / 2;
      else if (l.d) { cx += l.d[0] === 'L' ? w / 2 : l.d[0] === 'R' ? -w / 2 : 0; cy += l.d[1] === 'T' ? fs / 2 : l.d[1] === 'B' ? -fs / 2 : 0; }
      const r = [cx - w / 2 - 5, cy - fs / 2 - 4, cx + w / 2 + 5, cy + fs / 2 + 4];
      if (hit(r)) continue;
      used.push(r);
      shown.set(l.k + l.t, [...near || [], [x, y]]);
      if (shield) {
        const h = fs + 5, ww = Math.max(h, w + 8);
        ctx.fillStyle = l.k === 2901 ? '#3f6fc4' : '#2f8a57';
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(cx - ww / 2, cy - h / 2, ww, h, l.k === 2901 ? 6 : 3) : ctx.rect(cx - ww / 2, cy - h / 2, ww, h);
        ctx.stroke(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.fillText(l.t, cx, cy + .5);
        continue;
      }
      if (!l.t) { // 灯台と漁港
        ctx.fillStyle = l.k === 3221 ? '#c2503c' : C_WATER; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, 7, 0, 7); ctx.stroke(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = '700 9px system-ui, sans-serif'; ctx.fillText(l.k === 3221 ? '灯' : '港', cx, cy + .5);
        continue;
      }
      ctx.strokeStyle = wx ? 'rgba(30,35,40,.6)' : ROAD.halo; ctx.lineWidth = wx ? 2.6 : 3.2;
      ctx.strokeText(l.t, cx, cy);
      ctx.fillStyle = wx ? '#fff' : col;
      ctx.fillText(l.t, cx, cy);
    }
    cv.style.visibility = '';
  }
});
