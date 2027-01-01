// 風・気温・雨の予報(Open-Meteo)と、雨雲の動き(気象庁ナウキャスト)。
// 予報の取得では見ている場所が外部へ送られるため、利用者が使うと選ぶまで通信しない。位置は約5km単位に丸める。
const WX_API = 'https://api.open-meteo.com/v1/forecast', RAIN = 'https://www.jma.go.jp/bosai/jmatile/data/nowc/';
const WX_FRESH = 30 * 60e3, FC_FRESH = 2 * 3600e3, SLOT = 3 * 3600e3, RAIN_FRESH = 5 * 60e3, HOUR = 3600e3;
const WX_NAME = { 0: '快晴', 1: '晴れ', 2: '薄曇り', 3: '曇り', 45: '霧', 48: '霧', 51: '霧雨', 53: '霧雨', 55: '霧雨', 56: '霧雨', 57: '霧雨', 61: '小雨', 63: '雨', 65: '強い雨', 66: '冷たい雨', 67: '冷たい雨', 71: '小雪', 73: '雪', 75: '強い雪', 77: '雪', 80: 'にわか雨', 81: 'にわか雨', 82: '強い雨', 85: 'にわか雪', 86: 'にわか雪', 95: '雷雨', 96: '雷雨', 99: '雷雨' };
const windColor = v => fcCss('wind', v);
// 矢印は風が吹いていく向き
const windArrow = (d, v, px, col = windColor(v)) => `<svg width="${px}" height="${px}" viewBox="0 0 24 24" style="transform:rotate(${(d + 180) % 360}deg)" aria-hidden="true"><path d="M12 2 19 13H14.5V22H9.5V13H5Z" fill="${col}" stroke="${col === '#fff' ? '#3a4046' : '#fff'}" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"/></svg>`;
const jst = (t, o) => new Date(t).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', ...o });
const jstTime = t => jst(t, { hour: 'numeric', minute: '2-digit' });
const wxSnap = (v, s = .05) => +(Math.round(v / s) * s).toFixed(2);

let wxPlaces = {}, wxSeq = 0, wxFail = false, wxJob = '', wxFailAt = 0, wxTimer = 0;
const fcPts = new Map();
let windLayer = null, flowLayer = null, fieldLayer = null, rainFrames = [], rainAt = 0, rainLayer = null, rainIdx = -1, rainSeq = 0, playTimer = 0, fcSel = 0;

async function wxFetch(url) {
  const a = new AbortController(), t = setTimeout(() => a.abort(), 15000);
  try { const r = await fetch(url, { signal: a.signal, referrerPolicy: 'no-referrer' }); if (r.ok) return await r.json(); const e = Error(r.status); if (r.status === 429) { e.busy = true; const m = await r.text().catch(() => ''); e.until = Date.now() + (/hourly/i.test(m) ? HOUR - Date.now() % HOUR + 60e3 : /daily/i.test(m) ? 6 * HOUR : 62e3); } throw e; } finally { clearTimeout(t); }
}
const wxKey = () => { const c = map.getCenter().wrap(); return wxSnap(c.lat) + ',' + wxSnap(c.lng); };
// 今の時刻を含む1時間の番号。予報の範囲外なら -1
const wxIndex = (t, now = Date.now()) => { const i = Math.floor((now / 1000 - t[0]) / (t[1] - t[0])); return i >= 0 && i < t.length ? i : -1; };

/* ---------- 今いる所の予報 ---------- */
async function loadWx(force) {
  if (!opt.wx) return;
  const k = wxKey(), p = wxPlaces[k];
  drawWx();
  if (!force && p && Date.now() - p.at < WX_FRESH) return;
  if (!force && Date.now() - wxFailAt < 60e3) return; // 圏外で何度も取りに行かない
  if (wxJob === k) return;
  wxJob = k;
  const n = ++wxSeq, [la, lo] = k.split(',');
  try {
    const j = await wxFetch(`${WX_API}?latitude=${la}&longitude=${lo}&hourly=temperature_2m,precipitation,precipitation_probability,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&timezone=Asia%2FTokyo&timeformat=unixtime&forecast_days=3&cell_selection=nearest`);
    const h = j.hourly;
    wxPlaces[k] = { at: Date.now(), t: h.time, temp: h.temperature_2m, rain: h.precipitation, prob: h.precipitation_probability, code: h.weather_code, ws: h.wind_speed_10m, wd: h.wind_direction_10m, wg: h.wind_gusts_10m };
    const keep = Object.entries(wxPlaces).sort((a, b) => b[1].at - a[1].at).slice(0, 12);
    wxPlaces = Object.fromEntries(keep);
    pref('wx', wxPlaces);
    wxFailAt = 0;
    if (n === wxSeq) wxFail = false;
  } catch { wxFailAt = Date.now(); if (n === wxSeq) wxFail = true; }
  if (wxJob === k) wxJob = '';
  if (n === wxSeq) drawWx();
}
const num = (v, d = 0) => v == null ? '--' : v.toFixed(d);
function drawWx() {
  const p = opt.wx && wxHere(), i = p ? wxIndex(p.t) : -1, chip = $('wx');
  if (i < 0) chip.innerHTML = `<b>天気</b>${opt.wx ? `<small>${wxFail ? '取得できません' : p ? '予報が古い' : '取得中'}</small>` : ''}`;
  else {
    chip.innerHTML = `${p.ws[i] == null ? '' : windArrow(p.wd[i], p.ws[i], 30)}<span><b><i>${p.ws[i] == null ? '--' : dirName(p.wd[i])} </i>${num(p.ws[i], 1)} m/s</b><small>${num(p.temp[i])}℃ ${WX_NAME[p.code[i]] || ''}${Date.now() - p.at > 3 * HOUR ? `（${jst(p.at, { hour: 'numeric' })}取得）` : ''}</small></span>`;
  }
  $('wxBody').hidden = !opt.wx;
  $('wxMsg').textContent = !opt.wx ? (wantFc ? '予報を表示するには、上の項目をオンにしてください。' : '') : !p ? (wxFail ? '予報を取得できませんでした。電波のある場所で「更新」を押してください。' : '予報を取得しています。')
    : `${jst(p.at, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}に${p.h3 ? '保存' : '取得'}した、画面の中心付近の予報です${p.h3 ? '（3時間ごと）' : ''}。${wxFail ? '今は通信できないため、更新できません。' : ''}${i < 0 ? '期限が過ぎているため表示できません。' : ''}`;
  if (i < 0) { $('wxTable').innerHTML = ''; return; }
  if (!$('weather').open) return;
  const cols = [];
  for (let k = i; k < p.t.length - 1 && cols.length < 48; k++) cols.push(k);
  const row = (name, f) => `<tr><th scope="row">${name}</th>${cols.map(k => `<td>${f(k)}</td>`).join('')}</tr>`;
  const hr = k => +jst(p.t[k] * 1000, { hour: 'numeric', hourCycle: 'h23' }).replace(/\D/g, '');
  // 雨量・降水確率・突風は「その時刻までの1時間」の値なので、次の時刻の値をその時間帯に当てる
  $('wxTable').innerHTML = `<table>${row('時刻', k => `${k === i || hr(k) === 0 ? `<i>${jst(p.t[k] * 1000, { month: 'numeric', day: 'numeric' })}</i>` : ''}${hr(k)}時`)}${row('天気', k => WX_NAME[p.code[k]] || '--')}${row('気温 ℃', k => num(p.temp[k]))}${row(p.h3 ? '雨 mm/3h' : '雨 mm', k => p.rain[k + 1] > 0 ? `<b class="wet">${num(p.rain[k + 1], 1)}</b>` : num(p.rain[k + 1]))}${p.h3 ? '' : row('降水確率 %', k => num(p.prob[k + 1]))}${row('風向', k => p.wd[k] == null ? '--' : windArrow(p.wd[k], p.ws[k], 26) + `<br>${dirName(p.wd[k])}`)}${row('風速 m/s', k => p.ws[k] == null ? '--' : `<b class="spd" style="border-color:${windColor(p.ws[k])}">${num(p.ws[k], 1)}</b>`)}${row('突風 m/s', k => num(p.wg[k + 1], 1))}</table>`;
}

/* ---------- 予報レイヤ（風速・気温・降水量） ---------- */
const wxMode = () => !!(opt.wx && opt.fc);
function initFc() { // app.js が地図を描く前に呼ぶ。前の版の設定を引き継ぐ
  if (opt.fc === undefined) { opt.fc = opt.wind ? 'wind' : ''; opt.arrow = opt.windLast === 'arrow'; opt.flow = !opt.arrow; }
  for (const [k, v] of Object.entries({ flow: true, arrow: false, fcNum: false, fcSmooth: true, fcSea: false })) if (opt[k] === undefined) opt[k] = v;
  try { localStorage.removeItem('windPts'); } catch { /* 使えない時は何もしない */ }
  for (const [k, w] of pref('fcPts') || []) fcPts.set(k, w);
  markMode();
}
const markMode = () => { const c = $('map').classList; c.toggle('wxmode', wxMode()); c.toggle('wxsea', !!opt.fcSea); };
function fcStepDeg() {
  const s = map.getSize(), gap = Math.max(54, Math.sqrt(s.x * s.y / 55)), px = 256 * 2 ** map.getZoom() / 360;
  return [.05, .1, .15, .2, .25, .3, .4, .5, .75, 1, 1.5, 2, 3, 5].find(v => v * px >= gap) || 10;
}
const fcKey = (la, lo, step) => (la * step).toFixed(2) + ',' + (lo * step).toFixed(2);
function fcGrid(step, ring) { // 面をなめらかにつなぐため、画面の1つ外側の点まで使う
  const b = map.getBounds(), out = [];
  for (let la = Math.floor(b.getSouth() / step) - ring; la <= Math.ceil(b.getNorth() / step) + ring; la++)
    for (let lo = Math.floor(b.getWest() / step) - ring; lo <= Math.ceil(b.getEast() / step) + ring; lo++) out.push([la, lo]);
  return out;
}
let fcFailAt = 0, fcJob = '', fcBusy = 0, fcRetry = 0; // fcBusy: 取り過ぎで断られた時の、取り直せる時刻
async function loadFc() {
  drawFc();
  if (!wxMode() || Date.now() - fcFailAt < 60e3 || Date.now() < fcBusy) return;
  const now = Date.now(), step = fcStepDeg(), need = fcGrid(step, 1).map(p => fcKey(...p, step)).filter(k => !fcPts.has(k) || now - fcPts.get(k).at > FC_FRESH).filter(k => { const s = packFor(...k.split(',').map(Number), now); return !s || now - s.p.at > FC_FRESH || s.g.step > step; }).slice(0, 260), job = need.join('|');
  if (!need.length || job === fcJob) return;
  fcJob = job;
  try {
    const j = await wxPoints(need);
    j.forEach(({ hourly: h }, i) => { fcPts.delete(need[i]); fcPts.set(need[i], { at: now, t0: h.time[0], ws: h.wind_speed_10m, wd: h.wind_direction_10m, tp: h.temperature_2m, pr: h.precipitation }); });
    while (fcPts.size > 1500) fcPts.delete(fcPts.keys().next().value);
    pref('fcPts', [...fcPts].slice(-260)); // 圏外で直前の範囲を見られるように残す
    fcFailAt = 0;
    fcBusy = 0;
  } catch (e) { fcFailAt = Date.now(); fcBusy = e.until || 0; clearTimeout(fcRetry); if (fcBusy) fcRetry = setTimeout(loadFc, fcBusy - Date.now() + 500); } // 取り過ぎの時は、待ってから取り直す
  if (fcJob === job) fcJob = '';
  drawFc();
}
const shownTime = () => opt.rainOn && rainFrames[rainIdx] ? rainFrames[rainIdx].t : Math.max(fcSel, Date.now());
const livePt = (w, kind, at) => { // 降水量は「その時刻までの3時間」の値なので、次の値をその時間帯に当てる
  const i = Math.floor((at - w.t0 * 1000) / SLOT), v = i < 0 || i >= w.ws.length ? null : kind === 'wind' ? w.ws[i] : kind === 'dir' ? w.wd[i] : kind === 'temp' ? w.tp[i] : w.pr[i + 1];
  return v == null ? NaN : v;
};
function fcSrc(key, at) { // その地点の予報の出どころ。通信で得た値と保存した値の、新しい方を使う
  const w = fcPts.get(key), live = w && livePt(w, 'wind', at) === livePt(w, 'wind', at) ? w : null, s = packFor(...key.split(',').map(Number), at);
  return live && (!s || live.at >= s.p.at) ? { at: live.at, w: live } : s ? { at: s.p.at, s } : null;
}
function fcAt(key, kind, at) {
  const r = fcSrc(key, at);
  return !r ? NaN : r.w ? livePt(r.w, kind, at) : packVal(r.s, kind, at);
}

/* ---------- 地図と一緒に保存する予報 ---------- */
// 範囲の中は細かい格子、周囲 約80km は粗い格子で7日分を持つ。画像と同じ保存領域に 'fc:範囲のid' で入れる
const PACK = { wind: ['wind_speed_10m', 10], dir: ['wind_direction_10m', 1], temp: ['temperature_2m', 10], rain: ['precipitation', 10], gust: ['wind_gusts_10m', 10], code: ['weather_code', 1] };
let packs = [], packBusy = false;
const wxUsed = []; // 直近の取得地点数。1分の上限に当たらないよう間を空ける
async function wxPoints(keys, more = '') {
  const ll = keys.map(k => k.split(','));
  wxUsed.push([Date.now(), keys.length]);
  const j = [].concat(await wxFetch(`${WX_API}?latitude=${ll.map(p => p[0])}&longitude=${ll.map(p => p[1])}&hourly=wind_speed_10m,wind_direction_10m,temperature_2m,precipitation${more}&temporal_resolution=hourly_3&wind_speed_unit=ms&timeformat=unixtime&timezone=Asia%2FTokyo&forecast_days=7&cell_selection=nearest`));
  if (j.length !== keys.length) throw Error('地点数が合わない');
  return j;
}
const padBox = (b, d = .75) => ({ n: b.n + d, s: b.s - d, w: b.w - d, e: b.e + d });
function packGrids(b) {
  const fit = (b, steps, max) => {
    for (const step of steps) {
      const a0 = Math.floor(b.s / step), b0 = Math.floor(b.w / step), na = Math.ceil(b.n / step) - a0 + 1, nb = Math.ceil(b.e / step) - b0 + 1;
      if (na * nb <= max || step === steps[steps.length - 1]) return { step, a0, b0, na, nb };
    }
  };
  return [fit(b, [.05, .1, .15, .2, .25, .5, 1, 2, 5], 80), fit(padBox(b), [.25, .5, 1, 2, 5], 120)];
}
const packKeys = g => Array.from({ length: g.na * g.nb }, (_, i) => fcKey(g.a0 + Math.floor(i / g.nb), g.b0 + i % g.nb, g.step));
function packFor(lat, lng, at) { // この地点と時刻を含む保存済みの予報。細かい格子を優先し、3時間以上古ければ新しい方にする
  let best = null, top = -1;
  for (const p of packs) {
    const i = Math.floor((at - p.t0 * 1000) / SLOT);
    if (i < 0 || i >= p.n) continue;
    p.g.forEach((g, fine) => {
      const y = lat / g.step - g.a0, x = lng / g.step - g.b0, score = p.at + (fine ? 0 : SLOT);
      if (score > top && y > -1e-6 && x > -1e-6 && y < g.na - 1 + 1e-6 && x < g.nb - 1 + 1e-6) { top = score; best = { p, g, x: Math.max(0, x), y: Math.max(0, y) }; }
    });
  }
  return best;
}
function packVal({ p, g, x, y }, kind, at) {
  const i = Math.floor((at - p.t0 * 1000) / SLOT) + (kind === 'rain' ? 1 : 0), k = kind === 'dir' ? 'wind' : kind;
  if (i < 0 || i >= p.n) return NaN;
  const a = Math.min(g.na - 1, Math.floor(y + 1e-6)), b = Math.min(g.nb - 1, Math.floor(x + 1e-6)), ty = Math.max(0, y - a), tx = Math.max(0, x - b);
  const val = (n, c) => { const v = g.d[n][c * p.n + i]; return v === -32768 ? NaN : v / PACK[n][1]; };
  let s = 0, u = 0, w = 0, near = NaN, most = 0;
  for (const [da, db, t] of [[0, 0, (1 - ty) * (1 - tx)], [0, 1, (1 - ty) * tx], [1, 0, ty * (1 - tx)], [1, 1, ty * tx]]) {
    if (t < 1e-5) continue;
    const c = (a + da) * g.nb + b + db, v = val(k, c);
    if (t > most) { most = t; near = v; }
    s += v * t;
    if (kind === 'dir') { const r = val('dir', c) * Math.PI / 180; u += v * Math.sin(r) * t; w += v * Math.cos(r) * t; }
  }
  return kind === 'code' ? near : kind === 'dir' ? (Math.atan2(u, w) * 180 / Math.PI + 360) % 360 : s;
}
async function loadPacks() {
  packs = await store('tiles', 'readonly', s => s.getAll(IDBKeyRange.bound('fc:', 'fc;'))).catch(() => []) || [];
  drawFc(); drawWx();
}
const packOf = id => packs.find(p => p.id === id);
const wait = ms => new Promise(r => setTimeout(r, ms));
// 戻り値: 失敗の説明。うまくいけば ''
async function savePacks(list, say, stop = () => false) {
  const got = new Map();
  for (const [n, a] of list.entries()) {
    const g = packGrids(a.b), keys = g.map(packKeys), need = [...new Set(keys.flat())].filter(k => !got.has(k)), head = list.length > 1 ? `${n + 1}/${list.length} ` : '';
    for (let i = 0, tries = 0; i < need.length;) {
      const part = need.slice(i, i + 100);
      while (!stop()) {
        while (wxUsed.length && Date.now() - wxUsed[0][0] > 61e3) wxUsed.shift();
        if (wxUsed.reduce((s, u) => s + u[1], 0) + part.length <= 500) break;
        say(`${head}1分あたりの取得数の上限に合わせて待っています…`);
        await wait(1000);
      }
      if (stop()) return '予報の保存を中止しました。';
      say(`${head}「${a.name}」の予報を保存しています…`);
      try {
        (await wxPoints(part, ',wind_gusts_10m,weather_code')).forEach((j, k) => got.set(part[k], j.hourly));
        i += part.length;
      } catch (e) {
        if (e.busy && e.until - Date.now() > 120e3) return `予報サービスの取得数の上限に達しました。${jst(e.until + 60e3, { hour: 'numeric', minute: '2-digit' })}以降にもう一度お試しください。`;
        if (++tries > 2 || !navigator.onLine) return '予報を取得できませんでした。電波のある場所で「予報だけ更新」を押してください。';
        if (e.busy) wxUsed.push([Date.now(), 500]); else await wait(1500);
      }
    }
    const h0 = got.get(keys[0][0]), len = h0.time.length;
    const p = { id: a.id, at: Date.now(), t0: h0.time[0], n: len, g: g.map((q, m) => ({ ...q, d: Object.fromEntries(Object.entries(PACK).map(([k, [name, mul]]) => {
      const out = new Int16Array(keys[m].length * len);
      keys[m].forEach((key, c) => { const v = got.get(key)[name]; for (let t = 0; t < len; t++) out[c * len + t] = v[t] == null ? -32768 : Math.round(v[t] * mul); });
      return [k, out];
    })) })) };
    try { await store('tiles', 'readwrite', s => s.put(p, 'fc:' + a.id)); } catch { return '端末の空き容量が足りず、予報を保存できませんでした。'; }
    packs = packs.filter(o => o.id !== a.id).concat(p);
  }
  fcFailAt = 0;
  drawFc(); drawWx();
  return '';
}
async function refreshPacks() {
  const say = t => { for (const e of document.querySelectorAll('.fcMsg')) e.textContent = t; };
  if (packBusy) return;
  if (job) return say('地図の保存が終わってから押してください。');
  if (!opt.wx) return say('先に「天気」で「風・気温・雨の予報を使う」をオンにしてください。');
  if (!areas.length) return say('保存した範囲がありません。先に「地図を保存」で範囲を保存してください。');
  const c = map.getCenter(), here = a => c.lat < a.b.n && c.lat > a.b.s && c.lng > a.b.w && c.lng < a.b.e;
  const list = areas.filter(a => !packOf(a.id) || Date.now() - packOf(a.id).at > WX_FRESH).sort((a, b) => here(b) - here(a)); // 今見ている範囲から
  if (!list.length) return say('保存した範囲の予報は最新です（30分以内に取得）。');
  const lock = on => { packBusy = on; for (const b of document.querySelectorAll('.fcUpd')) b.disabled = on; };
  lock(true);
  let bad;
  try { bad = await savePacks(list, say); } catch { bad = '予報を保存できませんでした。'; }
  lock(false);
  say(bad || `${list.length}か所の予報を更新しました。圏外でも${jst(Date.now() + 6 * 24 * HOUR, { month: 'numeric', day: 'numeric' })}まで見られます。`);
  loadAreas();
}
function wxHere() { // 画面の中心の予報。保存した予報の方が新しいか、他にない時はそちらを使う
  const k = wxKey(), p = wxPlaces[k], [la, lo] = k.split(',').map(Number), now = Date.now(), s = packFor(la, lo, now);
  if (!s || (p && wxIndex(p.t) >= 0 && p.at >= s.p.at - HOUR)) return p; // 1時間ごとの詳しい予報を優先する
  const t = Array.from({ length: s.p.n }, (_, i) => s.p.t0 + i * SLOT / 1000), all = (kind, back = 0) => t.map(x => { const v = packVal(s, kind, (x - back) * 1000); return v === v ? v : null; });
  const g = all('gust'); // 突風は各時刻の直前1時間の値なので、その時間帯の前後の大きい方を使う
  return { at: s.p.at, h3: true, t, temp: all('temp'), rain: all('rain', SLOT / 1000), code: all('code'), ws: all('wind'), wd: all('dir'), wg: g.map((v, i) => Math.max(v ?? 0, g[i - 1] ?? 0) || null) };
}
function drawFc() {
  if (windLayer) { windLayer.remove(); windLayer = null; }
  const on = wxMode(), k = opt.fc, flow = on && k === 'wind' && opt.flow;
  if (flowLayer && !flow) { flowLayer.remove(); flowLayer = null; }
  drawKey();
  if (!on || opt.rainOn) { if (fieldLayer) { fieldLayer.remove(); fieldLayer = null; } } // 雨雲と重ねる時は、色が混ざらないよう面を消す
  if (!on) return;
  const at = shownTime(), view = fcStepDeg(), cells = fcGrid(view, 0).map(p => fcKey(...p, view));
  let step = view;
  if (packs.length && !cells.some(q => (fcSrc(q, at) || {}).w)) // 保存した予報だけの時は、広い縮尺でも保存した格子の細かさで描く
    step = Math.min(view, [.25, .5, 1, 2, 5].find(v => v * 256 * 2 ** map.getZoom() / 360 >= 12) || 5);
  if (!opt.rainOn) {
    const cv = document.createElement('canvas'), b = paintField(cv, k, step, (la, lo) => fcAt(fcKey(la, lo, step), k, at), opt.fcSmooth, fcFailAt || !navigator.onLine ? 1 : 3), old = fieldLayer;
    fieldLayer = b ? L.svgOverlay(cv, b, { pane: 'field', interactive: false }).addTo(map) : null;
    if (old) { old.getElement().width = 0; old.remove(); }
  }
  if (flow) {
    if (!flowLayer) flowLayer = new FlowLayer().addTo(map);
    flowLayer.setWind(step, (la, lo) => { const q = fcKey(la, lo, step), v = fcAt(q, 'wind', at), r = fcAt(q, 'dir', at) * Math.PI / 180; return v === v && r === r ? [-v * Math.sin(r), -v * Math.cos(r)] : null; });
  }
  if (k === 'wind' ? opt.arrow : opt.fcNum) {
    const px = 256 * 2 ** map.getZoom() / 360 * step, skip = Math.max(1, Math.ceil(62 / px)), ms = [];
    for (const [la, lo] of fcGrid(step, 0)) {
      if (la % skip || lo % skip) continue;
      const q = fcKey(la, lo, step), v = fcAt(q, k, at), d = fcAt(q, 'dir', at);
      if (v !== v || (k === 'wind' && d !== d)) continue;
      const html = k === 'wind' ? `${windArrow(d, v, 26, '#fff')}<b>${Math.round(v)}</b>` : `<b>${k === 'rain' ? (v < .1 ? '' : v.toFixed(v < 10 ? 1 : 0)) : Math.round(v)}</b>`;
      ms.push(L.marker([la * step, lo * step], { pane: 'wind', interactive: false, keyboard: false, icon: L.divIcon({ className: 'windmark', iconSize: [44, k === 'wind' ? 42 : 18], html }) }));
    }
    windLayer = L.layerGroup(ms).addTo(map);
  }
  const now = Date.now(), got = (step < view ? fcGrid(step, 0).map(p => fcKey(...p, step)) : cells).map(q => fcSrc(q, at)).filter(Boolean), note = $('windNote');
  const old = got.length ? Math.min(...got.map(r => r.at)) : 0, age = now - old, when = jst(old, { month: 'numeric', day: 'numeric', hour: 'numeric' });
  note.classList.toggle('old', !!got.length && age > 12 * HOUR);
  note.textContent = !got.length ? (at - now > HOUR && cells.some(q => fcSrc(q, now)) ? 'この日時の予報は保存されていません' : now < fcBusy && navigator.onLine ? `取得数の上限に達しました。${fcBusy - now > 120e3 ? jstTime(fcBusy) + 'ごろ' : '1分ほど待って'}取り直します` : fcFailAt || !navigator.onLine ? 'この範囲の予報は保存されていません（電波が必要です）' : '予報を取得しています')
    : age > 12 * HOUR ? `${when}に取得した古い予報です。外れやすいので注意` : age > 2.5 * HOUR || (age > HOUR && got.some(r => r.s)) || (fcFailAt && age > 60e3) ? `${when}に取得した予報です` : '';
}
function drawKey() { // 左の色見本
  const el = $('fcKey'), on = wxMode() && !opt.rainOn;
  el.hidden = !on;
  if (!on) return;
  const room = ($('fcTimes').offsetHeight ? $('fcTimes').getBoundingClientRect().top : $('map').getBoundingClientRect().bottom - 110) - el.getBoundingClientRect().top - 34, tall = innerHeight > 480;
  const f = FC[opt.fc], fit = tall ? Math.floor(room / 15) : 99; // 置ける高さに合わせて目盛りを間引く
  const t = f.ticks.length <= fit ? f.ticks : f.ticks.filter((v, i) => i % 2 === (f.ticks.length - 1) % 2);
  const c = t.map(v => fcCss(opt.fc, v)), n = t.length;
  const grad = d => `linear-gradient(${d},${c.map((x, i) => opt.fcSmooth ? `${x} ${((i + .5) / n * 100).toFixed(1)}%` : `${x} ${(i / n * 100).toFixed(1)}% ${((i + 1) / n * 100).toFixed(1)}%`).join(',')})`;
  el.innerHTML = `<small>${f.unit.replace('/3h', '<br>/3h')}</small><div style="--v:${grad('to bottom')};--h:${grad('to right')}">${t.map(v => `<span>${v}</span>`).join('')}</div>`;
}
// 下の時刻と日付
const slotOf = t => Math.floor((t + 9 * HOUR) / SLOT) * SLOT - 9 * HOUR; // 日本時間の3時間区切り
function setSlot(t) {
  const now = slotOf(Date.now()), day0 = slotOf(Date.now() - (Date.now() + 9 * HOUR) % (24 * HOUR));
  t = Math.max(now, Math.min(day0 + 7 * 24 * HOUR - (opt.fc === 'rain' ? 2 : 1) * SLOT, t));
  fcSel = t === now ? 0 : t;
  drawFc(); drawBar();
}
function drawTimes() {
  const now = slotOf(Date.now()), sel = slotOf(Math.max(fcSel, Date.now())), day = t => t - (t + 9 * HOUR) % (24 * HOUR), d0 = day(now), ds = day(sel);
  const btn = (t, txt, on, off) => `<button data-t="${t}"${on ? ' aria-current="true"' : ''}${off ? ' disabled' : ''}>${txt}</button>`;
  $('fcHours').innerHTML = btn(sel - SLOT, '−3h', 0, sel <= now) + [0, 1, 2, 3, 4, 5, 6, 7].map(i => btn(ds + i * SLOT, `${i * 3}時`, ds + i * SLOT === sel, ds + i * SLOT < now)).join('') + btn(sel + SLOT, '+3h', 0, sel + SLOT >= d0 + 7 * 24 * HOUR);
  const days = $('fcDays'), x = days.scrollLeft;
  days.innerHTML = [0, 1, 2, 3, 4, 5, 6].map(i => { const t = d0 + i * 24 * HOUR; return btn(t + (sel - ds), jst(t, { month: 'numeric', day: 'numeric', weekday: 'short' }), t === ds); }).join('');
  days.scrollLeft = x;
  const cur = days.querySelector('[aria-current]');
  if (cur && (cur.offsetLeft < days.scrollLeft || cur.offsetLeft + cur.offsetWidth > days.scrollLeft + days.clientWidth)) days.scrollLeft = cur.offsetLeft - 8;
}

/* ---------- 雨雲レーダー ---------- */
// 気象庁の雨雲の画像は偶数の縮尺(4〜10)にしか中身がない
const RainLayer = L.TileLayer.extend({ _clampZoom: z => Math.max(4, Math.min(10, z - z % 2)) });
const rainTime = s => Date.UTC(+s.slice(0, 4), s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12));
let rainFail = false;
async function loadRain() {
  if (!opt.rainOn) { stopPlay(); if (rainLayer) { rainLayer.remove(); rainLayer = null; } rainFrames = []; rainAt = 0; rainIdx = -1; drawFc(); return drawBar(); }
  if (Date.now() - rainAt < RAIN_FRESH && rainFrames.length) return;
  const n = ++rainSeq;
  drawBar();
  try {
    const [a, b] = await Promise.all(['N1', 'N2'].map(f => wxFetch(`${RAIN}targetTimes_${f}.json`)));
    if (n !== rainSeq || !opt.rainOn) return;
    const all = [...a, ...b].filter(f => f.elements.includes('hrpns')).map(f => ({ t: rainTime(f.validtime), b: f.basetime, v: f.validtime })).sort((x, y) => x.t - y.t);
    const now = Math.max(...a.map(f => rainTime(f.validtime))), old = rainFrames[rainIdx], live = !old || old.t === old.now;
    rainFrames = all.filter(f => Math.abs(f.t - now) <= HOUR && (f.t - now) % 600e3 === 0).map(f => ({ ...f, now }));
    rainAt = Date.now(); rainFail = false;
    const i = live ? -1 : rainFrames.findIndex(f => f.t === old.t);
    showRain(i >= 0 ? i : rainFrames.findIndex(f => f.t === now), true);
  } catch { if (n === rainSeq) { rainFail = true; drawBar(); } }
}
function showRain(i, force) {
  const f = rainFrames[i];
  if (!f || (i === rainIdx && !force)) return;
  rainIdx = i;
  const old = rainLayer, l = rainLayer = new RainLayer(`${RAIN}${f.b}/none/${f.v}/surf/hrpns/{z}/{x}/{y}.png`, { pane: 'rain', opacity: .65, maxZoom: 19, attribution: '<a href="https://www.jma.go.jp/bosai/nowc/" target="_blank" rel="noopener">気象庁</a>' });
  // 次の絵が出そろってから前の絵を消し、ちらつきを防ぐ
  const drop = () => { if (old) old.remove(); };
  l.once('load', drop); setTimeout(drop, 1500);
  l.addTo(map);
  drawBar(); drawFc();
}
function stopPlay() { clearInterval(playTimer); playTimer = 0; }
function drawBar() {
  const rain = opt.rainOn, fc = wxMode(), times = fc && !rain;
  for (const b of document.querySelectorAll('#wxBtns [data-fc]')) b.setAttribute('aria-pressed', fc && opt.fc === b.dataset.fc);
  $('rainBtn').setAttribute('aria-pressed', !!rain);
  const bar = $('wxBar');
  bar.hidden = !(rain || fc);
  bar.classList.toggle('fold', !!opt.barFold);
  bar.classList.toggle('times', times);
  $('wxFold').textContent = opt.barFold ? '開く' : 'たたむ';
  if (!rain && !fc) return;
  const s = $('wxTime'), f = rainFrames[rainIdx];
  s.hidden = $('wxPlay').hidden = $('rainKey').hidden = !rain;
  $('fcTimes').hidden = !times;
  $('windNote').hidden = !fc;
  if (rain) {
    s.disabled = $('wxPlay').disabled = !f;
    $('wxPlay').textContent = playTimer ? '停止' : '再生';
    s.max = Math.max(1, rainFrames.length - 1); s.value = Math.max(0, rainIdx);
    const m = f ? Math.round((f.t - f.now) / 60e3) : 0;
    $('wxWhen').textContent = !f ? (rainFail ? '雨雲を取得できません（電波が必要です）' : '雨雲を取得しています') : `雨雲 ${jstTime(f.t)}${m > 0 ? `（${m}分後の予測）` : m < 0 ? `（${-m}分前）` : Date.now() - f.t > 20 * 60e3 ? '（更新できていません）' : '（最新）'}`;
  } else {
    $('wxWhen').textContent = `${FC[opt.fc].name} ${jst(slotOf(shownTime()), { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric' })}`;
    drawTimes();
  }
}

let wantFc = '';
function setFc(k) { // '' で消す
  const was = wxMode();
  opt.fc = k;
  if (k) opt.fcLast = k;
  if (opt.rainOn && (k === 'temp' || k === 'rain')) { opt.rainOn = false; $('rainOn').checked = false; loadRain(); } // 雨雲と重ねられるのは風だけ
  fcFailAt = 0;
  applyFc(was);
}
function applyFc(was) {
  saveOpt(); markMode();
  document.querySelectorAll('[name=fc]').forEach(r => { r.checked = r.value === opt.fc; });
  if (was !== wxMode()) { setBase(); setOutline(); }
  drawBar(); loadFc();
}
function initWeather() {
  map.createPane('field').style.zIndex = 225;
  map.createPane('rain').style.zIndex = 262;
  map.createPane('flow').style.zIndex = 265;
  map.createPane('wind').style.zIndex = 610;
  for (const n of ['field', 'rain', 'flow', 'wind']) map.getPane(n).style.pointerEvents = 'none';
  wxPlaces = pref('wx') || {};
  loadPacks();
  for (const b of document.querySelectorAll('.fcUpd')) b.onclick = refreshPacks;
  const credit = () => map.attributionControl[opt.wx ? 'addAttribution' : 'removeAttribution']('<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>');
  for (const [id, k] of [['wxOn', 'wx'], ['rainOn', 'rainOn']]) {
    $(id).checked = !!opt[k];
    $(id).onchange = e => {
      const was = wxMode();
      opt[k] = e.target.checked; stopPlay();
      if (k === 'wx') { credit(); if (opt.wx && wantFc) opt.fc = opt.fcLast = wantFc; wantFc = ''; drawWx(); loadWx(); }
      if (k === 'rainOn') { if (opt.rainOn && opt.fc !== 'wind') opt.fc = ''; loadRain(); }
      applyFc(was);
    };
  }
  document.querySelectorAll('[name=fc]').forEach(r => { r.checked = r.value === (opt.fc || ''); r.onchange = () => setFc(r.value); });
  for (const k of ['flow', 'arrow', 'fcNum', 'fcSea']) { $(k).checked = opt[k]; $(k).onchange = e => { opt[k] = e.target.checked; saveOpt(); markMode(); drawFc(); }; }
  document.querySelectorAll('[name=fcStyle]').forEach(r => { r.checked = !!r.value === opt.fcSmooth; r.onchange = () => { opt.fcSmooth = !!r.value; saveOpt(); drawFc(); }; });
  for (const b of document.querySelectorAll('#wxBtns [data-fc]')) b.onclick = () => {
    const k = b.dataset.fc;
    if (!opt.wx) { wantFc = k; drawWx(); return openSheet('weather'); } // 位置の送信を断りなく始めない
    setFc(opt.fc === k ? '' : k);
  };
  $('weather').addEventListener('close', () => { wantFc = ''; });
  $('fcTimes').onclick = e => { const t = e.target.dataset.t; if (t) setSlot(+t); };
  $('rainBtn').onclick = () => $('rainOn').click();
  $('wxFold').onclick = () => { opt.barFold = !opt.barFold; saveOpt(); stopPlay(); drawBar(); };
  $('wxReload').onclick = () => { fcFailAt = 0; loadWx(true); loadFc(); };
  $('wx').onclick = () => { openSheet('weather'); drawWx(); };
  $('wxTime').oninput = e => { stopPlay(); showRain(+e.target.value); drawBar(); };
  $('wxPlay').onclick = () => {
    if (playTimer) stopPlay();
    else playTimer = setInterval(() => showRain((rainIdx + 1) % rainFrames.length), 900);
    drawBar();
  };
  if (opt.wx) credit();
  let mt = 0;
  map.on('resize', () => drawKey());
  map.on('moveend', () => { drawWx(); drawFc(); clearTimeout(mt); mt = setTimeout(() => { loadWx(); loadFc(); }, 700); });
  const tick = () => { if (document.hidden) { stopPlay(); return drawBar(); } loadWx(); loadRain(); drawBar(); if (wxMode()) loadFc(); };
  wxTimer = setInterval(tick, 5 * 60e3);
  document.addEventListener('visibilitychange', tick);
  addEventListener('online', () => { fcFailAt = wxFailAt = 0; tick(); });
  addEventListener('offline', () => drawFc());
  tick(); drawWx();
}
