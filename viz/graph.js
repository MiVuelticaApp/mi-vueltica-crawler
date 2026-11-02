// SVG workflow canvas: nodes (HTML cards in foreignObject), bezier edges, animated tokens, pan/zoom.
import { parseEdge } from './model.js';

const SVG = 'http://www.w3.org/2000/svg';
const W = 184, H = 84; // main node size
const SW = 156, SH = 58; // small node size (tools, sinks)

export const NODE_DEFS = {
  trigger: { x: 0, y: 190, title: 'Run', sub: 'cron · manual', icon: '▶', kind: 'trigger' },
  discover: { x: 240, y: 190, title: 'Discover', sub: 'listado', icon: '⌕', kind: 'source' },
  extract: { x: 480, y: 190, title: 'Extract', sub: 'HTML → JSON-LD', icon: '⇣', kind: 'step' },
  prefilter: { x: 720, y: 190, title: 'Prefilter', sub: 'validación', icon: '⧩', kind: 'step' },
  decisions: { x: 960, y: 190, title: 'Decisions', sub: 'OpenAI quality gate', icon: '◇', kind: 'ai' },
  parser: { x: 1290, y: 190, title: 'AI Parser', sub: 'DeepSeek + MCP', icon: '✦', kind: 'ai' },
  result: { x: 1550, y: 190, title: 'Result', sub: 'switch', icon: '⑂', kind: 'switch' },
  'out:created': { x: 1790, y: 40, title: 'Created', sub: 'nuevo en la API', icon: '✓', kind: 'out', small: true },
  'out:updated': { x: 1790, y: 130, title: 'Updated', sub: 'actualizado', icon: '↻', kind: 'out', small: true },
  'out:skipped': { x: 1790, y: 220, title: 'Skipped', sub: 'ya existía', icon: '≡', kind: 'out', small: true },
  'out:failed': { x: 1790, y: 310, title: 'Failed', sub: 'parser falló', icon: '✕', kind: 'out', small: true },
  errors: { x: 494, y: 380, title: 'Errors', sub: 'excepción', icon: '⚠', kind: 'sink', small: true },
  'rej:prefilter': { x: 734, y: 380, title: 'Rejected', sub: 'prefiltro', icon: '⊘', kind: 'sink', small: true },
  'rej:decisions': { x: 974, y: 380, title: 'Rejected', sub: 'rechazar', icon: '⊘', kind: 'sink', small: true },
};

// Always drawn (dim until used). Others are drawn when they carry items.
const STATIC_EDGES = [
  'trigger>discover', 'discover>extract', 'extract>prefilter', 'prefilter>decisions', 'prefilter>rej:prefilter',
  'decisions>parser#publicar', 'decisions>parser#moderacion', 'decisions>rej:decisions', 'parser>result',
  'result>out:created', 'result>out:updated', 'result>out:skipped', 'result>out:failed',
];

const LANE_OFFSET = { publicar: -14, moderacion: 14 };

export class Graph {
  constructor(svg, { onNodeClick, onBackgroundClick } = {}) {
    this.svg = svg;
    this.onNodeClick = onNodeClick;
    this.onBackgroundClick = onBackgroundClick;
    this.nodes = new Map(); // id -> { def, el, fo }
    this.edges = new Map(); // id -> { path, label, labelBg, g }
    this.queues = new Map(); // seq -> Promise (token chains)
    this.view = loadView() ?? { x: 40, y: 40, k: 0.7 };
    this.tools = [];
    this.decisionsDisabled = false;

    svg.innerHTML = `
      <defs>
        <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" class="grid-dot"/></pattern>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="arrow"/></marker>
      </defs>
      <rect class="bg" width="100%" height="100%" fill="url(#grid)"/>
      <g class="viewport"><g class="edges"></g><g class="labels"></g><g class="nodes"></g><g class="tokens"></g></g>`;
    this.vp = svg.querySelector('.viewport');
    this.gEdges = svg.querySelector('.edges');
    this.gLabels = svg.querySelector('.labels');
    this.gNodes = svg.querySelector('.nodes');
    this.gTokens = svg.querySelector('.tokens');
    this.applyView();
    this.bindPanZoom();
  }

  // ---------- layout ----------

  /** (Re)builds the whole graph. `tools` = MCP tool names in display order. */
  build({ tools = [], source = null, decisionsDisabled = false } = {}) {
    this.tools = tools;
    this.decisionsDisabled = decisionsDisabled;
    this.gEdges.innerHTML = this.gLabels.innerHTML = this.gNodes.innerHTML = this.gTokens.innerHTML = '';
    this.nodes.clear();
    this.edges.clear();
    this.queues.clear();

    const defs = { ...NODE_DEFS };
    if (source) defs.discover = { ...defs.discover, sub: source };
    // MCP tools: 2-column grid under the parser.
    tools.forEach((name, i) => {
      defs[`tool:${name}`] = {
        x: 1220 + (i % 2) * (SW + 14),
        y: 380 + Math.floor(i / 2) * (SH + 16),
        title: name,
        sub: 'MCP tool',
        icon: '⚙',
        kind: 'tool',
        small: true,
      };
    });
    for (const [id, def] of Object.entries(defs)) this.addNode(id, def);

    const edgeIds = [...STATIC_EDGES, ...tools.map((n) => `parser>tool:${n}`)];
    if (decisionsDisabled) edgeIds.push('prefilter>parser#directo');
    for (const id of edgeIds) this.ensureEdge(id, true);
  }

  addNode(id, def) {
    const w = def.small ? SW : W, h = def.small ? SH : H;
    const fo = document.createElementNS(SVG, 'foreignObject');
    fo.setAttribute('x', def.x);
    fo.setAttribute('y', def.y);
    fo.setAttribute('width', w);
    fo.setAttribute('height', h);
    const el = document.createElement('div');
    el.className = `node k-${def.kind}${def.small ? ' small' : ''}`;
    el.dataset.node = id;
    el.innerHTML = `<div class="ic">${def.icon}</div><div class="tx"><div class="ttl" title="${esc(def.title)}">${esc(def.title)}</div><div class="sub">${esc(def.sub)}</div><div class="st"></div></div><div class="badge"></div><div class="ring"></div>`;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onNodeClick?.(id);
    });
    fo.appendChild(el);
    this.gNodes.appendChild(fo);
    this.nodes.set(id, { def: { ...def, w, h }, el, fo });
  }

  rect(id) {
    const n = this.nodes.get(id);
    return n ? { x: n.def.x, y: n.def.y, w: n.def.w, h: n.def.h } : null;
  }

  pathFor(id) {
    const { from, to, lane } = parseEdge(id);
    const a = this.rect(from), b = this.rect(to);
    if (!a || !b) return null;
    if (lane === 'directo') {
      const x1 = a.x + a.w, y1 = a.y + a.h / 2 - 20, x2 = b.x, y2 = b.y + b.h / 2 - 20;
      return `M${x1},${y1} C${x1 + 120},${y1 - 150} ${x2 - 120},${y2 - 150} ${x2},${y2}`;
    }
    if (b.y >= a.y + a.h) {
      // Downwards: bottom of A to top of B.
      const x1 = a.x + a.w / 2 + (to.startsWith('tool:') ? 0 : 0), y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y;
      const dy = Math.max(30, (y2 - y1) / 2);
      return `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
    }
    const off = LANE_OFFSET[lane] ?? 0;
    const x1 = a.x + a.w, y1 = a.y + a.h / 2 + off, x2 = b.x, y2 = b.y + b.h / 2 + off;
    const dx = Math.max(40, (x2 - x1) / 2);
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
  }

  ensureEdge(id, isStatic = false) {
    if (this.edges.has(id)) return this.edges.get(id);
    const d = this.pathFor(id);
    if (!d) return null;
    const { lane, to } = parseEdge(id);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', `edge${lane ? ` lane-${lane}` : ''}${to.startsWith('tool:') ? ' tool-edge' : ''}`);
    if (!to.startsWith('tool:')) path.setAttribute('marker-end', 'url(#arrow)');
    this.gEdges.appendChild(path);

    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', 'elabel');
    const bg = document.createElementNS(SVG, 'rect');
    const label = document.createElementNS(SVG, 'text');
    g.append(bg, label);
    this.gLabels.appendChild(g);
    const len = path.getTotalLength();
    const mid = path.getPointAtLength(len * (lane ? 0.42 : 0.5));
    g.setAttribute('transform', `translate(${mid.x},${mid.y})`);
    const e = { path, label, bg, g, isStatic, lane, len };
    this.edges.set(id, e);
    return e;
  }

  // ---------- state ----------

  update(model, stats, { crashed = false } = {}) {
    for (const [id, n] of this.nodes) {
      const st = stats.get(id) ?? { in: 0, out: 0, active: 0, errors: 0, avg: null };
      const el = n.el;
      const disabled = id === 'decisions' && this.decisionsDisabled;
      el.classList.toggle('disabled', disabled);
      el.classList.toggle('active', st.active > 0 && !crashed);
      el.classList.toggle('stuck', st.active > 0 && crashed);
      el.classList.toggle('used', st.in > 0 || st.out > 0 || (id === 'trigger' && !!model.start));
      el.classList.toggle('has-err', st.errors > 0);
      el.querySelector('.badge').textContent = st.errors > 0 ? st.errors : '';
      el.querySelector('.st').innerHTML = disabled ? 'deshabilitado' : statLine(id, st, model);
    }
    for (const [id, n] of model.edges) if (!this.edges.has(id)) this.ensureEdge(id);
    for (const [id, e] of this.edges) {
      const count = model.edges.get(id) ?? 0;
      e.path.classList.toggle('used', count > 0);
      e.path.style.display = !e.isStatic && count === 0 ? 'none' : '';
      e.g.style.display = count === 0 ? 'none' : '';
      if (count > 0) {
        const txt = e.lane && e.lane !== 'directo' ? `${e.lane} ${count}` : String(count);
        if (e.label.textContent !== txt) {
          e.label.textContent = txt;
          const bb = e.label.getBBox();
          e.bg.setAttribute('x', bb.x - 6);
          e.bg.setAttribute('y', bb.y - 2);
          e.bg.setAttribute('width', bb.width + 12);
          e.bg.setAttribute('height', bb.height + 4);
          e.bg.setAttribute('rx', (bb.height + 4) / 2);
        }
      }
    }
  }

  setSelected(id) {
    for (const [nid, n] of this.nodes) n.el.classList.toggle('selected', nid === id);
  }

  /** Lights up one item's path and dims the rest; null clears. */
  setHighlight(item) {
    const nodes = item ? new Set([...item.path, 'trigger']) : null;
    const edges = item ? new Set(item.edges) : null;
    if (item) edges.add('trigger>discover');
    this.svg.classList.toggle('tracing', !!item);
    for (const [id, n] of this.nodes) n.el.classList.toggle('lit', !!nodes?.has(id));
    for (const [id, e] of this.edges) {
      e.path.classList.toggle('lit', !!edges?.has(id));
      e.g.classList.toggle('lit', !!edges?.has(id));
    }
  }

  // ---------- tokens ----------

  /** Animates transitions; tokens of the same item play in sequence. */
  animate(transitions, speed = 1) {
    for (const tr of transitions) {
      const prev = this.queues.get(tr.seq) ?? Promise.resolve();
      const next = prev.then(() => this.runToken(tr, speed));
      this.queues.set(tr.seq, next);
    }
  }

  runToken(tr, speed) {
    const e = this.edges.get(tr.edge) ?? this.ensureEdge(tr.edge);
    if (!e) return Promise.resolve();
    const dot = document.createElementNS(SVG, 'circle');
    dot.setAttribute('r', tr.ping ? 4 : 6);
    dot.setAttribute('class', `token t-${tr.color ?? 'default'}`);
    this.gTokens.appendChild(dot);
    e.path.classList.add('flow');
    const target = this.nodes.get(tr.to)?.el;
    const dur = (tr.ping ? 380 : 650) / Math.max(speed, 0.25);
    const legs = tr.ping ? [[0, 1], [1, 0]] : [[0, 1]];

    return new Promise((resolve) => {
      let leg = 0, t0 = null;
      const step = (now) => {
        t0 ??= now;
        const p = Math.min(1, (now - t0) / dur);
        const [a, b] = legs[leg];
        const ease = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
        const pt = e.path.getPointAtLength(e.len * (a + (b - a) * ease));
        dot.setAttribute('cx', pt.x);
        dot.setAttribute('cy', pt.y);
        if (p < 1) return requestAnimationFrame(step);
        if (leg === 0 && target) {
          target.classList.remove('pulse');
          void target.offsetWidth;
          target.classList.add('pulse');
        }
        if (++leg < legs.length) {
          t0 = null;
          return requestAnimationFrame(step);
        }
        dot.remove();
        e.path.classList.remove('flow');
        resolve();
      };
      requestAnimationFrame(step);
    });
  }

  clearTokens() {
    this.gTokens.innerHTML = '';
    this.queues.clear();
  }

  // ---------- pan / zoom ----------

  applyView() {
    const { x, y, k } = this.view;
    this.vp.setAttribute('transform', `translate(${x},${y}) scale(${k})`);
    saveView(this.view);
  }

  fit() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of this.nodes.values()) {
      const r = n.def;
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y - (this.decisionsDisabled ? 90 : 0));
      x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
    }
    const { width, height } = this.svg.getBoundingClientRect();
    if (!width || !height || !Number.isFinite(x0)) return;
    const pad = 40;
    const k = Math.min((width - pad * 2) / (x1 - x0), (height - pad * 2) / (y1 - y0), 1.25);
    this.view = { k, x: (width - (x1 - x0) * k) / 2 - x0 * k, y: (height - (y1 - y0) * k) / 2 - y0 * k };
    this.applyView();
  }

  zoomBy(f, cx, cy) {
    const { width, height } = this.svg.getBoundingClientRect();
    cx ??= width / 2;
    cy ??= height / 2;
    const k = Math.min(2.5, Math.max(0.2, this.view.k * f));
    const r = k / this.view.k;
    this.view = { k, x: cx - (cx - this.view.x) * r, y: cy - (cy - this.view.y) * r };
    this.applyView();
  }

  bindPanZoom() {
    let drag = null;
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.node')) return;
      drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
      this.svg.setPointerCapture(e.pointerId);
      this.svg.classList.add('panning');
    });
    this.svg.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      this.view = { ...this.view, x: drag.vx + dx, y: drag.vy + dy };
      this.applyView();
    });
    const end = () => {
      if (drag && !drag.moved) this.onBackgroundClick?.();
      drag = null;
      this.svg.classList.remove('panning');
    };
    this.svg.addEventListener('pointerup', end);
    this.svg.addEventListener('pointercancel', end);
    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.svg.getBoundingClientRect();
      this.zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }
}

function statLine(id, st, model) {
  const avg = st.avg != null ? ` · ⌀ ${fmtMs(st.avg)}` : '';
  const act = st.active > 0 ? `<b class="live">${st.active} en curso</b> · ` : '';
  if (id === 'trigger') return model.start ? (model.end ? `terminó · exit ${model.end.exitCode}` : 'corriendo') : 'esperando';
  if (id === 'discover') return `${act}${st.out} encontrados`;
  if (id.startsWith('tool:')) return `${st.in} llamadas${st.errors ? ` · <b class="err">${st.errors} err</b>` : ''}`;
  if (id.startsWith('out:') || id.startsWith('rej:') || id === 'errors') return `${st.in} items`;
  return `${act}in ${st.in} · out ${st.out}${avg}`;
}

export const fmtMs = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function loadView() {
  try {
    const v = JSON.parse(localStorage.getItem('viz.view'));
    return v && Number.isFinite(v.k) ? v : null;
  } catch {
    return null;
  }
}
function saveView(v) {
  try {
    localStorage.setItem('viz.view', JSON.stringify(v));
  } catch {
    // Storage unavailable.
  }
}
