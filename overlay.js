'use strict';
/* 自分の画像を地図に重ねる。画像はこの端末の IndexedDB にだけ保存し、どこにも送らない（共有・GPXの対象外）。
   tiles ストアの 'overlays' に一覧、'overlay/{id}' に画像本体を置く。
   pts: [{x, y, lat, lng}] 画像上の位置(px)と地図上の位置の組。2組以上で位置が決まる */
let overlays = [], imgMap = null, aligning = null;
const imgLayers = new Map();
const ownGrids = new Map(); // 取り込みファイルの水深。id → 0.2m単位の格子（0は水深なし）
const saveOverlays = () => store('tiles', 'readwrite', s => s.put(overlays, 'overlays'));
const MERC = 20; // 計算に使う縮尺

// 画像の位置 → 地図の位置。傾きが2度未満なら北が上の画像とみなし、傾きなしで求め直す
function fitImage(pts) {
  const q = pts.map(p => { const w = L.CRS.EPSG3857.latLngToPoint(L.latLng(p.lat, p.lng), MERC); return [p.x, p.y, w.x, w.y]; });
  const mean = k => q.reduce((a, r) => a + r[k], 0) / q.length, m = [0, 1, 2, 3].map(mean);
  let n = 0, a = 0, b = 0;
  for (const r of q) {
    const [x, y, u, v] = r.map((t, k) => t - m[k]);
    n += x * x + y * y; a += x * u + y * v; b += x * v - y * u;
  }
  a /= n; b /= n;
  if (Math.abs(Math.atan2(b, a)) < Math.PI / 90) b = 0;
  const at = (x, y) => [m[2] + a * (x - m[0]) - b * (y - m[1]), m[3] + b * (x - m[0]) + a * (y - m[1])];
  const metre = L.CRS.EPSG3857.scale(MERC), lat = pts[0].lat;
  const err = Math.sqrt(q.reduce((s, r) => { const w = at(r[0], r[1]); return s + (w[0] - r[2]) ** 2 + (w[1] - r[3]) ** 2; }, 0) / q.length) * 40075017 / metre * Math.cos(lat * Math.PI / 180);
  return { at, scale: Math.hypot(a, b), angle: Math.atan2(b, a), err };
}
const readImage = buf => new Promise((ok, ng) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = () => ng(new Error('画像を読めませんでした'));
  i.src = URL.createObjectURL(new Blob([buf]));
});
const toUrl = cv => new Promise((ok, ng) => cv.toBlob(b => b ? ok(URL.createObjectURL(b)) : ng(new Error('画像を変換できませんでした')), 'image/png'));

async function showImage(o) { // 切り取りと傾きを反映した画像を作り、地図に置く
  const old = imgLayers.get(o.id);
  imgLayers.delete(o.id);
  if (old) { old.remove(); URL.revokeObjectURL(old.url); }
  if (!opt.img || !o.pts || o.pts.length < 2) return;
  const h = await store('tiles', 'readonly', s => s.get('overlay/' + o.id));
  if (!h) return;
  const f = fitImage(o.pts), [l, t, r, b] = o.crop;
  if (!f.angle && !(l + t + r + b)) { // そのまま置ける画像は、作り直さない
    const [x0, y0] = f.at(0, 0), [x1, y1] = f.at(o.w, o.h), p = (x, y) => L.CRS.EPSG3857.pointToLatLng(L.point(x, y), MERC);
    return placeImage(o, URL.createObjectURL(new Blob([h])), [p(x0, y1), p(x1, y0)]);
  }
  const im = await readImage(h);
  const x0 = Math.round(l * o.w), y0 = Math.round(t * o.h), w = Math.round((1 - l - r) * o.w), hh = Math.round((1 - t - b) * o.h);
  const C = Math.cos(f.angle), S = Math.sin(f.angle), cv = document.createElement('canvas');
  cv.width = Math.ceil(Math.abs(w * C) + Math.abs(hh * S));
  cv.height = Math.ceil(Math.abs(w * S) + Math.abs(hh * C));
  const g = cv.getContext('2d');
  g.translate(cv.width / 2, cv.height / 2);
  g.rotate(f.angle);
  g.drawImage(im, x0, y0, w, hh, -w / 2, -hh / 2, w, hh);
  URL.revokeObjectURL(im.src);
  const c = f.at(x0 + w / 2, y0 + hh / 2), dx = cv.width / 2 * f.scale, dy = cv.height / 2 * f.scale;
  const ll = (x, y) => L.CRS.EPSG3857.pointToLatLng(L.point(x, y), MERC);
  placeImage(o, await toUrl(cv), [ll(c[0] - dx, c[1] + dy), ll(c[0] + dx, c[1] - dy)]);
}
function placeImage(o, url, bounds) {
  if (imgLayers.has(o.id) || !overlays.includes(o)) return URL.revokeObjectURL(url);
  const layer = L.imageOverlay(url, bounds, { pane: 'mine', opacity: opt.imgOpacity, interactive: false }).addTo(map);
  layer.url = url;
  imgLayers.set(o.id, layer);
}
async function showImages() {
  for (const o of overlays) await showImage(o).catch(() => toast(`「${o.name}」を表示できません`));
}
function listImages() {
  $('imgList').replaceChildren(...overlays.filter((o, i) => !o.set || overlays.findIndex(x => x.set === o.set) === i).map(o => {
    const ready = o.pts && o.pts.length > 1;
    return item(o.name, ready ? '位置合わせ済み' : '位置が決まっていません',
      ...ready ? [['地図', () => { $('layers').close(); gotoImage(o); }]] : [],
      ...o.set ? [] : [[ready ? '直す' : '合わせる', () => startAlign(o)]], ['削除', () => removeImage(o), 'danger']);
  }));
}
const sameSet = o => o.set ? overlays.filter(x => x.set === o.set) : [o]; // 取り込みファイルの画像は、まとめて扱う
function gotoImage(o) {
  setFollow(false);
  const b = L.latLngBounds([]);
  for (const x of sameSet(o)) if (imgLayers.has(x.id)) b.extend(imgLayers.get(x.id).getBounds());
  if (b.isValid()) map.fitBounds(b, { animate: false }); else toast('「自分の画像を表示」をオンにしてください');
}
async function removeImage(o) {
  if (!confirm(`「${o.name}」をこの端末から削除しますか？`)) return;
  const gone = sameSet(o);
  overlays = overlays.filter(x => !gone.includes(x));
  await store('tiles', 'readwrite', s => { for (const x of gone) { s.delete('overlay/' + x.id); s.delete('overlay/' + x.id + '/d'); } s.put(overlays, 'overlays'); });
  for (const { id } of gone) {
    ownGrids.delete(id);
    const l = imgLayers.get(id);
    if (l) { l.remove(); URL.revokeObjectURL(l.url); imgLayers.delete(id); }
  }
  listImages();
  setLake();
  showDepth();
}
// 取り込んだファイルの水深(m)。データがなければ NaN。値はおおよそで、ポイントには記録しない（共有で外へ出さないため）
function ownDepthAt(ll) {
  if (!opt.img) return NaN;
  const p = L.CRS.EPSG3857.latLngToPoint(L.latLng(ll), MERC);
  for (const o of overlays) {
    const g = ownGrids.get(o.id);
    if (!g) continue;
    const { w, h, x0, y0, x1, y1, step } = o.grid, fx = (p.x - x0) / (x1 - x0) * w, fy = (p.y - y0) / (y1 - y0) * h;
    if (!(fx >= 0 && fy >= 0 && fx < w && fy < h) || !g[Math.floor(fy) * w + Math.floor(fx)]) continue;
    const i = Math.floor(fx - .5), j = Math.floor(fy - .5), a = fx - .5 - i, b = fy - .5 - j;
    let s = 0, n = 0;
    for (const [x, y, k] of [[i, j, (1 - a) * (1 - b)], [i + 1, j, a * (1 - b)], [i, j + 1, (1 - a) * b], [i + 1, j + 1, a * b]]) {
      const v = x >= 0 && y >= 0 && x < w && y < h ? g[y * w + x] : 0;
      if (v) { s += v * k; n += k; }
    }
    return s / n * step;
  }
  return NaN;
}
function readGrid(d) { // {w, h, step, pts, rle}。rle は値の列で、0 の後の1バイトは0が続く数
  const num = v => typeof v === 'number' && isFinite(v), bad = new Error('水深のデータが正しくありません');
  if (![d.w, d.h].every(v => Number.isInteger(v) && v > 0) || d.w * d.h > 8e6 || !num(d.step) || d.step <= 0 || typeof d.rle !== 'string' || !Array.isArray(d.pts) || d.pts.length !== 2 || !d.pts.every(p => [p.x, p.y, p.lat, p.lng].every(num))) throw bad;
  const src = atob(d.rle), g = new Uint8Array(d.w * d.h);
  let n = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src.charCodeAt(i);
    if (v) g[n++] = v; else n += src.charCodeAt(++i);
  }
  if (n !== g.length) throw bad;
  const { at } = fitImage(d.pts), [x0, y0] = at(0, 0), [x1, y1] = at(d.w, d.h);
  if (!(x1 > x0 && y1 > y0)) throw bad;
  return { g, meta: { w: d.w, h: d.h, step: d.step, x0, y0, x1, y1 } };
}
async function addSet(f) { // 位置合わせ済みの画像をまとめたファイル
  let d;
  try { d = JSON.parse(await f.text()); } catch { throw new Error('読み取れないファイルです'); }
  const num = v => typeof v === 'number' && isFinite(v);
  if (d?.type !== 'lake-map-images' || !Array.isArray(d.items) || !d.items.length || d.items.length > 100 || !d.items.every(i => num(i.w) && num(i.h) && typeof i.png === 'string' && Array.isArray(i.pts) && i.pts.length > 1 && i.pts.every(p => [p.x, p.y, p.lat, p.lng].every(num)))) throw new Error('このアプリの画像ファイルではありません');
  const grid = d.depth ? readGrid(d.depth) : null;
  const set = uid(), name = String(d.name || '取り込んだ画像').slice(0, 40), list = [], bufs = [];
  for (const i of d.items) {
    const buf = Uint8Array.from(atob(i.png), c => c.charCodeAt(0)).buffer;
    URL.revokeObjectURL((await readImage(buf)).src);
    list.push({ id: uid(), set, name, w: i.w, h: i.h, crop: [0, 0, 0, 0], pts: i.pts.map(({ x, y, lat, lng }) => ({ x, y, lat, lng })) });
    bufs.push(buf);
  }
  if (grid) list[0].grid = grid.meta;
  // 同じ名前のものは入れ替える
  const old = overlays.filter(o => o.set && o.name === name), next = [...overlays.filter(o => !old.includes(o)), ...list];
  await store('tiles', 'readwrite', s => { old.forEach(o => { s.delete('overlay/' + o.id); s.delete('overlay/' + o.id + '/d'); }); if (grid) s.put(grid.g.buffer, 'overlay/' + list[0].id + '/d'); list.forEach((o, k) => s.put(bufs[k], 'overlay/' + o.id)); s.put(next, 'overlays'); });
  for (const { id } of old) { const l = imgLayers.get(id); if (l) { l.remove(); URL.revokeObjectURL(l.url); imgLayers.delete(id); } }
  old.forEach(o => ownGrids.delete(o.id));
  if (grid) ownGrids.set(list[0].id, grid.g);
  overlays = next;
  opt.img = $('imgOn').checked = true;
  pref('opt', opt);
  await showImages();
  $('layers').close();
  gotoImage(list[0]);
  setLake();
  showDepth();
  toast(`「${name}」を取り込みました`);
}
async function addImages(files) {
  const added = [];
  for (const f of files) {
    try {
      if (/\.json$/i.test(f.name)) { await addSet(f); continue; }
      let buf = await f.arrayBuffer();
      const im = await readImage(buf), k = Math.min(1, 3000 / Math.max(im.naturalWidth, im.naturalHeight));
      let w = im.naturalWidth, h = im.naturalHeight;
      if (k < 1) { // 大きすぎる画像は、動作が重くならない大きさにする
        const cv = document.createElement('canvas');
        w = cv.width = Math.round(w * k); h = cv.height = Math.round(h * k);
        cv.getContext('2d').drawImage(im, 0, 0, w, h);
        buf = await (await new Promise(r => cv.toBlob(r, 'image/jpeg', .9))).arrayBuffer();
      }
      URL.revokeObjectURL(im.src);
      const n = Math.max(0, ...overlays.map(o => +(/^画像(\d+)$/.exec(o.name) || [])[1] || 0)) + 1;
      const o = { id: uid(), name: '画像' + n, w, h, crop: pref('imgCrop') || [0, 0, 0, 0], pts: [] };
      await store('tiles', 'readwrite', s => { s.put(buf, 'overlay/' + o.id); s.put([...overlays, o], 'overlays'); });
      overlays.push(o);
      added.push(o);
    } catch (e) { alert(`${f.name}: ${e.message || '保存できませんでした。端末の空き容量を確認してください。'}`); }
  }
  listImages();
  if (added.length) startAlign(added[0]);
}

/* ---------- 位置合わせ: 切り取り → 画像の目印 → 地図の目印 を2か所以上 ---------- */
async function startAlign(o) {
  endAlign();
  const buf = await store('tiles', 'readonly', s => s.get('overlay/' + o.id));
  if (!buf) return alert('画像が見つかりません');
  const im = await readImage(buf);
  aligning = { o, im, pts: [], crop: [...o.crop] };
  $('layers').close();
  $('cropTitle').textContent = `${o.name}：使う範囲`;
  ['L', 'T', 'R', 'B'].forEach((k, i) => { $('crop' + k).value = aligning.crop[i]; });
  drawCrop();
  $('crop').showModal();
}
function drawCrop() {
  const { im, crop: [l, t, r, b] } = aligning, cv = $('cropView'), k = Math.min(1, 900 / im.naturalHeight), g = cv.getContext('2d');
  cv.width = im.naturalWidth * k; cv.height = im.naturalHeight * k;
  g.drawImage(im, 0, 0, cv.width, cv.height);
  g.fillStyle = '#04181fb0';
  const W = cv.width, H = cv.height;
  g.fillRect(0, 0, W, t * H); g.fillRect(0, H - b * H, W, b * H);
  g.fillRect(0, t * H, l * W, H * (1 - t - b)); g.fillRect(W - r * W, t * H, r * W, H * (1 - t - b));
}
function pickOnImage() {
  const a = aligning, n = a.pts.length;
  $('pickTitle').textContent = `${n + 1}か所目：画像`;
  $('pickMsg').textContent = n ? '1か所目からなるべく離れた目印を、十字に合わせてください。' : '橋や岬の先など、地図でも分かる目印を十字に合わせてください。指で動かし、広げて拡大できます。';
  $('alignBar').hidden = true;
  $('pick').showModal();
  const { im } = a, b = [[-im.naturalHeight, 0], [0, im.naturalWidth]];
  if (imgMap) imgMap.remove();
  imgMap = L.map('pickMap', { crs: L.CRS.Simple, zoomControl: false, attributionControl: false, minZoom: -4, maxZoom: 3, zoomSnap: .25 });
  L.imageOverlay(im.src, b).addTo(imgMap);
  for (const p of a.pts) L.circleMarker([-p.y, p.x], { radius: 9, color: '#ff6a13', weight: 4, fill: false }).addTo(imgMap);
  imgMap.fitBounds(b, { animate: false });
}
function pickOnMap() {
  setFollow(false);
  $('alignText').textContent = `${aligning.pts.length + 1}か所目：同じ場所を、地図の十字に合わせてください`;
  alignButtons(['決定', takeMapPoint, 'primary'], ['画像に戻る', pickOnImage], ['やめる', endAlign]);
}
function alignButtons(...btns) {
  $('alignBtns').replaceChildren(...btns.map(([t, f, c]) => Object.assign(document.createElement('button'), { textContent: t, onclick: f, className: c || '' })));
  $('alignBar').hidden = false;
}
async function takeMapPoint() {
  const a = aligning, c = map.getCenter();
  a.pts.push({ ...a.at, lat: c.lat, lng: c.lng });
  if (a.pts.length < 2) return pickOnImage();
  const [p, q] = a.pts;
  if (a.pts.length === 2 && map.distance([p.lat, p.lng], [q.lat, q.lng]) < 5) {
    a.pts.pop();
    return alert('1か所目と同じ場所です。地図を動かして、2か所目の目印を十字に合わせてください。');
  }
  // 仮に置いて、重なりを見てもらう
  a.before ||= { pts: a.o.pts, crop: a.o.crop };
  Object.assign(a.o, { pts: [...a.pts], crop: a.crop });
  if (!opt.img) { opt.img = true; $('imgOn').checked = true; pref('opt', opt); }
  await showImage(a.o);
  gotoImage(a.o);
  const f = fitImage(a.pts);
  $('alignText').textContent = '重なりを確かめてください' + (a.pts.length > 2 ? `（目印のずれ 約${Math.max(1, Math.round(f.err))}m）` : '');
  alignButtons(['完了', finishAlign, 'primary'], ['目印を足す', pickOnImage], ['やり直す', () => { a.pts = []; pickOnImage(); }], ['やめる', endAlign]);
}
async function finishAlign() {
  try { await saveOverlays(); } catch { return alert('保存できませんでした。端末の空き容量を確認してください。'); }
  pref('imgCrop', aligning.crop);
  aligning.before = null;
  const next = overlays.find(o => o.pts.length < 2);
  endAlign();
  toast(next ? `保存しました。次は「表示」→「${next.name}」です` : '画像の位置を保存しました');
}
function endAlign() {
  const a = aligning;
  if (!a) return;
  aligning = null;
  $('alignBar').hidden = true;
  URL.revokeObjectURL(a.im.src);
  if (a.before) { Object.assign(a.o, a.before); showImage(a.o); }
}
async function initOverlay() {
  $('imgOn').checked = opt.img;
  $('imgOpacity').value = opt.imgOpacity;
  $('imgOn').onchange = e => { opt.img = e.target.checked; pref('opt', opt); showImages(); setLake(); showDepth(); };
  $('imgOpacity').oninput = e => { opt.imgOpacity = +e.target.value; pref('opt', opt); for (const l of imgLayers.values()) l.setOpacity(opt.imgOpacity); };
  $('imgAdd').onclick = () => $('imgFile').click();
  $('imgFile').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await addImages(f); };
  ['L', 'T', 'R', 'B'].forEach((k, i) => { $('crop' + k).oninput = e => { aligning.crop[i] = +e.target.value; drawCrop(); }; });
  let go = false;
  $('cropGo').onclick = () => { go = true; $('crop').close(); pickOnImage(); };
  $('crop').addEventListener('close', () => { if (!go) endAlign(); go = false; });
  let picked = false;
  $('pickGo').onclick = () => {
    const a = aligning, c = imgMap.getCenter(), x = c.lng, y = -c.lat;
    if (x < 0 || y < 0 || x > a.o.w || y > a.o.h) return alert('十字を画像の上に合わせてください。');
    if (a.pts.some(p => Math.hypot(p.x - x, p.y - y) < Math.max(a.o.w, a.o.h) * .1)) return alert('前の目印に近すぎます。もっと離れた場所を選んでください。');
    a.at = { x, y };
    picked = true;
    $('pick').close();
    pickOnMap();
  };
  $('pick').addEventListener('close', () => { if (!picked) endAlign(); picked = false; });
  overlays = await store('tiles', 'readonly', s => s.get('overlays')) || [];
  for (const o of overlays) if (o.grid) {
    const b = await store('tiles', 'readonly', s => s.get('overlay/' + o.id + '/d'));
    if (b && b.byteLength === o.grid.w * o.grid.h) ownGrids.set(o.id, new Uint8Array(b));
  }
  setLake();
  showDepth();
  listImages();
  await showImages();
}
