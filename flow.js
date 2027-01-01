// 風の流れ: 画面内の格子点の予報から間を補い、細い線を風下へ流す。weather.js から使う。
const FLOW_CELL = 16, FLOW_TAIL = 36;
const FlowLayer = L.Layer.extend({
  onAdd(m) {
    this.cv = L.DomUtil.create('canvas', '', m.getPane('flow'));
    this.ps = []; this.rate = 1; this.cost = 0; this.moving = false; this.last = 0;
    this._place();
    const loop = t => { this.raf = requestAnimationFrame(loop); this._frame(t); };
    this.raf = requestAnimationFrame(loop);
  },
  onRemove() { cancelAnimationFrame(this.raf); this.cv.remove(); },
  getEvents() {
    return { movestart: () => { this.moving = true; this.cv.style.display = 'none'; }, // 動かしている間は隠し、地図の動きを優先する
      zoomstart: () => { this.moving = true; this.ps = []; this._clear(); }, moveend: () => { this.cv.style.display = ''; this._place(); this.moving = false; }, resize: () => this._place() };
  },
  _clear() { this.cv.getContext('2d').clearRect(0, 0, this.cv.width, this.cv.height); },
  // 画面に合わせて置き直す。同じ縮尺なら線を途切れさせず、地図が動いた分だけずらす
  _place() {
    const m = this._map, s = m.getSize(), z = m.getZoom(), o = m.project(m.getCenter(), z).subtract(s.divideBy(2)), r = Math.min(2, devicePixelRatio || 1, s.x * s.y > 6e5 ? 1.5 : 2); // 広い画面では少し粗くして軽くする
    if (this.cv.width !== Math.round(s.x * r) || this.cv.height !== Math.round(s.y * r)) {
      this.cv.width = Math.round(s.x * r); this.cv.height = Math.round(s.y * r);
      this.cv.style.width = s.x + 'px'; this.cv.style.height = s.y + 'px';
    }
    this.r = r; this.w = s.x; this.h = s.y;
    L.DomUtil.setPosition(this.cv, m.containerPointToLayerPoint([0, 0]));
    if (this.z === z) { const dx = this.o.x - o.x, dy = this.o.y - o.y; for (const p of this.ps) for (let i = 0; i < p.q.length; i += 2) { p.q[i] += dx; p.q[i + 1] += dy; } } else this.ps = [];
    this.z = z; this.o = o;
    this._clear();
    this._build();
    this._draw();
  },
  // at(緯度の番号, 経度の番号) → [東向き, 北向き] の風。step は格子の間隔(度)
  setWind(step, at) { this.step = step; this.at = at; if (this._map) this._build(); },
  _build() {
    const n = this.nx = Math.ceil(this.w / FLOW_CELL) + 1, k = this.ny = Math.ceil(this.h / FLOW_CELL) + 1;
    this.f = new Float32Array(n * k * 2).fill(NaN); this.any = false;
    if (!this.at) return;
    const lon = [], memo = new Map(), get = (a, b) => { const q = a + ',' + b; if (!memo.has(q)) memo.set(q, this.at(a, b)); return memo.get(q); };
    for (let x = 0; x < n; x++) lon.push(this._map.unproject([this.o.x + x * FLOW_CELL, this.o.y], this.z).lng / this.step);
    for (let y = 0; y < k; y++) {
      const la = this._map.unproject([this.o.x, this.o.y + y * FLOW_CELL], this.z).lat / this.step, a = Math.floor(la), ty = la - a;
      for (let x = 0; x < n; x++) {
        const b = Math.floor(lon[x]), tx = lon[x] - b, c = [get(a, b), get(a, b + 1), get(a + 1, b), get(a + 1, b + 1)];
        if (!c.every(Boolean)) continue;
        const i = (y * n + x) * 2;
        for (let d = 0; d < 2; d++) this.f[i + d] = (c[0][d] * (1 - tx) + c[1][d] * tx) * (1 - ty) + (c[2][d] * (1 - tx) + c[3][d] * tx) * ty;
        this.any = true;
      }
    }
  },
  _frame(t) {
    if (this.moving || document.hidden || t - this.last < 30 || document.querySelector('dialog[open]')) return;
    const gap = t - this.last, dt = Math.min(.1, gap / 1000), t0 = performance.now();
    if (gap < 400) this.gap = (this.gap || 33) * .95 + gap * .05; // 実際のコマの間隔
    this.last = t;
    if (!this.any) { if (this.ps.length) { this.ps = []; this._clear(); } return; }
    const want = Math.round(Math.min(800, this.w * this.h / 800) * this.rate);
    this.ps.length = Math.min(this.ps.length, want);
    while (this.ps.length < want) this.ps.push({ q: [], life: 0 });
    for (const p of this.ps) {
      if (p.life <= 0) { p.q = [Math.random() * this.w, Math.random() * this.h]; p.life = 3 + Math.random() * 4; }
      const j = p.q.length - 2, x = p.q[j], y = p.q[j + 1], cx = Math.round(x / FLOW_CELL), cy = Math.round(y / FLOW_CELL);
      const i = cx >= 0 && cy >= 0 && cx < this.nx && cy < this.ny ? (cy * this.nx + cx) * 2 : -1, u = i < 0 ? NaN : this.f[i], v = i < 0 ? NaN : this.f[i + 1];
      p.life -= dt;
      if (u !== u) { p.life = 0; continue; }
      p.v = Math.hypot(u, v);
      const g = Math.min(170, p.v < .3 ? 0 : 10 + 8 * p.v) / (p.v || 1) * dt; // 弱い風でも向きが見えるよう、少し下駄をはかせる
      p.q.push(x + u * g, y - v * g);
      if (p.q.length > FLOW_TAIL * 2) p.q.splice(0, 2);
    }
    this._draw();
    // 描くのに時間がかかる端末では線を減らす
    this.cost = this.cost * .95 + (performance.now() - t0) * .05;
    if ((this.cost > 9 || this.gap > 46) && this.rate > .3) { this.rate *= .8; this.cost = 4; this.gap = 33; }
  },
  _draw() {
    const g = this.cv.getContext('2d');
    g.setTransform(this.r, 0, 0, this.r, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    g.lineCap = 'round'; g.lineJoin = 'round';
    // 尾から頭へ、4段階で濃くする白い線
    const set = [0, 1, 2, 3].map(() => new Path2D());
    for (const p of this.ps) {
      const q = p.q, n = q.length / 2;
      if (n < 3) continue;
      for (let a = 0; a < 4; a++) {
        const from = Math.floor((n - 1) * a / 4), to = Math.floor((n - 1) * (a + 1) / 4);
        if (to === from) continue;
        set[a].moveTo(q[from * 2], q[from * 2 + 1]);
        for (let i = from + 1; i <= to; i++) set[a].lineTo(q[i * 2], q[i * 2 + 1]);
      }
    }
    g.strokeStyle = '#fff';
    set.forEach((l, a) => { g.globalAlpha = [.15, .35, .6, .95][a]; g.lineWidth = 1 + a * .15; g.stroke(l); });
    g.globalAlpha = 1;
  }
});
