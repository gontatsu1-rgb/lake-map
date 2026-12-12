'use strict';
/* ポイントの共有。app.js より先に読み込み、app.js の最後で initSync() を呼ぶ。
   ログイン → users/{uid}/points、共有コード → shared/{コード}/points に置く（Firestore REST API）。
   端末内のポイントに付ける印: sp=同期先, m=変更時刻, u=サーバー側の版, dirty=未送信, del=削除を送信待ち */
let sync = null; // { sp, kind: 'user'|'code', email, code, refresh, cursor, last, expired }
let idToken = null, idExp = 0, syncing = null, syncAgain = false, syncErr = '', syncTimer;
const syncReady = () => !!(FB.key && FB.project);
const saveSync = () => pref('sync', sync);

/* ---------- 通信 ---------- */
class ApiError extends Error { constructor(code, status) { super(code); this.code = code; this.status = status; } }
async function api(url, body, headers) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }, signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined });
  } catch { throw new ApiError('OFFLINE', 0); }
  const j = await r.json().catch(() => null);
  if (r.ok && j) return j;
  const e = (Array.isArray(j) ? j[0] : j) || {};
  throw new ApiError(String((e.error && (e.error.message || e.error.status)) || 'HTTP ' + r.status), r.status);
}
const authApi = (name, body) => api(`${FB.authHost || 'https://identitytoolkit.googleapis.com'}/v1/accounts:${name}?key=${FB.key}`, body);
async function authHeader(s) {
  if (s.kind !== 'user') return {};
  if (!idToken || Date.now() > idExp) {
    const j = await api(`${FB.tokenHost || 'https://securetoken.googleapis.com'}/v1/token?key=${FB.key}`,
      'grant_type=refresh_token&refresh_token=' + encodeURIComponent(s.refresh), { 'Content-Type': 'application/x-www-form-urlencoded' });
    if (sync !== s) throw new ApiError('SWITCHED', 0);
    setToken(j.id_token, j.expires_in);
    s.refresh = j.refresh_token;
    saveSync();
  }
  return { Authorization: 'Bearer ' + idToken };
}
function setToken(t, sec) { idToken = t; idExp = Date.now() + (sec - 120) * 1000; }
const docRoot = () => `projects/${FB.project}/databases/(default)/documents`;
const fsUrl = path => `${FB.dbHost || 'https://firestore.googleapis.com'}/v1/${docRoot()}${path}?key=${FB.key}`;

/* ---------- 形式の変換 ---------- */
function toFields(p) {
  const f = {
    name: { stringValue: p.del ? '' : String(p.name).slice(0, 60) }, note: { stringValue: p.del ? '' : String(p.note || '').slice(0, 4000) },
    lat: { doubleValue: p.del ? 0 : p.lat }, lng: { doubleValue: p.del ? 0 : p.lng }, // 削除したら位置も消す
    m: { integerValue: String(Math.round(p.m)) }, del: { booleanValue: !!p.del }
  };
  if (!p.del && Number.isFinite(p.depth)) { f.depth = { doubleValue: p.depth }; f.coarse = { booleanValue: !!p.coarse }; }
  if (!p.del && Number.isFinite(p.t)) f.t = { integerValue: String(Math.round(p.t)) };
  return f;
}
function fromDoc(d) {
  const p = { id: d.name.split('/').pop(), u: d.updateTime };
  for (const [k, v] of Object.entries(d.fields)) {
    p[k] = 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'timestampValue' in v ? v.timestampValue : Number('integerValue' in v ? v.integerValue : v.doubleValue);
  }
  return p;
}

/* ---------- 端末内の更新 ---------- */
// 1件を読み、fn(今の内容) の結果に置き換える。null=消す / undefined=そのまま。途中で別の変更が割り込まない
async function changePoint(id, fn) {
  const t = (await dbp).transaction('points', 'readwrite'), s = t.objectStore('points'), q = s.get(id);
  return new Promise((ok, ng) => {
    q.onsuccess = () => { const v = fn(q.result); if (v === null) s.delete(id); else if (v) s.put(v); };
    t.oncomplete = () => ok();
    t.onabort = t.onerror = () => ng(t.error || new Error('保存に失敗しました'));
  });
}
async function putPoint(p, isNew) { // 画面での登録・変更
  const v = { ...p, m: Date.now() };
  if (isNew && sync) v.sp = sync.sp; // 新しいポイントは同期先に入れる
  if (v.sp) v.dirty = true;
  await dbPut('points', v);
  syncSoon();
}
async function dropPoint(p) {
  await changePoint(p.id, o => o && o.sp ? { id: o.id, sp: o.sp, u: o.u, del: true, dirty: true, m: Date.now() } : null);
  syncSoon();
}
// サーバーの1件を端末に反映する。新しいほうを残す
let arrived = 0;
const merge = (r, sp) => changePoint(r.id, o => {
  if (o && o.sp === sp && o.u === r.u) return undefined;
  if (o && (o.sp === sp ? o.dirty : !r.del) && (o.m || 0) > r.m) return { ...o, sp, u: r.u, dirty: true };
  if (r.del) return o && o.sp === sp ? null : undefined;
  if (!o) arrived++;
  const { s, del, ...p } = r;
  return { ...p, sp };
});

/* ---------- 同期 ---------- */
async function pull(s, full) {
  const PAGE = 300;
  let after = null, newest = full ? null : s.cursor;
  for (;;) {
    const from = !full && s.cursor ? new Date(Date.parse(s.cursor) - 60000).toISOString() : null; // 取りこぼしを防ぐため少し戻って読む
    const q = { from: [{ collectionId: 'points' }], orderBy: [{ field: { fieldPath: 's' } }, { field: { fieldPath: '__name__' } }], limit: PAGE };
    if (from) q.where = { fieldFilter: { field: { fieldPath: 's' }, op: 'GREATER_THAN', value: { timestampValue: from } } };
    if (after) q.startAt = { values: [{ timestampValue: after.fields.s.timestampValue }, { referenceValue: after.name }], before: false };
    const docs = (await api(fsUrl(`/${s.sp}:runQuery`), { structuredQuery: q }, await authHeader(s))).filter(x => x.document).map(x => x.document);
    for (const d of docs) {
      if (sync !== s) throw new ApiError('SWITCHED', 0);
      const r = fromDoc(d);
      await merge(r, s.sp);
      newest = r.s;
    }
    if (docs.length < PAGE) break;
    after = docs[docs.length - 1];
  }
  if (sync !== s) throw new ApiError('SWITCHED', 0);
  s.cursor = newest;
  saveSync();
}
async function push(s) {
  const list = (await dbAll('points')).filter(p => p.sp === s.sp && p.dirty);
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200);
    const j = await api(fsUrl(':commit'), {
      writes: part.map(p => ({
        update: { name: `${docRoot()}/${s.sp}/points/${p.id}`, fields: toFields(p) },
        updateTransforms: [{ fieldPath: 's', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: p.u ? { updateTime: p.u } : { exists: false } // 他の端末が先に変えていたら失敗させ、読み直す
      }))
    }, await authHeader(s));
    if (sync !== s) throw new ApiError('SWITCHED', 0);
    for (const [k, p] of part.entries()) {
      const u = (j.writeResults[k] && j.writeResults[k].updateTime) || j.commitTime;
      await changePoint(p.id, o => !o || o.sp !== s.sp ? undefined : o.m !== p.m || !!o.del !== !!p.del ? { ...o, u } : p.del ? null : { ...o, u, dirty: false });
    }
  }
}
const CONFLICT = e => e.status === 409 || /FAILED_PRECONDITION|does not match|already exists|No document to update|stored version/i.test(e.code);
const EXPIRED = e => /TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_GRANT/.test(e.code);
function runSync() {
  if (!sync || sync.expired) return Promise.resolve();
  if (syncing) { syncAgain = true; return syncing; }
  const s = sync, first = !s.cursor;
  arrived = 0;
  syncing = (async () => {
    try {
      await pull(s, !s.cursor);
      for (let i = 0; ; i++) {
        try { await push(s); break; } catch (e) {
          if (!CONFLICT(e) || i === 2) throw e;
          await pull(s, true);
        }
      }
      syncErr = '';
      s.last = Date.now();
      saveSync();
      if (arrived && !first) toast(`他の端末からポイントが${arrived}件届きました`);
    } catch (e) {
      if (sync !== s) return;
      if (s.kind === 'user' && e.status === 401) idToken = null;
      if (EXPIRED(e)) { s.expired = true; saveSync(); }
      syncErr = e.code === 'OFFLINE' ? '圏外です。電波が戻ると同期します。' : s.expired ? 'ログインの期限が切れました。ログインし直してください。'
        : /RESOURCE_EXHAUSTED|QUOTA/i.test(e.code) || e.status === 429 ? '今日の無料枠を使い切りました。明日以降に同期します。' : `同期できませんでした（${String(e.code || e.message).slice(0, 60)}）。「今すぐ同期」を押してください。`;
      if (e.code !== 'OFFLINE') console.warn('sync', e.status, e.code || e);
    }
  })().finally(async () => {
    syncing = null;
    await loadPoints().catch(() => {});
    if ($('points').open) listPoints();
    showSync();
    if (syncAgain) { syncAgain = false; syncSoon(); }
  });
  showSync();
  return syncing;
}
function syncSoon() {
  clearTimeout(syncTimer);
  if (sync) syncTimer = setTimeout(runSync, 1200);
}

/* ---------- 画面 ---------- */
function ask(title, msg, btns) { // 押したボタンの値、閉じたら null
  const d = $('ask');
  $('askTitle').textContent = title;
  $('askMsg').textContent = msg;
  return new Promise(ok => {
    let v = null;
    $('askBtns').replaceChildren(...btns.map(([t, val, c]) => Object.assign(document.createElement('button'), { textContent: t, className: c || '', onclick: () => { v = val; d.close(); } })));
    d.onclose = () => ok(v);
    d.showModal();
  });
}
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // まぎらわしい I L O U を除いた32文字
const newCode = () => [...crypto.getRandomValues(new Uint8Array(20))].map(b => ABC[b & 31]).join('');
const prettyCode = c => c.match(/.{4}/g).join('-');
function readCode(t) { // コードでも、共有リンクでも受け付ける
  const m = /#join=([^&\s]+)/.exec(t), c = (m ? m[1] : t).toUpperCase().replace(/[\s\-ー－]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return c.length === 20 && [...c].every(x => ABC.includes(x)) ? c : null;
}
const joinUrl = c => new URL('./', location.href).href.split('#')[0] + '#join=' + c;
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// 同期先を切り替える。共有コードでは、この端末にあるポイントを入れるか必ず確認する
async function connect(next) {
  const all = await dbAll('points'), local = all.filter(p => !p.del && p.sp !== next.sp);
  let include = next.kind === 'user'; // 自分のアカウントには、確認なしで全部入れる
  if (local.length && !include) {
    const r = await ask('この端末のポイント',
      `この端末にだけあるポイントが${local.length}件あります。共有に入れると、同じコードを使う人全員に見えます。`,
      [['共有に入れる', 'yes', 'primary'], ['入れない（この端末だけに残す）', 'no'], ['やめる', null]]);
    if (!r) return false;
    include = r === 'yes';
  }
  sync = next;
  if (include) await includeAll(local, next.sp);
  saveSync();
  syncErr = '';
  showSync();
  await runSync();
  return true;
}
async function disconnect() {
  const s = sync, user = s.kind === 'user';
  if (syncing) await syncing;
  const mine = (await dbAll('points')).filter(p => p.sp === s.sp), unsent = mine.filter(p => p.dirty).length;
  const r = await ask(user ? 'ログアウト' : '共有をやめる',
    (unsent ? `まだ送信していない変更が${unsent}件あります。電波のある場所で同期してからをおすすめします。\n` : '')
    + (user ? '' : 'もう一度使うにはコードが必要です。先にコードを控えてください。\n') + 'この端末にあるポイントはどうしますか？',
    [['端末に残す', 'keep', 'primary'], ['端末から消す', 'wipe', 'danger'], ['やめる', null]]);
  if (!r || sync !== s) return;
  sync = null; idToken = null; syncErr = '';
  pref('sync', null);
  for (const p of mine) await changePoint(p.id, o => !o ? undefined : r === 'wipe' || o.del ? null : (({ sp, u, dirty, ...k }) => k)(o));
  await loadPoints();
  showSync();
}
const AUTH_MSG = [
  [/EMAIL_EXISTS/, 'このメールアドレスは登録済みです。「ログイン」を押してください。'],
  [/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/, 'メールアドレスかパスワードが違います。初めての方は「新しく登録」を押してください。'],
  [/INVALID_EMAIL|MISSING_EMAIL/, 'メールアドレスの形を確かめてください。'],
  [/WEAK_PASSWORD|PASSWORD_DOES_NOT_MEET/, 'パスワードは8文字以上にしてください。'],
  [/TOO_MANY_ATTEMPTS/, '何度も失敗したため、一時的に止められています。しばらく待ってください。'],
  [/USER_DISABLED/, 'このアカウントは止められています。'],
  [/OFFLINE/, '通信できません。電波のある場所で試してください。']
];
const authMsg = e => (AUTH_MSG.find(m => m[0].test(e.code || '')) || [0, 'うまくいきませんでした。少し待って試してください。'])[1];
let shareBusy = false;
async function shareTask(fn) { // 二度押しを防ぐ
  if (shareBusy) return;
  shareBusy = true;
  $('shareMsg').textContent = '通信しています…';
  document.querySelectorAll('#share button.net').forEach(b => { b.disabled = true; });
  let m = '';
  try { m = await fn() || ''; } catch (e) { m = authMsg(e); }
  $('shareMsg').textContent = m;
  shareBusy = false;
  document.querySelectorAll('#share button.net').forEach(b => { b.disabled = false; });
  showSync();
}
// ログインと新規登録を1つのボタンで行う。初めてのアドレスなら、打ち間違いでないか確かめてから作る
const signIn = () => shareTask(async () => {
  const email = $('sMail').value.trim(), password = $('sPass').value, body = { email, password, returnSecureToken: true };
  if (!email || !password) return 'メールアドレスとパスワードを入れてください。';
  if (password.length < 8) return 'パスワードは8文字以上にしてください。';
  let j, isNew = false;
  try { j = await authApi('signInWithPassword', body); } catch (e) {
    if (!/INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND|INVALID_PASSWORD/.test(e.code) || sync) throw e;
    const r = await ask('初めて使いますか？', `「${email}」でログインできませんでした。\n\n1台目なら「新しく始める」を押してください。\n2台目以降なら、メールアドレスかパスワードが1台目と違います。`,
      [['新しく始める（1台目）', 'new', 'primary'], ['打ち直す', null]]);
    if (!r) return '1台目と同じメールアドレスとパスワードを入れてください。';
    try { j = await authApi('signUp', body); } catch (e2) {
      if (/EMAIL_EXISTS/.test(e2.code)) return 'このメールアドレスは登録済みで、パスワードが違います。';
      throw e2;
    }
    isNew = true;
  }
  const sp = 'users/' + j.localId, same = sync && sync.sp === sp ? sync : null;
  if (sync && !same) return '別のアカウントです。先にログアウトしてください。';
  setToken(j.idToken, j.expiresIn);
  $('sPass').value = '';
  await connect({ sp, kind: 'user', email: j.email, refresh: j.refreshToken, cursor: same && same.cursor, last: same && same.last });
  return syncErr ? '' : isNew ? '始めました。次に、もう1台でも同じメールアドレスとパスワードを入れてください。' : 'つながりました。';
});
// 同期先が決まっているのに、端末だけに残っているポイント
const localOnly = () => sync ? points.filter(p => p.sp !== sync.sp) : [];
async function includeAll(list, sp) {
  for (const p of list) await changePoint(p.id, o => o && { ...o, sp, u: undefined, dirty: true, m: o.m || o.t || 1 });
}

function showSync() {
  if (!syncReady()) return;
  const user = sync && sync.kind === 'user', need = !sync || sync.expired;
  $('shareOff').hidden = !!sync;
  $('loginBox').hidden = !need;
  $('loginGo').textContent = sync ? 'ログインし直す' : '共有を始める';
  $('shareOn').hidden = !sync;
  $('codeBox').hidden = !sync || user;
  const when = sync && sync.last ? new Date(sync.last).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'まだ';
  const state = syncing ? '同期しています…' : syncErr || (sync && sync.expired ? 'ログインし直してください。' : `最後の同期: ${when}`);
  $('syncState').textContent = !sync ? '他の端末とは共有していません。' : `共有中（${user ? sync.email : 'コード'}）・${state}`;
  if (!sync) return;
  $('shareWho').textContent = user ? `ログイン中: ${sync.email}` : '共有コードを使用中';
  const n = points.filter(p => p.sp === sync.sp).length, rest = localOnly().length;
  $('shareState').textContent = `共有中のポイント: ${n}件\n${state}`;
  $('includeRest').hidden = !rest;
  $('includeRest').textContent = `この端末だけの${rest}件も共有に入れる`;
  $('disconnect').textContent = user ? 'ログアウト' : '共有をやめる';
  if (!user && $('codeText').textContent !== prettyCode(sync.code)) {
    $('codeText').textContent = prettyCode(sync.code);
    const q = qrcode(0, 'M');
    q.addData(joinUrl(sync.code));
    q.make();
    $('codeQr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  }
}
function openShare(msg) {
  $('shareMsg').textContent = msg || '';
  showSync();
  $('points').close();
  if (!$('share').open) $('share').showModal();
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('コピーしました'); $('shareMsg').textContent = 'コードをコピーしました。'; } catch { prompt('コピーしてください', t); }
}
function readJoinLink() {
  const c = location.hash.startsWith('#join=') && readCode(location.hash);
  if (!location.hash.startsWith('#join=')) return;
  history.replaceState(null, '', location.pathname);
  if (!c) return openShare('共有リンクが正しくありません。');
  if (sync && sync.code === c) return openShare('このコードは使用中です。');
  if (sync) return openShare('すでに共有を使っています。別のコードに切り替えるには、先に共有をやめるかログアウトしてください。');
  $('codeIn').value = prettyCode(c);
  openShare(standalone() ? '「このコードで参加」を押してください。'
    : 'ホーム画面のアイコンから使う場合は、下のコードをコピーし、アイコンから開いた「ポイント」→「共有の設定」に貼り付けてください。');
  $('codeInCopy').hidden = standalone();
  $('shareOff').open = true;
  $('loginBox').hidden = true; // コードの欄が画面の上に来るようにする
}
function initSync() {
  if (!syncReady()) return;
  $('shareRow').hidden = false;
  sync = pref('sync') || null;
  $('shareOpen').onclick = () => openShare();
  $('loginForm').onsubmit = e => { e.preventDefault(); signIn(); };
  $('showPass').onchange = e => { $('sPass').type = e.target.checked ? 'text' : 'password'; };
  $('includeRest').onclick = () => shareTask(async () => { if (sync.kind === 'code' && !confirm('同じコードを使う人全員に見えるようになります。入れますか？')) return ''; await includeAll(localOnly(), sync.sp); await runSync(); return syncErr ? '' : '共有に入れました。'; });
  $('forgot').onclick = () => shareTask(async () => {
    const email = $('sMail').value.trim();
    if (!email) return 'メールアドレスを入れてから押してください。';
    await authApi('sendOobCode', { requestType: 'PASSWORD_RESET', email }).catch(e => { if (!/EMAIL_NOT_FOUND/.test(e.code)) throw e; });
    return '登録済みのアドレスなら、パスワードを決め直すメールが届きます。迷惑メールも確かめてください。';
  });
  $('codeNew').onclick = () => shareTask(async () => {
    const code = newCode();
    return await connect({ sp: 'shared/' + code, kind: 'code', code }) ? 'コードを作りました。なくさないように控えてください。' : '';
  });
  $('codeForm').onsubmit = e => {
    e.preventDefault();
    shareTask(async () => {
      const code = readCode($('codeIn').value);
      if (!code) return 'コードが正しくありません。20文字の英数字か、共有リンクを入れてください。';
      if (!await connect({ sp: 'shared/' + code, kind: 'code', code })) return '';
      $('codeIn').value = '';
      const n = (await dbAll('points')).filter(p => p.sp === 'shared/' + code && !p.del).length;
      return syncErr ? '' : n ? `参加しました。ポイントは${n}件です。` : '参加しましたが、ポイントはまだ0件です。コードの打ち間違いがないか、元の端末と見比べてください。';
    });
  };
  $('codeInCopy').onclick = () => copyText($('codeIn').value);
  $('codeCopy').onclick = () => copyText(prettyCode(sync.code));
  $('codeSend').onclick = () => {
    const text = `釣りマップの共有コード: ${prettyCode(sync.code)}`, url = joinUrl(sync.code);
    if (navigator.share) navigator.share({ text, url }).catch(() => {}); else copyText(`${text}\n${url}`);
  };
  $('syncNow').onclick = () => shareTask(async () => { await runSync(); return syncErr ? '' : '同期しました。'; });
  $('disconnect').onclick = disconnect;
  addEventListener('online', () => runSync());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runSync(); });
  setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, 30000);
  addEventListener('hashchange', readJoinLink);
  showSync();
  readJoinLink();
  runSync();
}
