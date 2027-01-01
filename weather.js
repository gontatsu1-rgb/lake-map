// 風・気温・雨の予報(Open-Meteo)と、雨雲の動き(気象庁ナウキャスト)。
// 予報の取得では見ている場所が外部へ送られるため、利用者が使うと選ぶまで通信しない。位置は約5km単位に丸める。
const WX_API = 'https://api.open-meteo.com/v1/forecast', RAIN = 'https://www.jma.go.jp/bosai/jmatile/data/nowc/';
const WX_FRESH = 30 * 60e3, WIND_FRESH = 60 * 60e3, RAIN_FRESH = 5 * 60e3, HOUR = 3600e3;
const WX_NAME = { 0: '快晴', 1: '晴れ', 2: '薄曇り', 3: '曇り', 45: '霧', 48: '霧', 51: '霧雨', 53: '霧雨', 55: '霧雨', 56: '霧雨', 57: '霧雨', 61: '小雨', 63: '雨', 65: '強い雨', 66: '冷たい雨', 67: '冷たい雨', 71: '小雪', 73: '雪', 75: '強い雪', 77: '雪', 80: 'にわか雨', 81: 'にわか雨', 82: '強い雨', 85: 'にわか雪', 86: 'にわか雪', 95: '雷雨', 96: '雷雨', 99: '雷雨' };
const WIND_COLOR = [[3, '#3b7dd8'], [5, '#138a72'], [8, '#a87900'], [11, '#d35400'], [1e9, '#b3261e']];
const windColor = v => WIND_COLOR.find(c => v < c[0])[1];
// 矢印は風が吹いていく向き
const windArrow = (d, v, px) => `<svg width="${px}" height="${px}" viewBox="0 0 24 24" style="transform:rotate(${(d + 180) % 360}deg)" aria-hidden="true"><path d="M12 2 19 13H14.5V22H9.5V13H5Z" fill="${windColor(v)}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"/></svg>`;
const jst = (t, o) => new Date(t).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', ...o });
const jstTime = t => jst(t, { hour: 'numeric', minute: '2-digit' });
const wxSnap = (v, s = .05) => +(Math.round(v / s) * s).toFixed(2);

let wxPlaces = {}, wxSeq = 0, wxFail = false, wxJob = '', wxFailAt = 0, wxTimer = 0;
const windPts = new Map();
let windLayer = null, flowLayer = null, rainFrames = [], rainAt = 0, rainLayer = null, rainIdx = -1, rainSeq = 0, playTimer = 0, windHour = 0;

async function wxFetch(url) {
  const a = new AbortController(), t = setTimeout(() => a.abort(), 15000);
  try { const r = await fetch(url, { signal: a.signal, referrerPolicy: 'no-referrer' }); if (!r.ok) throw Error(r.status); return await r.json(); } finally { clearTimeout(t); }
}
const wxKey = () => { const c = map.getCenter().wrap(); return wxSnap(c.lat) + ',' + wxSnap(c.lng); };
// 今の時刻を含む1時間の番号。予報の範囲外なら -1
const wxIndex = (t, now = Date.now()) => { const i = Math.floor((now / 1000 - t[0]) / 3600); return i >= 0 && i < t.length ? i : -1; };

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
  const p = opt.wx && wxPlaces[wxKey()], i = p ? wxIndex(p.t) : -1, chip = $('wx');
  if (i < 0) chip.innerHTML = `<b>天気</b>${opt.wx ? `<small>${wxFail ? '取得できません' : p ? '予報が古い' : '取得中'}</small>` : ''}`;
  else {
    chip.innerHTML = `${p.ws[i] == null ? '' : windArrow(p.wd[i], p.ws[i], 30)}<span><b>${p.ws[i] == null ? '--' : dirName(p.wd[i])} ${num(p.ws[i], 1)} m/s</b><small>${num(p.temp[i])}℃ ${WX_NAME[p.code[i]] || ''}${Date.now() - p.at > 3 * HOUR ? `（${jst(p.at, { hour: 'numeric' })}取得）` : ''}</small></span>`;
  }
  $('wxBody').hidden = !opt.wx;
  $('wxMsg').textContent = !opt.wx ? (wantWind ? '風を表示するには、上の項目をオンにしてください。' : '') : !p ? (wxFail ? '予報を取得できませんでした。電波のある場所で「更新」を押してください。' : '予報を取得しています。')
    : `${jst(p.at, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}に取得した、画面の中心付近の予報です。${wxFail ? '今は通信できないため、更新できません。' : ''}${i < 0 ? '期限が過ぎているため表示できません。' : ''}`;
  if (i < 0) { $('wxTable').innerHTML = ''; return; }
  if (!$('weather').open) return;
  const cols = [];
  for (let k = i; k < p.t.length - 1 && cols.length < 48; k++) cols.push(k);
  const row = (name, f) => `<tr><th scope="row">${name}</th>${cols.map(k => `<td>${f(k)}</td>`).join('')}</tr>`;
  const hr = k => +jst(p.t[k] * 1000, { hour: 'numeric', hourCycle: 'h23' }).replace(/\D/g, '');
  // 雨量・降水確率・突風は「その時刻までの1時間」の値なので、次の時刻の値をその時間帯に当てる
  $('wxTable').innerHTML = `<table>${row('時刻', k => `${k === i || hr(k) === 0 ? `<i>${jst(p.t[k] * 1000, { month: 'numeric', day: 'numeric' })}</i>` : ''}${hr(k)}時`)}${row('天気', k => WX_NAME[p.code[k]] || '--')}${row('気温 ℃', k => num(p.temp[k]))}${row('雨 mm', k => p.rain[k + 1] > 0 ? `<b class="wet">${num(p.rain[k + 1], 1)}</b>` : num(p.rain[k + 1]))}${row('降水確率 %', k => num(p.prob[k + 1]))}${row('風向', k => p.wd[k] == null ? '--' : windArrow(p.wd[k], p.ws[k], 26) + `<br>${dirName(p.wd[k])}`)}${row('風速 m/s', k => p.ws[k] == null ? '--' : `<b style="color:${windColor(p.ws[k])}">${num(p.ws[k], 1)}</b>`)}${row('突風 m/s', k => num(p.wg[k + 1], 1))}</table>`;
}

/* ---------- 地図の風（矢印・流れ） ---------- */
function windStep() {
  const s = map.getSize(), gap = Math.max(76, Math.sqrt(s.x * s.y / 30)), px = 256 * 2 ** map.getZoom() / 360;
  return [.05, .1, .15, .2, .3, .5, .7, 1, 1.5, 2, 3, 5].find(v => v * px >= gap) || 10;
}
const windKey = (la, lo, step) => (la * step).toFixed(2) + ',' + (lo * step).toFixed(2);
// 流れは画面の端まで補うため、画面を囲む格子点まで使う
function windGrid(step) {
  const b = map.getBounds(), [f, c] = opt.wind === 'flow' ? [Math.floor, Math.ceil] : [Math.ceil, Math.floor], out = [];
  for (let la = f(b.getSouth() / step); la <= c(b.getNorth() / step); la++)
    for (let lo = f(b.getWest() / step); lo <= c(b.getEast() / step); lo++) out.push(windKey(la, lo, step));
  return out.slice(0, 90);
}
const windOn = () => !!(opt.wx && opt.wind);
let windFailAt = 0, windJob = '';
async function loadWind() {
  drawWind();
  if (!windOn() || Date.now() - windFailAt < 60e3) return;
  const now = Date.now(), need = windGrid(windStep()).filter(k => !windPts.has(k) || now - windPts.get(k).at > WIND_FRESH);
  const job = need.join('|');
  if (!need.length || job === windJob) return;
  windJob = job;
  try {
    const ll = need.map(k => k.split(','));
    const j = [].concat(await wxFetch(`${WX_API}?latitude=${ll.map(p => p[0])}&longitude=${ll.map(p => p[1])}&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timeformat=unixtime&timezone=Asia%2FTokyo&forecast_days=3&cell_selection=nearest`));
    j.forEach((r, i) => { windPts.delete(need[i]); windPts.set(need[i], { at: now, t: r.hourly.time, ws: r.hourly.wind_speed_10m, wd: r.hourly.wind_direction_10m }); });
    pref('windPts', [...windPts].slice(-120)); // 圏外で直前の範囲を見られるように残す
    windFailAt = 0;
  } catch { windFailAt = Date.now(); }
  if (windJob === job) windJob = '';
  drawWind();
}
const shownTime = () => opt.rainOn && rainFrames[rainIdx] ? rainFrames[rainIdx].t : Date.now() + windHour * HOUR;
function windAt(key, at) {
  const w = windPts.get(key), i = w ? wxIndex(w.t, at) : -1;
  return i < 0 || w.ws[i] == null || w.wd[i] == null ? null : { v: w.ws[i], d: w.wd[i], at: w.at };
}
function drawWind() {
  if (windLayer) { windLayer.remove(); windLayer = null; }
  if (flowLayer && !(windOn() && opt.wind === 'flow')) { flowLayer.remove(); flowLayer = null; }
  if (!windOn()) return;
  const at = shownTime(), step = windStep(), pts = windGrid(step), got = pts.map(k => [k, windAt(k, at)]).filter(p => p[1]);
  if (opt.wind === 'flow') {
    if (!flowLayer) flowLayer = new FlowLayer().addTo(map);
    flowLayer.setWind(step, (la, lo) => { const w = windAt(windKey(la, lo, step), at), r = w && w.d * Math.PI / 180; return w && [-w.v * Math.sin(r), -w.v * Math.cos(r)]; });
  } else {
    windLayer = L.layerGroup(got.map(([k, w]) => L.marker(k.split(',').map(Number), { pane: 'wind', interactive: false, keyboard: false, icon: L.divIcon({ className: 'windmark', iconSize: [44, 50], html: `${windArrow(w.d, w.v, 32)}<b>${Math.round(w.v)}</b>` }) }))).addTo(map);
  }
  const old = got.length ? Math.min(...got.map(p => p[1].at)) : 0;
  $('windNote').textContent = !pts.length ? '矢印は、縮小すると表示されます。' : !got.length ? (windFailAt ? 'この範囲の風を取得できません（電波が必要です）' : '風の予報を取得しています。')
    : Date.now() - old > 2 * HOUR ? `${jst(old, { month: 'numeric', day: 'numeric', hour: 'numeric' })}に取得した予報です。` : '';
}

/* ---------- 雨雲レーダー ---------- */
// 気象庁の雨雲の画像は偶数の縮尺(4〜10)にしか中身がない
const RainLayer = L.TileLayer.extend({ _clampZoom: z => Math.max(4, Math.min(10, z - z % 2)) });
const rainTime = s => Date.UTC(+s.slice(0, 4), s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12));
let rainFail = false;
async function loadRain() {
  if (!opt.rainOn) { stopPlay(); if (rainLayer) { rainLayer.remove(); rainLayer = null; } rainFrames = []; rainAt = 0; rainIdx = -1; return drawBar(); }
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
  drawBar(); drawWind();
}
function stopPlay() { clearInterval(playTimer); playTimer = 0; }
function drawBar() {
  const rain = opt.rainOn, wind = windOn();
  $('windBtn').setAttribute('aria-pressed', wind);
  $('rainBtn').setAttribute('aria-pressed', !!rain);
  $('wxBar').classList.toggle('fold', !!opt.barFold);
  $('wxFold').textContent = opt.barFold ? '開く' : 'たたむ';
  $('wxBar').hidden = !(rain || wind);
  if (!rain && !wind) return;
  const s = $('wxTime'), f = rainFrames[rainIdx];
  s.disabled = rain && !f;
  $('wxPlay').hidden = !rain;
  $('wxPlay').disabled = !f;
  $('wxPlay').textContent = playTimer ? '停止' : '再生';
  $('rainKey').hidden = !rain;
  $('windNote').hidden = $('windKey').hidden = !wind;
  s.min = 0;
  if (rain) {
    s.max = Math.max(1, rainFrames.length - 1); s.value = Math.max(0, rainIdx);
    const m = f ? Math.round((f.t - f.now) / 60e3) : 0;
    $('wxWhen').textContent = !f ? (rainFail ? '雨雲を取得できません（電波が必要です）' : '雨雲を取得しています') : `雨雲 ${jstTime(f.t)}${m > 0 ? `（${m}分後の予測）` : m < 0 ? `（${-m}分前）` : Date.now() - f.t > 20 * 60e3 ? '（更新できていません）' : '（最新）'}`;
  } else {
    s.max = 47; s.value = windHour;
    $('wxWhen').textContent = `風の予報 ${windHour ? jst(shownTime(), { month: 'numeric', day: 'numeric', hour: 'numeric' }) : '今'}`;
  }
}

let wantWind = false;
function setWindStyle(v) {
  opt.wind = v;
  if (v) opt.windLast = v;
  saveOpt();
  document.querySelectorAll('[name=wind]').forEach(r => { r.checked = r.value === v; });
  windFailAt = 0;
  loadWind(); drawBar();
}
function initWeather() {
  map.createPane('rain').style.zIndex = 262;
  map.createPane('flow').style.zIndex = 265;
  map.createPane('wind').style.zIndex = 610;
  for (const n of ['rain', 'flow', 'wind']) map.getPane(n).style.pointerEvents = 'none';
  wxPlaces = pref('wx') || {};
  for (const [k, w] of pref('windPts') || []) windPts.set(k, w);
  const credit = () => map.attributionControl[opt.wx ? 'addAttribution' : 'removeAttribution']('<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>');
  for (const [id, k] of [['wxOn', 'wx'], ['rainOn', 'rainOn']]) {
    $(id).checked = !!opt[k];
    $(id).onchange = e => {
      opt[k] = e.target.checked; saveOpt(); stopPlay();
      if (k === 'wx') { credit(); if (opt.wx && wantWind) setWindStyle(opt.windLast || 'flow'); wantWind = false; drawWx(); loadWx(); }
      if (k === 'rainOn') loadRain(); else { loadWind(); drawBar(); }
    };
  }
  document.querySelectorAll('[name=wind]').forEach(r => {
    r.checked = r.value === (opt.wind || '');
    r.onchange = () => setWindStyle(r.value);
  });
  $('windBtn').onclick = () => {
    if (!opt.wx) { wantWind = true; drawWx(); return openSheet('weather'); } // 位置の送信を断りなく始めない
    setWindStyle(opt.wind ? '' : opt.windLast || 'flow');
  };
  $('weather').addEventListener('close', () => { wantWind = false; });
  $('rainBtn').onclick = () => $('rainOn').click();
  $('wxFold').onclick = () => { opt.barFold = !opt.barFold; saveOpt(); stopPlay(); drawBar(); };
  $('windKey').innerHTML = `<span>風速 m/s</span>${WIND_COLOR.map(([v, c], i) => `<span><i style="background:${c}"></i>${v < 1e9 ? `〜${v}` : `${WIND_COLOR[i - 1][0]}〜`}</span>`).join('')}`;
  $('wxReload').onclick = () => { windFailAt = 0; loadWx(true); };
  $('wx').onclick = () => { openSheet('weather'); drawWx(); };
  $('wxTime').oninput = e => { stopPlay(); if (opt.rainOn) showRain(+e.target.value); else { windHour = +e.target.value; drawWind(); } drawBar(); };
  $('wxPlay').onclick = () => {
    if (playTimer) stopPlay();
    else playTimer = setInterval(() => showRain((rainIdx + 1) % rainFrames.length), 900);
    drawBar();
  };
  if (opt.wx) credit();
  let mt = 0;
  map.on('moveend', () => { drawWx(); clearTimeout(mt); mt = setTimeout(() => { loadWx(); loadWind(); }, 700); });
  const tick = () => { if (document.hidden) { stopPlay(); return drawBar(); } loadWx(); loadRain(); drawBar(); if (windOn()) loadWind(); };
  wxTimer = setInterval(tick, 5 * 60e3);
  document.addEventListener('visibilitychange', tick);
  addEventListener('online', () => { windFailAt = wxFailAt = 0; tick(); });
  tick(); drawWx();
}
