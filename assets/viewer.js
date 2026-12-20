// @ts-check
/* agentlapse viewer: self-contained, offline, deterministic.
 * Scene state is a pure function of the playback position, so scrubbing and
 * frame capture (window.agentlapse.seek) always produce the same picture. */
(() => {
  /** @typedef {{t:number, agent:string, kind:string, path?:string, add?:number, del?:number, commit?:string, change?:string}} Ev */
  /** @typedef {{id:string, source:string, role:string, label:string, parent?:string, type?:string, color:number, first:number, last:number, events:number}} Agent */
  /** @typedef {{path:string, ext:string, first:number, created?:number, deleted?:number, touches:number}} FileEntry */
  /** @typedef {{meta:any, agents:Agent[], files:FileEntry[], events:Ev[], stats:any}} Timeline */

  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  /** @type {Timeline} */
  const data = JSON.parse(/** @type {string} */ ($('agentlapse-data').textContent));
  /** @type {{theme?:string, title?:string, durationSec?:number, idleGapMs?:number, chrome?:boolean, autoplay?:boolean}} */
  const options = JSON.parse(/** @type {string} */ ($('agentlapse-options').textContent) || '{}');

  // ---------- palette ----------
  const KIND = {
    read: { label: 'read', color: '#5aa9ff' },
    edit: { label: 'edit', color: '#ffb547' },
    create: { label: 'create', color: '#4ade80' },
    delete: { label: 'delete', color: '#ff6b6b' },
    bash: { label: 'shell', color: '#b197fc' },
    commit: { label: 'commit', color: '#f8fafc' },
  };
  // Injected by buildViewerHtml() from AGENT_COLORS in src/palette.ts,
  // the single source of truth shared with the export end card.
  /** @type {string[]} */
  const AGENT_COLORS = /*__AGENT_COLORS__*/ [];
  const HUMAN_COLOR = '#f8fafc';
  /** @type {Record<string,string>} */
  const LANG = {
    ts: '#3b82f6',
    tsx: '#60a5fa',
    js: '#eab308',
    jsx: '#facc15',
    mjs: '#eab308',
    cjs: '#eab308',
    css: '#c084fc',
    scss: '#d946ef',
    html: '#f97316',
    vue: '#22c55e',
    svelte: '#f43f5e',
    json: '#94a3b8',
    yml: '#a1a1aa',
    yaml: '#a1a1aa',
    toml: '#a1a1aa',
    md: '#e2e8f0',
    mdx: '#e2e8f0',
    txt: '#cbd5e1',
    py: '#3b82f6',
    go: '#22d3ee',
    rs: '#fb923c',
    rb: '#ef4444',
    java: '#f59e0b',
    kt: '#a855f7',
    swift: '#f97316',
    c: '#64748b',
    h: '#64748b',
    cpp: '#6366f1',
    cs: '#8b5cf6',
    php: '#818cf8',
    sql: '#f59e0b',
    sh: '#4ade80',
    svg: '#fb7185',
    png: '#fda4af',
    jpg: '#fda4af',
    webmanifest: '#94a3b8',
    lock: '#475569',
  };
  /** @param {string} ext */
  function langColor(ext) {
    if (LANG[ext]) return LANG[ext];
    let h = 0;
    for (let i = 0; i < ext.length; i++) h = (h * 31 + ext.charCodeAt(i)) >>> 0;
    return `hsl(${h % 360} 55% 62%)`;
  }
  /** Mix a #rrggbb colour toward white (dir 1) or black (dir -1). */
  function tint(/** @type {string} */ hex, /** @type {number} */ amt, /** @type {number} */ dir) {
    const v = Number.parseInt(hex.slice(1), 16);
    const target = dir > 0 ? 255 : 0;
    const ch = (/** @type {number} */ c) => Math.round(c + (target - c) * amt * (dir > 0 ? 1 : 0.6));
    const r = ch((v >> 16) & 255);
    const g = ch((v >> 8) & 255);
    const b = ch(v & 255);
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  }
  /** @param {Agent} a */
  function agentColor(a) {
    if (a.role === 'human') return theme === 'light' ? '#334155' : HUMAN_COLOR;
    const base = /** @type {string} */ (AGENT_COLORS[a.color % AGENT_COLORS.length]);
    if (a.role !== 'subagent') return base;
    // subagents: tints of the parent colour so siblings stay distinguishable
    const n = Number(a.id.slice(a.id.lastIndexOf('.') + 1)) || 1;
    return tint(base, [0.35, 0.15, 0.55, 0.25, 0.45][(n - 1) % 5] ?? 0.3, n % 2 ? 1 : -1);
  }

  // ---------- time compression ----------
  const events = data.events;
  const N = events.length;
  const GAP_MAX = options.idleGapMs ?? 20 * 60 * 1000; // idle gaps longer than this are squashed
  const GAP_BEAT = 90 * 1000; // ...to this much virtual time
  const vAt = new Float64Array(N);
  for (let i = 1; i < N; i++) {
    const gap = /** @type {Ev} */ (events[i]).t - /** @type {Ev} */ (events[i - 1]).t;
    vAt[i] = /** @type {number} */ (vAt[i - 1]) + (gap > GAP_MAX ? Math.min(gap, GAP_BEAT) : Math.max(0, gap));
  }
  const V_END = Math.max(1, N ? /** @type {number} */ (vAt[N - 1]) : 1);
  /** total playback seconds at 1x */
  const BASE_SEC = options.durationSec || Math.max(30, Math.min(150, 24 + N / 60));
  /** virtual ms per second of playback, used to scale animation windows */
  const VPS = V_END / BASE_SEC;

  /** first index with vAt[i] > v */
  function upper(/** @type {number} */ v) {
    let lo = 0;
    let hi = N;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (/** @type {number} */ (vAt[m]) <= v) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  /** real time at virtual position v */
  function realAt(/** @type {number} */ v) {
    if (!N) return 0;
    const i = upper(v);
    if (i <= 0) return /** @type {Ev} */ (events[0]).t;
    if (i >= N) return /** @type {Ev} */ (events[N - 1]).t;
    const a = /** @type {Ev} */ (events[i - 1]);
    const b = /** @type {Ev} */ (events[i]);
    const va = /** @type {number} */ (vAt[i - 1]);
    const vb = /** @type {number} */ (vAt[i]);
    const f = vb > va ? (v - va) / (vb - va) : 0;
    return a.t + (b.t - a.t) * f;
  }

  // ---------- layout: deterministic radial tree ----------
  /** @typedef {{name:string, path:string, depth:number, parent:Dir|null, dirs:Dir[], files:FNode[], weight:number, x:number, y:number, a0:number, a1:number, first:number, end:number}} Dir */
  /** @typedef {{entry:FileEntry, dir:Dir, x:number, y:number, color:string, vFirst:number, vEnd:number, evIdx:number[], r:number}} FNode */
  /** @type {Dir} */
  const root = {
    name: '',
    path: '',
    depth: 0,
    parent: null,
    dirs: [],
    files: [],
    weight: 0,
    x: 0,
    y: 0,
    a0: 0,
    a1: Math.PI * 2,
    first: Infinity,
    end: -Infinity,
  };
  /** @type {Map<string, Dir>} */
  const dirByPath = new Map([['', root]]);
  /** @type {Map<string, FNode>} */
  const fileByPath = new Map();

  // first/last virtual time per file from the events
  /** @type {Map<string, number[]>} */
  const evByPath = new Map();
  for (let i = 0; i < N; i++) {
    const e = /** @type {Ev} */ (events[i]);
    if (!e.path) continue;
    let arr = evByPath.get(e.path);
    if (!arr) {
      arr = [];
      evByPath.set(e.path, arr);
    }
    arr.push(i);
  }
  const vOfReal = (/** @type {number} */ t) => {
    // map a real time to virtual: find first event at/after t
    let lo = 0;
    let hi = N;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (/** @type {Ev} */ (events[m]).t < t) lo = m + 1;
      else hi = m;
    }
    return lo < N ? /** @type {number} */ (vAt[lo]) : V_END;
  };

  const sortedFiles = [...data.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sortedFiles) {
    const parts = f.path.split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/');
      let d = dirByPath.get(p);
      if (!d) {
        d = {
          name: /** @type {string} */ (parts[i]),
          path: p,
          depth: i + 1,
          parent: cur,
          dirs: [],
          files: [],
          weight: 0,
          x: 0,
          y: 0,
          a0: 0,
          a1: 0,
          first: Infinity,
          end: -Infinity,
        };
        dirByPath.set(p, d);
        cur.dirs.push(d);
      }
      cur = d;
    }
    const idx = evByPath.get(f.path) || [];
    const vFirst = idx.length ? /** @type {number} */ (vAt[/** @type {number} */ (idx[0])]) : vOfReal(f.first);
    const vEnd = f.deleted !== undefined ? vOfReal(f.deleted) : Infinity;
    /** @type {FNode} */
    const node = { entry: f, dir: cur, x: 0, y: 0, color: langColor(f.ext), vFirst, vEnd, evIdx: idx, r: 0 };
    cur.files.push(node);
    fileByPath.set(f.path, node);
  }
  /** @param {Dir} d */
  function weigh(d) {
    let w = d.files.length;
    for (const c of d.dirs) w += weigh(c);
    d.weight = Math.max(1, w);
    return d.weight;
  }
  weigh(root);
  const SPREAD = 5.6;
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  const ringOf = (/** @type {Dir} */ d) => SPREAD * Math.sqrt(d.files.length + 1.5);
  /** @type {Map<Dir, number>} */
  const radiusOf = new Map([[root, 0]]);
  /** Classic radial tree: wedge per subtree (weight-proportional), radius grows with depth. @param {Dir} d */
  function place(d) {
    d.files.forEach((f, k) => {
      const rr = SPREAD * Math.sqrt(k + 1.5);
      const th = k * GOLDEN + d.depth * 1.3;
      f.x = d.x + Math.cos(th) * rr;
      f.y = d.y + Math.sin(th) * rr;
      f.r = Math.hypot(f.x, f.y);
    });
    const total = d.dirs.reduce((s, c) => s + c.weight ** 0.8, 0);
    let a = d.a0;
    const span = d.a1 - d.a0;
    const r0 = /** @type {number} */ (radiusOf.get(d));
    const chain = d.dirs.length === 1 && d.files.length === 0;
    for (const c of d.dirs) {
      const share = (c.weight ** 0.8 / total) * span;
      c.a0 = a;
      c.a1 = a + share;
      const mid = a + share / 2;
      const len = (chain ? 26 : 44) + ringOf(c) + (d === root ? ringOf(root) : ringOf(d) * 0.6);
      const r = r0 + len;
      radiusOf.set(c, r);
      c.x = Math.cos(mid) * r;
      c.y = Math.sin(mid) * r;
      a += share;
      place(c);
    }
  }
  place(root);
  // dir visibility window = union of its subtree files
  /** @param {Dir} d */
  function spanOf(d) {
    for (const f of d.files) {
      d.first = Math.min(d.first, f.vFirst);
      d.end = Math.max(d.end, f.vEnd);
    }
    for (const c of d.dirs) {
      spanOf(c);
      d.first = Math.min(d.first, c.first);
      d.end = Math.max(d.end, c.end);
    }
  }
  spanOf(root);
  const allDirs = [...dirByPath.values()];
  const allFiles = [...fileByPath.values()];
  // camera: running bounding box of visible files (by first appearance), sampled
  const byFirst = [...allFiles].sort((p, q) => p.vFirst - q.vFirst);
  const bx0 = new Float64Array(byFirst.length);
  const bx1 = new Float64Array(byFirst.length);
  const by0 = new Float64Array(byFirst.length);
  const by1 = new Float64Array(byFirst.length);
  {
    let x0 = -40;
    let x1 = 40;
    let y0 = -40;
    let y1 = 40;
    byFirst.forEach((f, i) => {
      x0 = Math.min(x0, f.x);
      x1 = Math.max(x1, f.x);
      y0 = Math.min(y0, f.y);
      y1 = Math.max(y1, f.y);
      bx0[i] = x0;
      bx1[i] = x1;
      by0[i] = y0;
      by1[i] = y1;
    });
  }
  /** @returns {[number, number, number, number]} */
  function boxAt(/** @type {number} */ v) {
    let lo = 0;
    let hi = byFirst.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (/** @type {FNode} */ (byFirst[m]).vFirst <= v) lo = m + 1;
      else hi = m;
    }
    if (!lo) return [-40, 40, -40, 40];
    const i = lo - 1;
    return [/** @type {number} */ (bx0[i]), /** @type {number} */ (bx1[i]), /** @type {number} */ (by0[i]), /** @type {number} */ (by1[i])];
  }
  /** Deterministic smoothing: average of past samples. Returns [cx, cy, w, h] in world units. */
  function cameraBox(/** @type {number} */ v) {
    let x0 = 0;
    let x1 = 0;
    let y0 = 0;
    let y1 = 0;
    const K = 12;
    for (let k = 0; k < K; k++) {
      const b = boxAt(v - k * VPS * 0.25);
      x0 += b[0];
      x1 += b[1];
      y0 += b[2];
      y1 += b[3];
    }
    const pad = 28;
    return [(x0 + x1) / (2 * K), (y0 + y1) / (2 * K), (x1 - x0) / K + pad * 2, (y1 - y0) / K + pad * 2];
  }

  // ---------- agents ----------
  /** @type {Map<string, Agent>} */
  const agentById = new Map(data.agents.map((a) => [a.id, a]));
  /** @type {Map<string, number[]>} */
  const evByAgent = new Map();
  for (let i = 0; i < N; i++) {
    const e = /** @type {Ev} */ (events[i]);
    let arr = evByAgent.get(e.agent);
    if (!arr) {
      arr = [];
      evByAgent.set(e.agent, arr);
    }
    arr.push(i);
  }
  // resolved anchor position per event: its file, else the agent's previous anchor
  const anchorX = new Float64Array(N);
  const anchorY = new Float64Array(N);
  for (const [id, idx] of evByAgent) {
    const a = agentById.get(id);
    let px = 0;
    let py = 0;
    // seed near the centre on a per-agent angle
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 33 + id.charCodeAt(i)) >>> 0;
    const ang = (h % 360) * (Math.PI / 180);
    px = Math.cos(ang) * 24;
    py = Math.sin(ang) * 24;
    if (a && a.role === 'human') {
      px = 0;
      py = 0;
    }
    for (const i of idx) {
      const e = /** @type {Ev} */ (events[i]);
      const f = e.path ? fileByPath.get(e.path) : undefined;
      if (f && e.kind !== 'commit') {
        px = f.x;
        py = f.y;
      }
      anchorX[i] = px;
      anchorY[i] = py;
    }
  }
  const HOP = () => Math.min(VPS * 0.6, 6 * 60 * 1000); // max travel time between anchors
  const LINGER = () => Math.max(VPS * 1.2, 4 * 60 * 1000);
  const ease = (/** @type {number} */ x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

  /** position + presence of an agent at virtual time v
   * @param {string} id @param {number} v
   * @returns {{x:number,y:number,alpha:number}|null} */
  function agentAt(id, v) {
    const idx = evByAgent.get(id);
    if (!idx?.length) return null;
    const a = /** @type {Agent} */ (agentById.get(id));
    // last event at/before v
    let lo = 0;
    let hi = idx.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (/** @type {number} */ (vAt[/** @type {number} */ (idx[m])]) <= v) lo = m + 1;
      else hi = m;
    }
    const prevI = lo - 1;
    const nextI = lo < idx.length ? lo : -1;
    const lead = HOP();
    let x;
    let y;
    let alpha = 1;
    if (prevI < 0) {
      // before first event: fade in while flying from the parent (subagents) or the centre
      const e0 = /** @type {number} */ (idx[0]);
      const until = /** @type {number} */ (vAt[e0]) - v;
      if (until > lead * 1.5) return null;
      const f = 1 - Math.max(0, until) / (lead * 1.5);
      let sx = /** @type {number} */ (anchorX[e0]) * 0.2;
      let sy = /** @type {number} */ (anchorY[e0]) * 0.2;
      if (a.parent) {
        const p = agentAt(a.parent, /** @type {number} */ (vAt[e0]) - lead * 1.5);
        if (p) {
          sx = p.x;
          sy = p.y;
        }
      }
      const k = ease(f);
      x = sx + /** @type {number} */ (anchorX[e0] - sx) * k;
      y = sy + /** @type {number} */ (anchorY[e0] - sy) * k;
      alpha = f;
    } else {
      const pi = /** @type {number} */ (idx[prevI]);
      const vp = /** @type {number} */ (vAt[pi]);
      x = /** @type {number} */ (anchorX[pi]);
      y = /** @type {number} */ (anchorY[pi]);
      if (nextI >= 0) {
        const ni = /** @type {number} */ (idx[nextI]);
        const vn = /** @type {number} */ (vAt[ni]);
        const gap = vn - vp;
        const travel = Math.min(gap, lead);
        const departAt = vn - travel;
        if (v > departAt && travel > 0) {
          const k = ease((v - departAt) / travel);
          x += /** @type {number} */ (anchorX[ni] - x) * k;
          y += /** @type {number} */ (anchorY[ni] - y) * k;
        }
        // long idle: fade out after lingering, fade back in before the next event
        if (gap > LINGER() * 2.5) {
          const out = Math.min(1, Math.max(0, (v - vp - LINGER()) / LINGER()));
          const back = Math.min(1, Math.max(0, (v - (vn - lead * 1.5)) / (lead * 1.5)));
          alpha = Math.max(1 - out, back);
        }
      } else {
        alpha = 1 - Math.min(1, Math.max(0, (v - vp - LINGER()) / LINGER()));
      }
    }
    if (alpha <= 0.01) return null;
    // gentle deterministic orbit so resting orbs breathe
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    const ph = (h % 1000) / 159;
    const wob = a.role === 'subagent' ? 5 : 7;
    const w = (v / Math.max(1, VPS)) * 2.1;
    x += Math.cos(w + ph) * wob;
    y += Math.sin(w * 1.3 + ph) * wob;
    return { x, y, alpha };
  }

  // ---------- canvas ----------
  const canvas = /** @type {HTMLCanvasElement} */ ($('stage'));
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  let W = 0;
  let H = 0;
  let DPR = 1;
  let fixedSize = false;
  function resize() {
    if (fixedSize) return;
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    drawHist();
    draw();
  }

  /** glow sprites cache */
  /** @type {Map<string, HTMLCanvasElement>} */
  const sprites = new Map();
  /** @param {string} color */
  function glow(color) {
    let s = sprites.get(color);
    if (s) return s;
    s = document.createElement('canvas');
    s.width = s.height = 64;
    const g = /** @type {CanvasRenderingContext2D} */ (s.getContext('2d'));
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, color);
    grad.addColorStop(0.25, color);
    // fade to the same colour at zero alpha (a black stop muddies light backgrounds)
    grad.addColorStop(1, /^#[0-9a-f]{6}$/i.test(color) ? `${color}00` : 'rgba(255,255,255,0)');
    g.globalAlpha = 1;
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    sprites.set(color, s);
    return s;
  }

  // view state
  let theme = options.theme === 'light' ? 'light' : 'dark';
  let progress = 0; // 0..1
  let playing = true;
  let speed = 1;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  /** @type {FNode|null} */
  let selected = null;
  let lastScale = 1;
  let lastCx = 0;
  let lastCy = 0;

  const isLight = () => theme === 'light';

  function draw() {
    if (!W || !H) return;
    const v = progress * V_END;
    const light = isLight();
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // background
    const bg = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H / 2, Math.max(W, H) * 0.75);
    if (light) {
      bg.addColorStop(0, '#ffffff');
      bg.addColorStop(1, '#ebe8df');
    } else {
      bg.addColorStop(0, '#0d1426');
      bg.addColorStop(0.6, '#070a12');
      bg.addColorStop(1, '#040509');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // camera
    const [bcx, bcy, bw, bh] = cameraBox(v);
    const barSpace = document.body.classList.contains('nochrome') ? 0 : 90;
    const top = H > 560 ? 100 : 70;
    const availW = Math.max(100, W - 48);
    const availH = Math.max(100, H - barSpace - top - 16);
    const fit = Math.min(3, availW / bw, availH / bh);
    const scale = fit * zoom;
    const cx = W / 2 + panX - bcx * scale;
    const cy = top + availH / 2 + panY - bcy * scale;
    const reach = Math.max(bw, bh) / 2;
    lastScale = scale;
    lastCx = cx;
    lastCy = cy;
    const sx = (/** @type {number} */ x) => cx + x * scale;
    const sy = (/** @type {number} */ y) => cy + y * scale;

    const fade = (/** @type {number} */ first, /** @type {number} */ end) => {
      const fin = Math.min(1, Math.max(0, (v - first) / (VPS * 0.5)));
      const fout = end === Infinity ? 1 : 1 - Math.min(1, Math.max(0, (v - end) / (VPS * 0.8)));
      return fin * fout;
    };

    // faint orbit rings
    ctx.lineWidth = 1;
    for (let k = 1; k <= 4; k++) {
      ctx.strokeStyle = light ? `rgba(20,24,33,${0.05 - k * 0.008})` : `rgba(148,170,210,${0.06 - k * 0.01})`;
      ctx.beginPath();
      ctx.arc(cx, cy, reach * scale * (k / 3.2), 0, Math.PI * 2);
      ctx.stroke();
    }
    // branches
    ctx.lineCap = 'round';
    for (const d of allDirs) {
      if (!d.parent) continue;
      const al = fade(d.first, d.end);
      if (al <= 0) continue;
      const p = d.parent;
      ctx.strokeStyle = light ? `rgba(40,48,66,${0.22 * al})` : `rgba(148,170,210,${0.2 * al})`;
      ctx.lineWidth = Math.max(0.6, Math.min(2.4, 0.5 + Math.sqrt(d.weight) * 0.18));
      ctx.beginPath();
      ctx.moveTo(sx(p.x), sy(p.y));
      const mx = (p.x + d.x) / 2;
      const my = (p.y + d.y) / 2;
      const bend = 0.12;
      ctx.quadraticCurveTo(sx(mx - (d.y - p.y) * bend), sy(my + (d.x - p.x) * bend), sx(d.x), sy(d.y));
      ctx.stroke();
    }
    // file -> dir stems (very faint) and file dots
    const dotR = Math.max(1.8, Math.min(5, 2.8 * Math.sqrt(scale)));
    ctx.globalCompositeOperation = 'source-over';
    for (const f of allFiles) {
      const al = fade(f.vFirst, f.vEnd);
      if (al <= 0) continue;
      ctx.globalAlpha = al * (light ? 0.9 : 0.85);
      ctx.fillStyle = f.color;
      ctx.beginPath();
      ctx.arc(sx(f.x), sy(f.y), dotR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // recent events: flashes, commit rings, beams
    const W_FLASH = VPS * 0.9;
    const i0 = upper(v - W_FLASH);
    const i1 = upper(v);
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
    for (let i = i0; i < i1; i++) {
      const e = /** @type {Ev} */ (events[i]);
      if (!e.path) continue;
      const f = fileByPath.get(e.path);
      if (!f) continue;
      const age = (v - /** @type {number} */ (vAt[i])) / W_FLASH; // 0..1
      const k = /** @type {keyof typeof KIND} */ (e.kind);
      const col = KIND[k] ? KIND[k].color : '#fff';
      const x = sx(f.x);
      const y = sy(f.y);
      if (e.kind === 'commit') {
        const rr = dotR + age * 26;
        ctx.globalAlpha = (1 - age) * 0.55;
        ctx.strokeStyle = light ? '#334155' : col;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, rr, 0, Math.PI * 2);
        ctx.stroke();
        continue;
      }
      const big = e.kind === 'create' ? 30 : e.kind === 'edit' ? 24 : e.kind === 'delete' ? 26 : 16;
      const s = big * (0.6 + 0.4 * (1 - age)) * Math.max(0.7, Math.min(1.6, Math.sqrt(scale)));
      ctx.globalAlpha = (1 - age) ** 1.6 * (light ? 0.55 : 0.9);
      ctx.drawImage(glow(col), x - s / 2, y - s / 2, s, s);
      if (e.kind === 'create' && age < 0.6) {
        ctx.globalAlpha = (0.6 - age) * 0.9;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, dotR + age * 22, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // beams from agents to the file they are touching
    const W_BEAM = VPS * 0.35;
    const b0 = upper(v - W_BEAM);
    for (let i = b0; i < i1; i++) {
      const e = /** @type {Ev} */ (events[i]);
      if (!e.path || e.kind === 'commit') continue;
      const f = fileByPath.get(e.path);
      const p = agentAt(e.agent, v);
      if (!f || !p) continue;
      const age = (v - /** @type {number} */ (vAt[i])) / W_BEAM;
      const k = /** @type {keyof typeof KIND} */ (e.kind);
      ctx.globalAlpha = (1 - age) * 0.5 * p.alpha;
      ctx.strokeStyle = KIND[k] ? KIND[k].color : '#fff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx(p.x), sy(p.y));
      ctx.lineTo(sx(f.x), sy(f.y));
      ctx.stroke();
    }

    // agents: trails + orbs
    /** @type {Array<{a:Agent,x:number,y:number,alpha:number}>} */
    const live = [];
    for (const a of data.agents) {
      if (a.role === 'human') continue;
      const p = agentAt(a.id, v);
      if (!p) continue;
      const col = agentColor(a);
      const sub = a.role === 'subagent';
      // trail
      const STEPS = 16;
      let px = sx(p.x);
      let py = sy(p.y);
      for (let k = 1; k <= STEPS; k++) {
        const q = agentAt(a.id, v - k * VPS * 0.035);
        if (!q) break;
        const qx = sx(q.x);
        const qy = sy(q.y);
        ctx.globalAlpha = (1 - k / STEPS) * 0.55 * p.alpha;
        ctx.strokeStyle = col;
        ctx.lineWidth = (sub ? 1.6 : 2.6) * (1 - k / STEPS) + 0.3;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(qx, qy);
        ctx.stroke();
        px = qx;
        py = qy;
      }
      const s = sub ? 26 : 46;
      ctx.globalAlpha = p.alpha * (light ? 0.5 : 0.95);
      ctx.drawImage(glow(col), sx(p.x) - s / 2, sy(p.y) - s / 2, s, s);
      live.push({ a, x: sx(p.x), y: sy(p.y), alpha: p.alpha });
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const l of live) {
      const sub = l.a.role === 'subagent';
      ctx.globalAlpha = l.alpha;
      ctx.fillStyle = light ? agentColor(l.a) : '#ffffff';
      ctx.beginPath();
      ctx.arc(l.x, l.y, sub ? 2.6 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      if (light) {
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    // labels (top-level agents always; subagents small)
    ctx.textBaseline = 'middle';
    for (const l of live) {
      const sub = l.a.role === 'subagent';
      ctx.globalAlpha = l.alpha * (sub ? 0.7 : 0.95);
      ctx.font = `${sub ? 500 : 650} ${sub ? 10 : 12}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif`;
      const text = l.a.label;
      const tx = l.x + (sub ? 7 : 10);
      const ty = l.y - (sub ? 7 : 11);
      ctx.lineWidth = 3;
      ctx.strokeStyle = light ? 'rgba(255,255,255,0.85)' : 'rgba(4,6,12,0.75)';
      ctx.strokeText(text, tx, ty);
      ctx.fillStyle = sub ? (light ? '#475569' : '#cbd5e1') : agentColor(l.a);
      if (light && !sub) ctx.fillStyle = '#0f172a';
      ctx.fillText(text, tx, ty);
    }
    // selected file marker + label
    if (selected && fade(selected.vFirst, selected.vEnd) > 0) {
      const x = sx(selected.x);
      const y = sy(selected.y);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = light ? '#0f172a' : '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, dotR + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    // directory labels for big branches when zoomed in enough
    ctx.globalAlpha = 1;
    ctx.font = '500 10.5px ui-monospace, "SF Mono", Menlo, monospace';
    for (const d of allDirs) {
      if (!d.parent || d.depth > 2 + Math.floor(Math.log2(zoom + 1))) continue;
      const al = fade(d.first, d.end);
      if (al <= 0 || d.weight < 6 / zoom) continue;
      ctx.globalAlpha = al * 0.55;
      ctx.fillStyle = light ? '#334155' : '#94a3b8';
      ctx.fillText(`${d.name}/`, sx(d.x) + 6, sy(d.y) + 12);
    }
    ctx.globalAlpha = 1;
    updateHud(v, live.length);
  }

  // ---------- HUD ----------
  const fmtDate = (/** @type {number} */ t) => {
    const d = new Date(t);
    const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fmtShort = (/** @type {number} */ t) => {
    const d = new Date(t);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const fmtNum = (/** @type {number} */ n) => (n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString());
  // prefix sums for HUD counters
  const cumEdits = new Uint32Array(N + 1);
  const cumAdd = new Float64Array(N + 1);
  const cumDel = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) {
    const e = /** @type {Ev} */ (events[i]);
    const agentLines = e.kind !== 'commit';
    cumEdits[i + 1] = /** @type {number} */ (cumEdits[i]) + (e.kind === 'edit' || e.kind === 'create' || e.kind === 'delete' ? 1 : 0);
    cumAdd[i + 1] = /** @type {number} */ (cumAdd[i]) + (agentLines ? e.add || 0 : 0);
    cumDel[i + 1] = /** @type {number} */ (cumDel[i]) + (agentLines ? e.del || 0 : 0);
  }
  const fileFirsts = allFiles.map((f) => f.vFirst).sort((a, b) => a - b);
  const countLE = (/** @type {number[]} */ arr, /** @type {number} */ v) => {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (/** @type {number} */ (arr[m]) <= v) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const el = {
    clock: $('clock'),
    files: $('s-files'),
    agents: $('s-agents'),
    edits: $('s-edits'),
    add: $('s-add'),
    del: $('s-del'),
    now: $('t-now'),
    track: $('track'),
  };
  /** @type {Map<string, HTMLElement>} */
  const agentRows = new Map();
  /** @type {Array<[string, string]>} subagent id -> parent id */
  const subRows = [];
  function updateHud(/** @type {number} */ v, /** @type {number} */ liveCount) {
    const i = upper(v);
    const t = realAt(v);
    el.clock.textContent = N ? fmtDate(t) : '—';
    el.files.textContent = fmtNum(countLE(fileFirsts, v));
    el.agents.textContent = String(liveCount);
    el.edits.textContent = fmtNum(/** @type {number} */ (cumEdits[i]));
    el.add.textContent = `+${fmtNum(Math.round(/** @type {number} */ (cumAdd[i])))}`;
    el.del.textContent = `-${fmtNum(Math.round(/** @type {number} */ (cumDel[i])))}`;
    el.now.textContent = N ? fmtDate(t) : '';
    el.track.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    for (const [id, row] of agentRows) {
      const live = !!agentAt(id, v) || subRows.some(([s, p]) => p === id && !!agentAt(s, v));
      row.classList.toggle('idle', !live);
    }
    drawPlayhead();
  }

  // ---------- histogram / scrubber ----------
  const hist = /** @type {HTMLCanvasElement} */ ($('hist'));
  const hctx = /** @type {CanvasRenderingContext2D} */ (hist.getContext('2d'));
  /** @type {ImageData|null} */
  let histBase = null;
  function drawHist() {
    const r = hist.getBoundingClientRect();
    if (!r.width || !r.height) return;
    hist.width = Math.round(r.width * DPR);
    hist.height = Math.round(r.height * DPR);
    const w = hist.width;
    const h = hist.height;
    const bins = Math.max(40, Math.min(240, Math.floor(r.width / 4)));
    const counts = new Array(bins).fill(0);
    const writes = new Array(bins).fill(0);
    for (let i = 0; i < N; i++) {
      const b = Math.min(bins - 1, Math.floor(/** @type {number} */ (vAt[i] / V_END) * bins));
      counts[b]++;
      const k = /** @type {Ev} */ (events[i]).kind;
      if (k === 'edit' || k === 'create' || k === 'delete') writes[b]++;
    }
    const max = Math.max(1, ...counts);
    hctx.clearRect(0, 0, w, h);
    const bw = w / bins;
    const light = isLight();
    for (let b = 0; b < bins; b++) {
      const ch = (Math.sqrt(counts[b] / max) * (h - 8 * DPR)) | 0;
      const wh = (Math.sqrt(writes[b] / max) * (h - 8 * DPR)) | 0;
      hctx.fillStyle = light ? 'rgba(20,24,33,0.16)' : 'rgba(148,163,184,0.22)';
      hctx.fillRect(b * bw + 0.5, h - ch, Math.max(1, bw - 1.5), ch);
      hctx.fillStyle = light ? 'rgba(180,83,9,0.55)' : 'rgba(255,181,71,0.6)';
      hctx.fillRect(b * bw + 0.5, h - wh, Math.max(1, bw - 1.5), wh);
    }
    histBase = hctx.getImageData(0, 0, w, h);
    drawPlayhead();
  }
  function drawPlayhead() {
    if (!histBase) return;
    hctx.putImageData(histBase, 0, 0);
    const w = hist.width;
    const h = hist.height;
    const x = progress * w;
    const light = isLight();
    hctx.fillStyle = light ? 'rgba(244,242,236,0.55)' : 'rgba(6,8,13,0.5)';
    hctx.fillRect(x, 0, w - x, h);
    hctx.fillStyle = light ? '#0f172a' : '#f8fafc';
    hctx.fillRect(x - DPR, 0, 2 * DPR, h);
  }

  // ---------- controls ----------
  const playBtn = $('play');
  const PLAY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 2.5v11l9-5.5z"/></svg>';
  const PAUSE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3.5 2h3v12h-3zM9.5 2h3v12h-3z"/></svg>';
  function setPlaying(/** @type {boolean} */ p) {
    playing = p;
    if (playing && progress >= 1) progress = 0;
    playBtn.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (playing) loop();
  }
  playBtn.addEventListener('click', () => setPlaying(!playing));
  const SPEEDS = [0.5, 1, 2, 4, 8];
  const speedBtn = $('speed');
  speedBtn.addEventListener('click', () => {
    speed = /** @type {number} */ (SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
    speedBtn.textContent = `${speed}×`;
  });
  function applyTheme() {
    document.documentElement.dataset.theme = theme;
    drawHist();
    draw();
  }
  $('theme').addEventListener('click', () => {
    theme = isLight() ? 'dark' : 'light';
    applyTheme();
  });
  const track = $('track');
  let scrubbing = false;
  const scrubTo = (/** @type {PointerEvent} */ ev) => {
    const r = track.getBoundingClientRect();
    progress = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    draw();
  };
  track.addEventListener('pointerdown', (ev) => {
    scrubbing = true;
    track.setPointerCapture(ev.pointerId);
    scrubTo(ev);
  });
  track.addEventListener('pointermove', (ev) => scrubbing && scrubTo(ev));
  track.addEventListener('pointerup', () => {
    scrubbing = false;
  });
  track.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') progress = Math.min(1, progress + 0.02);
    else if (ev.key === 'ArrowLeft') progress = Math.max(0, progress - 0.02);
    else return;
    ev.preventDefault();
    draw();
  });

  // pan / zoom / pick
  let drag = /** @type {{x:number,y:number,px:number,py:number,moved:boolean}|null} */ (null);
  canvas.addEventListener('pointerdown', (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, px: panX, py: panY, moved: false };
    canvas.setPointerCapture(ev.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x;
    const dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    panX = drag.px + dx;
    panY = drag.py + dy;
    if (!playing) draw();
  });
  canvas.addEventListener('pointerup', (ev) => {
    canvas.classList.remove('dragging');
    if (drag && !drag.moved) pick(ev.clientX, ev.clientY);
    drag = null;
  });
  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const f = Math.exp(-ev.deltaY * 0.0015);
      const nz = Math.min(12, Math.max(0.4, zoom * f));
      const k = nz / zoom;
      panX = (panX + W / 2 - ev.clientX) * k - W / 2 + ev.clientX;
      panY = (panY + H / 2 - ev.clientY) * k - H / 2 + ev.clientY;
      zoom = nz;
      if (!playing) draw();
    },
    { passive: false },
  );
  canvas.addEventListener('dblclick', () => {
    zoom = 1;
    panX = 0;
    panY = 0;
    if (!playing) draw();
  });
  function pick(/** @type {number} */ x, /** @type {number} */ y) {
    const v = progress * V_END;
    let best = null;
    let bestD = 14 * 14;
    for (const f of allFiles) {
      if (v < f.vFirst || v > f.vEnd) continue;
      const dx = lastCx + f.x * lastScale - x;
      const dy = lastCy + f.y * lastScale - y;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    selected = best;
    showFile(best);
    if (!playing) draw();
  }
  const card = $('file-card');
  $('file-close').addEventListener('click', () => {
    selected = null;
    showFile(null);
    if (!playing) draw();
  });
  function showFile(/** @type {FNode|null} */ f) {
    card.classList.toggle('open', !!f);
    if (!f) return;
    $('fc-path').textContent = f.entry.path;
    const kinds = /** @type {Record<string, number>} */ ({});
    for (const i of f.evIdx) {
      const k = /** @type {Ev} */ (events[i]).kind;
      kinds[k] = (kinds[k] || 0) + 1;
    }
    $('fc-meta').textContent = `${f.entry.touches} events · ${Object.entries(kinds)
      .map(([k, n]) => `${n} ${k}`)
      .join(' · ')}`;
    const list = $('fc-list');
    list.textContent = '';
    for (const i of f.evIdx.slice(-60).reverse()) {
      const e = /** @type {Ev} */ (events[i]);
      const a = agentById.get(e.agent);
      const li = document.createElement('li');
      const when = document.createElement('span');
      when.className = 'when';
      when.textContent = fmtDate(e.t).slice(5);
      const dot = document.createElement('span');
      dot.className = 'dot';
      const k = /** @type {keyof typeof KIND} */ (e.kind);
      dot.style.background = KIND[k] ? KIND[k].color : '#fff';
      const what = document.createElement('span');
      const lines = e.add || e.del ? ` +${e.add || 0}/-${e.del || 0}` : '';
      what.textContent = `${e.kind} · ${a ? a.label : e.agent}${lines}`;
      li.append(when, dot, what);
      list.append(li);
    }
  }

  window.addEventListener('keydown', (ev) => {
    const tgt = /** @type {HTMLElement} */ (ev.target);
    if (tgt && tgt.id === 'track') return;
    if (ev.key === ' ') {
      ev.preventDefault();
      setPlaying(!playing);
    } else if (ev.key === 't' || ev.key === 'T') {
      theme = isLight() ? 'dark' : 'light';
      applyTheme();
    } else if (ev.key === 'ArrowRight') {
      progress = Math.min(1, progress + 0.02);
      draw();
    } else if (ev.key === 'ArrowLeft') {
      progress = Math.max(0, progress - 0.02);
      draw();
    } else if (ev.key === 'Escape') {
      selected = null;
      showFile(null);
      draw();
    }
  });

  // ---------- static panels ----------
  $('repo').textContent = options.title || data.meta.repo;
  document.title = `${options.title || data.meta.repo} · agentlapse`;
  const badges = $('badges');
  const addBadge = (/** @type {string} */ t) => {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = t;
    badges.append(b);
  };
  const days = Math.max(1, Math.round((data.meta.end - data.meta.start) / 86400000));
  const nTop = data.agents.filter((a) => a.role === 'session').length;
  addBadge(`${nTop} agent${nTop === 1 ? '' : 's'} · ${data.stats.subagents} subagents`);
  addBadge(`${days} day${days === 1 ? '' : 's'}`);
  if (data.meta.demo) addBadge('demo data');
  else if (data.meta.privacy.hashedPaths) addBadge('paths hashed');
  const kinds = $('kinds');
  for (const [k, def] of Object.entries(KIND)) {
    const row = document.createElement('div');
    row.className = 'kind';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = def.color;
    if (k === 'commit') dot.style.boxShadow = '0 0 0 1px var(--muted) inset';
    const label = document.createElement('span');
    label.textContent = def.label;
    row.append(dot, label);
    kinds.append(row);
  }
  const agentsBox = $('agents');
  const tops = [...data.agents.filter((a) => a.role === 'session'), ...data.agents.filter((a) => a.role === 'human')];
  const MAX_ROWS = 14;
  for (const a of tops.slice(0, MAX_ROWS)) {
    const subs = data.agents.filter((s) => s.parent === a.id);
    const row = document.createElement('div');
    row.className = 'agent';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = agentColor(a);
    const label = document.createElement('span');
    label.textContent = a.role === 'human' ? `${a.label}` : a.label;
    const small = document.createElement('small');
    small.textContent = a.role === 'human' ? 'commits' : subs.length ? `+${subs.length} sub` : '';
    const n = document.createElement('em');
    n.textContent = fmtNum(a.events + subs.reduce((s, x) => s + x.events, 0));
    row.append(dot, label, small, n);
    agentsBox.append(row);
    if (a.role !== 'human') agentRows.set(a.id, row);
    for (const sub of subs) subRows.push([sub.id, a.id]);
  }
  if (tops.length > MAX_ROWS) {
    const more = document.createElement('div');
    more.className = 'agent sub';
    more.textContent = `+${tops.length - MAX_ROWS} more`;
    agentsBox.append(more);
  }
  if (N) {
    $('t-start').textContent = fmtShort(/** @type {Ev} */ (events[0]).t);
    $('t-end').textContent = fmtShort(/** @type {Ev} */ (events[N - 1]).t);
  }

  // ---------- loop ----------
  let lastTs = 0;
  let raf = 0;
  function loop() {
    cancelAnimationFrame(raf);
    lastTs = 0;
    const tick = (/** @type {number} */ ts) => {
      if (!playing) return;
      if (lastTs) {
        const dt = Math.min(0.1, (ts - lastTs) / 1000);
        if (!scrubbing) progress = Math.min(1, progress + (dt * speed) / BASE_SEC);
      }
      lastTs = ts;
      draw();
      if (progress >= 1) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  // ---------- public hook (renderer / tests) ----------
  const api = {
    version: 1,
    ready: Promise.resolve(),
    /** Draw the frame at progress p (0..1) synchronously; pauses playback. */
    seek(/** @type {number} */ p) {
      playing = false;
      cancelAnimationFrame(raf);
      progress = Math.min(1, Math.max(0, p));
      draw();
    },
    duration: () => BASE_SEC,
    /** Fix the canvas to an exact CSS size (frame capture). */
    setSize(/** @type {number} */ w, /** @type {number} */ h, /** @type {number=} */ dpr) {
      fixedSize = true;
      W = w;
      H = h;
      DPR = dpr || 1;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      canvas.width = Math.round(w * DPR);
      canvas.height = Math.round(h * DPR);
      draw();
    },
    setTheme(/** @type {string} */ t) {
      theme = t === 'light' ? 'light' : 'dark';
      applyTheme();
    },
    /** Hide controls/legend (keeps the HUD) for clean frames. */
    setChrome(/** @type {boolean} */ on) {
      document.body.classList.toggle('nochrome', !on);
    },
    play: () => setPlaying(true),
    pause: () => setPlaying(false),
    state: () => ({ progress, playing, speed, zoom, theme, events: N, files: allFiles.length, selected: selected ? selected.entry.path : null }),
    /** Screen position (CSS px) of a file node in the last drawn frame, or null. */
    project(/** @type {string} */ p) {
      const f = fileByPath.get(p);
      return f ? { x: lastCx + f.x * lastScale, y: lastCy + f.y * lastScale } : null;
    },
  };
  /** @type {any} */ (window).agentlapse = api;

  // URL hash options: #t=0.5&paused&chrome=0&theme=light&speed=2
  function applyHash(/** @type {boolean} */ initial) {
    const hp = new URLSearchParams(location.hash.slice(1));
    if (hp.has('theme')) theme = hp.get('theme') === 'light' ? 'light' : 'dark';
    if (hp.get('chrome') === '0' || options.chrome === false) api.setChrome(false);
    else if (!initial) api.setChrome(true);
    if (hp.has('speed')) speed = Number(hp.get('speed')) || 1;
    speedBtn.textContent = `${speed}×`;
    if (hp.has('t')) progress = Math.min(1, Math.max(0, Number(hp.get('t')) || 0));
    document.documentElement.dataset.theme = theme;
    return hp;
  }
  const hp = applyHash(true);
  window.addEventListener('hashchange', () => {
    const h = applyHash(false);
    drawHist();
    if (h.has('paused')) setPlaying(false);
    else draw();
  });
  window.addEventListener('resize', resize);
  resize();
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  setPlaying(!(hp.has('paused') || reduced || options.autoplay === false));
})();
