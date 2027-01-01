// 予報レイヤ（風速・気温・降水量）: 灰色の立体地形の上に、予報の値を虹色の面で重ねる。weather.js から使う。
const FC_ALPHA = .62, FC_SEA = 102;
// 値 → 画面での色
const FC = {
  wind: { name: '風速', unit: 'm/s', ticks: [27, 24, 21, 18, 16, 14, 12, 10, 8, 6, 4, 2, 0], stops: [[0, 116, 60, 167], [1.5, 87, 65, 166], [3.6, 55, 87, 162], [5.7, 63, 129, 164], [7.7, 56, 148, 137], [9.8, 67, 148, 72], [11.8, 73, 159, 60], [13.9, 165, 161, 61], [15.9, 162, 142, 55], [18, 161, 121, 59], [20, 152, 101, 58], [22, 144, 81, 66], [24, 133, 61, 72], [26, 139, 63, 101], [28, 161, 60, 116]] },
  temp: { name: '気温', unit: '℃', ticks: [40, 35, 30, 25, 20, 15, 10, 5, 0, -5, -10, -15, -20], stops: [[-32, 132, 62, 132], [-27, 105, 58, 110], [-22, 80, 57, 111], [-17, 58, 70, 120], [-12, 62, 100, 139], [-7, 63, 122, 152], [-.5, 68, 136, 159], [.5, 72, 112, 92], [2.5, 75, 117, 81], [7.5, 105, 134, 67], [12.5, 136, 142, 70], [17.5, 156, 145, 65], [22.5, 168, 142, 58], [27.5, 157, 118, 63], [32.5, 145, 89, 64], [37.5, 125, 72, 68], [42, 124, 59, 93]] },
  rain: { name: '降水量', unit: 'mm/3h', ticks: [30, 25, 20, 12, 5, 2, 1, .2], stops: [[.2, 75, 92, 138], [.8, 70, 106, 132], [1.25, 62, 117, 112], [1.7, 62, 126, 102], [2.7, 52, 133, 75], [4.3, 52, 148, 61], [7, 81, 159, 50], [10, 142, 166, 56], [14, 171, 151, 52], [18, 161, 122, 57], [21, 160, 88, 50], [24, 159, 65, 57], [29, 142, 56, 69], [34, 129, 52, 68]] }
};
function fcColor(kind, v) {
  const s = FC[kind].stops;
  if (v <= s[0][0]) return s[0].slice(1);
  for (let i = 1; i < s.length; i++) if (v < s[i][0]) { const t = (v - s[i - 1][0]) / (s[i][0] - s[i - 1][0]); return [1, 2, 3].map(k => s[i - 1][k] + (s[i][k] - s[i - 1][k]) * t); }
  return s[s.length - 1].slice(1);
}
const fcCss = (kind, v) => `rgb(${fcColor(kind, v).map(Math.round)})`;
// 段階表示では、色見本の目盛りごとに同じ色にする
const fcStep = (kind, v) => { const t = FC[kind].ticks; for (const x of t) if (v >= x) return x; return t[t.length - 1]; };

/* ---------- 灰色の立体地形 ---------- */
const WxBase = L.GridLayer.extend({
  createTile(c, done) { return tileCanvas(this, c, done, 256 * Math.min(2, Math.ceil(devicePixelRatio || 1))); },
  async paint(cv, c, early) {
    const top = Math.max(0, c.z - 16), road = c.z > ROAD_MIN, ctx = cv.getContext('2d');
    const bitmap = b => b && createImageBitmap(new Blob([b], { type: 'image/png' })).catch(() => undefined), url = up => tileUrl('hillshademap', c.z - up, c.x >> up, c.y >> up);
    let up = top, hill, near = road ? await localRoad(c.z - 1, c.x >> 1, c.y >> 1).catch(() => null) : null;
    for (; c.z - up >= 5; up++) { const b = await localTile(url(up)); if (b !== undefined) { hill = await bitmap(b); break; } }
    const put = (h, u, f) => inTurn(() => { if (!tileGone(this, c, cv)) { ctx.setTransform(1, 0, 0, 1, 0, 0); this.ground(ctx, c, cv.width, h, u, f); } }, true);
    const any = hill !== undefined || near, whole = hill !== undefined && up === top && (!road || (near && near.exact));
    if (any) await put(hill, up, near); // 端末にある分を先に出す
    if (whole || (any && !online())) return;
    if (any || (online() && await roughMap(cv, c))) early();
    const [b, f] = await Promise.all([getTile(url(top)).catch(() => undefined), road ? findRoad(c.z - 1, c.x >> 1, c.y >> 1).catch(() => null) : null]);
    const h = b === undefined ? hill : await bitmap(b);
    if (h !== undefined || f) return put(h, b === undefined ? up : top, f);
    if (any) return;
    ctx.scale(cv.width / 256, cv.width / 256); // 圏外で、どちらのデータもない所
    return drawTile(ctx, 'std', c, 5, early);
  },
  ground(ctx, c, size, hill, up, f) {
    const road = c.z > ROAD_MIN;
    const sea = `rgb(${FC_SEA},${FC_SEA},${FC_SEA})`;
    ctx.fillStyle = hill === undefined && f.d ? '#b4b4b4' : sea;
    ctx.fillRect(0, 0, size, size);
    if (hill) {
      const n = 2 ** up, w = hill.width / n, put = () => ctx.drawImage(hill, (c.x % n) * w, (c.y % n) * w, w, w, 0, 0, size, size);
      put();
      if (c.z > 11) { // 拡大すると影が濃すぎて予報の色が読めないため、陸だけ平らな灰色に近づける
        ctx.globalCompositeOperation = 'source-atop'; ctx.globalAlpha = Math.min(.5, (c.z - 11) * .17);
        if (f && f.d) { ctx.fillStyle = '#b4b4b4'; ctx.fillRect(0, 0, size, size); }
        ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      }
    }
    if (!f || !f.d) return;
    const n = 2 ** (c.z - 1 - f.z), px = size / 256, k = 512 * n / 4096 * px, { g, roads } = f.d;
    const mpp = 40075017 * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * (c.y + .5) / 2 ** c.z)))) / 256 / 2 ** c.z;
    ctx.setTransform(k, 0, 0, k, -(c.x * 256 - f.x * 512 * n) * px, -(c.y * 256 - f.y * 512 * n) * px);
    if (g.get('water')) { ctx.fillStyle = sea; ctx.fill(g.get('water'), 'evenodd'); }
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const r of roads) {
      const w = r.kind === 'walk' || r.lv < 0 ? 0 : roadWidth(r, c.z, mpp) * .6;
      if (w) { ctx.strokeStyle = r.kind === 'town' ? 'rgba(255,255,255,.3)' : 'rgba(255,255,255,.55)'; ctx.lineWidth = w * px / k; ctx.stroke(r.p); }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
});

/* ---------- 値を面にする ---------- */
// at(緯度の番号, 経度の番号) → 値か NaN。画面より広めに描き、指で動かした時に端が切れにくくする
// fill: 値のない外側を仮に埋める回数。圏外では、予報のない所まで色が広がらないよう1回にする
function paintField(cv, kind, step, at, smooth, fill = 3) {
  const z = map.getZoom(), v = map.getPixelBounds(), pad = v.getSize().multiplyBy(.3), box = L.bounds(v.min.subtract(pad), v.max.add(pad)), size = box.getSize(), q = smooth ? 5 : 2;
  const w = Math.ceil(size.x / q), h = Math.ceil(size.y / q), nw = map.unproject(box.min, z), se = map.unproject(box.max, z);
  const a0 = Math.floor(se.lat / step) - 1, b0 = Math.floor(nw.lng / step) - 1, na = Math.ceil(nw.lat / step) + 2 - a0, nb = Math.ceil(se.lng / step) + 2 - b0;
  let g = new Float32Array(na * nb);
  for (let a = 0; a < na; a++) for (let b = 0; b < nb; b++) g[a * nb + b] = at(a0 + a, b0 + b);
  for (let r = 0; r < fill; r++) { // まだ取得していない外側は、隣の値で仮に埋める
    const o = g.slice();
    for (let a = 0; a < na; a++) for (let b = 0; b < nb; b++) if (o[a * nb + b] !== o[a * nb + b]) {
      let s = 0, n = 0;
      for (const [i, j] of [[a - 1, b], [a + 1, b], [a, b - 1], [a, b + 1]]) if (i >= 0 && j >= 0 && i < na && j < nb) { const x = o[i * nb + j]; if (x === x) { s += x; n++; } }
      if (n) g[a * nb + b] = s / n;
    }
  }
  const cubic = (p0, p1, p2, p3, t) => p1 + .5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(w, h), d = img.data, row = new Float32Array(nb), memo = new Map();
  const color = x => { // 下地の海の灰色に重ねた時に、色見本と同じ色になるよう逆算する
    const key = smooth ? Math.round(x * 20) : fcStep(kind, x);
    let c = memo.get(key);
    if (!c) memo.set(key, c = fcColor(kind, smooth ? key / 20 : key).map(s => Math.max(0, Math.min(255, (s - FC_SEA * (1 - FC_ALPHA)) / FC_ALPHA))));
    return c;
  };
  let any = false;
  for (let y = 0; y < h; y++) {
    const la = map.unproject([box.min.x, box.min.y + (y + .5) * q], z).lat / step - a0, a = Math.floor(la), t = la - a;
    for (let b = 0; b < nb; b++) row[b] = a < 1 || a + 2 >= na ? NaN : cubic(g[(a - 1) * nb + b], g[a * nb + b], g[(a + 1) * nb + b], g[(a + 2) * nb + b], t);
    for (let x = 0; x < w; x++) {
      const lo = (nw.lng + (se.lng - nw.lng) * (x + .5) / w) / step - b0, b = Math.floor(lo);
      if (b < 1 || b + 2 >= nb) continue;
      let val = cubic(row[b - 1], row[b], row[b + 1], row[b + 2], lo - b);
      if (val !== val) continue;
      any = true;
      if (kind !== 'temp') val = Math.max(0, val);
      const al = kind === 'rain' ? smooth ? Math.max(0, Math.min(1, (val - .08) / .2)) : +(val >= .2) : 1, c = color(val), i = (y * w + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = al * 255 * FC_ALPHA; // 重ねる濃さは絵に含める。表示側で透かすより軽い
    }
  }
  ctx.putImageData(img, 0, 0);
  return any ? L.latLngBounds(nw, se) : null;
}
