import { esc, fmtMs, Graph } from './graph.js';
import { renderInspector } from './inspector.js';
import { applyEvent, createModel, itemsAt, nodeStats, outcomeOf, totals } from './model.js';

const $ = (s) => document.querySelector(s);

const state = {
  runs: [],
  selId: null,
  stream: null,
  events: [],
  model: createModel(),
  cursor: 0, // events applied to the model
  mode: 'live', // live | replay
  playing: false,
  speed: 5,
  vt: 0, // replay virtual time (ms epoch)
  sel: null, // inspector selection
  graphSig: '',
  inspSig: '',
};

const graph = new Graph($('#canvas'), {
  onNodeClick: (id) => {
    state.sel = state.sel?.node === id && state.sel.seq == null ? null : { node: id, seq: state.sel?.seq ?? state.sel?.trace ?? null };
    if (state.sel && state.sel.seq != null && !itemsAt(state.model, id).some((it) => it.seq === state.sel.seq)) state.sel.seq = null;
    render();
  },
  onBackgroundClick: () => {
    if (state.sel) {
      state.sel = null;
      render();
    }
  },
});

// ---------- runs ----------

async function loadRuns() {
  try {
    const data = await (await fetch('/api/runs')).json();
    state.runs = data.runs;
    $('#dir').textContent = data.dir;
  } catch {
    // Server restarting; the index stream will retry.
  }
  renderRunMenu();
  scheduleRender();
}

const currentRun = () => state.runs.find((r) => r.id === state.selId) ?? null;
function runStatus() {
  if (state.model.end) return 'done';
  return currentRun()?.status ?? (state.selId ? 'running' : null);
}

function renderRunMenu() {
  const r = currentRun();
  $('#runBtn').innerHTML = r
    ? `<b>${esc(r.source)}</b> <span class="muted">${new Date(r.startedAt).toLocaleString()}</span> ▾`
    : state.runs.length ? 'Elegir corrida ▾' : 'Sin corridas';
  $('#runMenu').innerHTML = state.runs.length
    ? state.runs
        .map((x) => {
          const total = Object.values(x.counts).reduce((a, b) => a + b, 0) || 1;
          const bar = ['created', 'updated', 'skipped', 'rejected', 'failed']
            .map((k) => (x.counts[k] ? `<span class="b-${k}" style="width:${(x.counts[k] / total) * 100}%"></span>` : ''))
            .join('');
          return `<button class="mrun ${x.id === state.selId ? 'sel' : ''}" data-run="${esc(x.id)}">
            <div class="top"><b>${esc(x.source)}</b><span>${x.dryRun ? '<span class="chip c-dry">dry</span> ' : ''}<span class="chip c-${x.status}">${x.status}</span></span></div>
            <div class="muted small">${new Date(x.startedAt).toLocaleString()} · ${fmtMs(x.durationMs)} · ${x.items} items</div>
            <div class="mbar">${bar}</div></button>`;
        })
        .join('')
    : '<p class="muted pad">Todavía no hay corridas. Corré <code>npm run crawl &lt;sourceId&gt;</code>.</p>';
}

$('#runBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#runMenu').classList.toggle('open');
});
document.addEventListener('click', () => $('#runMenu').classList.remove('open'));
$('#runMenu').addEventListener('click', (e) => {
  const id = e.target.closest('[data-run]')?.dataset.run;
  if (id) selectRun(id);
});

function resetModel() {
  state.model = createModel();
  state.cursor = 0;
  graph.clearTokens();
}

function selectRun(id) {
  state.selId = id;
  state.stream?.close();
  state.events = [];
  state.sel = null;
  state.mode = 'live';
  state.playing = false;
  state.graphSig = '';
  resetModel();
  renderRunMenu();
  render();

  const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/stream`);
  state.stream = es;
  let backlog = true;
  es.addEventListener('events', (msg) => {
    state.events.push(...JSON.parse(msg.data));
    if (state.mode === 'replay') return; // the replay loop consumes new events
    advanceTo(state.events.length, { animate: !backlog });
    if (backlog) {
      backlog = false;
      requestAnimationFrame(() => graph.fit());
    }
  });
  es.addEventListener('end', () => {
    es.close();
    loadRuns();
  });
}

/** Applies events up to index `n`, optionally animating tokens. */
function advanceTo(n, { animate = false, speed = 1 } = {}) {
  while (state.cursor < n) {
    const tr = applyEvent(state.model, state.events[state.cursor++]);
    if (animate && tr.length) {
      ensureGraph();
      graph.animate(tr, speed);
    }
  }
  scheduleRender();
}

function ensureGraph() {
  const m = state.model;
  const tools = [...m.tools.keys()];
  const sig = JSON.stringify([tools, m.start?.source, m.start?.decisionsEnabled === false]);
  if (sig === state.graphSig) return;
  const first = !state.graphSig;
  state.graphSig = sig;
  graph.build({ tools, source: m.start?.source ?? currentRun()?.source, decisionsDisabled: m.start?.decisionsEnabled === false });
  if (first) graph.fit();
}

// ---------- replay ----------

const evT = (i) => Date.parse(state.events[i]?.t);
const spanT = () => [evT(0), evT(state.events.length - 1)];

function startReplay() {
  if (!state.events.length) return;
  state.mode = 'replay';
  if (state.cursor >= state.events.length || !state.playing) {
    if (state.cursor >= state.events.length) {
      resetModel();
      state.vt = evT(0);
    }
  }
  if (!Number.isFinite(state.vt) || state.vt < evT(0)) state.vt = evT(state.cursor) || evT(0);
  state.playing = true;
  let last = performance.now();
  const tick = (now) => {
    if (!state.playing) return;
    const dt = now - last;
    last = now;
    state.vt += dt * state.speed;
    const nextT = evT(state.cursor);
    // Compress idle gaps so long LLM calls don't stall the replay.
    if (Number.isFinite(nextT) && nextT - state.vt > 1500 * state.speed) state.vt = nextT - 250 * state.speed;
    let n = state.cursor;
    while (n < state.events.length && evT(n) <= state.vt) n++;
    if (n > state.cursor) advanceTo(n, { animate: true, speed: state.speed });
    if (state.cursor >= state.events.length) {
      state.playing = false;
      state.mode = runStatus() === 'running' ? 'live' : 'replay';
      return scheduleRender();
    }
    renderReplay();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  scheduleRender();
}

function pauseReplay() {
  state.playing = false;
  scheduleRender();
}

/** Rebuilds the model up to a fraction of the run's time span (no animation). */
function scrubTo(frac) {
  const [t0, t1] = spanT();
  state.mode = 'replay';
  state.playing = false;
  state.vt = t0 + (t1 - t0) * frac;
  resetModel();
  let n = 0;
  while (n < state.events.length && evT(n) <= state.vt) n++;
  advanceTo(n);
}

$('#play').addEventListener('click', () => (state.playing ? pauseReplay() : startReplay()));
$('#scrub').addEventListener('input', (e) => scrubTo(Number(e.target.value) / 1000));
$('#speed').addEventListener('click', (e) => {
  const s = Number(e.target.closest('[data-speed]')?.dataset.speed);
  if (s) {
    state.speed = s;
    renderReplay();
  }
});
$('#live').addEventListener('click', () => {
  state.playing = false;
  state.mode = 'live';
  advanceTo(state.events.length);
});

function renderReplay() {
  const [t0, t1] = spanT();
  const live = runStatus() === 'running';
  const atEnd = state.cursor >= state.events.length;
  $('#play').textContent = state.playing ? '⏸' : atEnd ? '↺' : '▶';
  $('#play').title = state.playing ? 'Pausa' : 'Reproducir la corrida';
  $('#play').disabled = !state.events.length;
  $('#scrub').disabled = !state.events.length;
  const cur = state.mode === 'replay' ? state.vt : t1;
  if (Number.isFinite(t0) && t1 > t0) $('#scrub').value = String(Math.round(((Math.min(cur, t1) - t0) / (t1 - t0)) * 1000));
  else $('#scrub').value = '1000';
  $('#clock').textContent = Number.isFinite(t0) ? `${fmtMs(Math.max(0, Math.min(cur, t1) - t0))} / ${fmtMs(t1 - t0)}` : '';
  for (const b of document.querySelectorAll('#speed [data-speed]')) b.classList.toggle('on', Number(b.dataset.speed) === state.speed);
  $('#live').hidden = !(live && state.mode === 'replay');
}

// ---------- render ----------

let pending = false;
function scheduleRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    render();
  });
}

function render() {
  const m = state.model;
  const status = runStatus();
  $('#empty').hidden = !!state.selId;
  if (state.selId) ensureGraph();

  const stats = nodeStats(m);
  graph.update(m, stats, { crashed: status === 'crashed' && state.mode !== 'replay' });

  // Top bar
  const c = totals(m);
  $('#status').innerHTML = status ? `<span class="chip c-${status}">${status}</span>${m.start?.dryRun ? ' <span class="chip c-dry">dry run</span>' : ''}${state.mode === 'replay' ? ' <span class="chip c-replay">replay</span>' : ''}` : '';
  $('#counters').innerHTML = ['created', 'updated', 'skipped', 'rejected', 'failed', 'published']
    .map((k) => `<span class="ctr k-${k}" title="${k}"><b>${c[k]}</b>${k}</span>`)
    .join('');

  // Executions strip
  const crashed = status === 'crashed' && state.mode !== 'replay';
  const traced = state.sel?.trace ?? state.sel?.seq;
  $('#strip').innerHTML = m.order.length
    ? m.order
        .map((seq) => {
          const it = m.items.get(seq);
          const o = outcomeOf(it);
          return `<button class="ex o-${o}${o === 'pending' && crashed ? ' stuck' : ''}${traced === seq ? ' sel' : ''}" data-seq="${seq}" title="#${seq} ${esc(it.title || it.externalId || '')} — ${o}">${seq}</button>`;
        })
        .join('')
    : `<span class="muted small">${state.selId ? 'Sin items todavía…' : ''}</span>`;

  // Selection
  const item = traced != null ? m.items.get(traced) : null;
  graph.setHighlight(item ?? null);
  graph.setSelected(state.sel?.node ?? null);
  renderInspectorIfChanged(stats);
  renderReplay();
}

function renderInspectorIfChanged(stats) {
  const m = state.model, sel = state.sel;
  const it = sel ? m.items.get(sel.trace ?? sel.seq) : null;
  const ver = (x) => (x ? `${x.path.length}.${x.tools.length}.${x.result ? 1 : 0}.${x.decision ? 1 : 0}.${x.error ? 1 : 0}.${x.raw ? 1 : 0}` : '');
  const ns = sel?.node ? stats.get(sel.node) : null;
  const sig = `${JSON.stringify(sel)}|${ver(it)}|${ns ? `${ns.in}.${ns.out}.${ns.active}.${ns.errors}` : ''}|${m.end ? 1 : 0}|${state.selId}`;
  if (sig === state.inspSig) return;
  state.inspSig = sig;
  const el = $('#inspector');
  const scrolls = [...el.querySelectorAll('.list, .io-body, .trace')].map((n) => n.scrollTop);
  const open = new Set([...el.querySelectorAll('details[open] > summary')].map((s) => s.textContent));
  const focused = document.activeElement?.classList.contains('q');
  renderInspector(el, m, sel);
  [...el.querySelectorAll('.list, .io-body, .trace')].forEach((n, i) => (n.scrollTop = scrolls[i] ?? 0));
  for (const s of el.querySelectorAll('details > summary')) if (open.has(s.textContent)) s.parentElement.open = true;
  if (focused) {
    const q = el.querySelector('.q');
    q?.focus();
    q?.setSelectionRange(q.value.length, q.value.length);
  }
}

$('#strip').addEventListener('click', (e) => {
  const seq = Number(e.target.closest('[data-seq]')?.dataset.seq);
  if (!seq) return;
  state.sel = state.sel?.trace === seq ? null : { trace: seq };
  render();
});

const insp = $('#inspector');
insp.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-close]')) state.sel = null;
  else if (t.closest('.irow')) state.sel = { ...state.sel, seq: Number(t.closest('.irow').dataset.seq) };
  else if (t.closest('[data-tab]')) state.sel = { ...state.sel, tab: t.closest('[data-tab]').dataset.tab };
  else if (t.closest('[data-trace]')) state.sel = { trace: Number(t.closest('[data-trace]').dataset.trace) };
  else if (t.closest('[data-goto]')) state.sel = { node: t.closest('[data-goto]').dataset.goto, seq: state.sel.trace };
  else return;
  render();
});
insp.addEventListener('input', (e) => {
  if (e.target.classList.contains('q')) {
    state.sel = { ...state.sel, q: e.target.value };
    render();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.sel) {
    state.sel = null;
    render();
  }
  if (e.key === ' ' && e.target === document.body && state.events.length) {
    e.preventDefault();
    state.playing ? pauseReplay() : startReplay();
  }
});

$('#zin').addEventListener('click', () => graph.zoomBy(1.2));
$('#zout').addEventListener('click', () => graph.zoomBy(1 / 1.2));
$('#zfit').addEventListener('click', () => graph.fit());

// ---------- live index ----------

const index = new EventSource('/api/stream');
let refresh;
index.addEventListener('runs-changed', () => {
  clearTimeout(refresh);
  refresh = setTimeout(async () => {
    const before = new Set(state.runs.map((r) => r.id));
    await loadRuns();
    const fresh = state.runs.find((r) => !before.has(r.id) && r.status === 'running');
    const watchingFinished = state.model.end && state.mode === 'live' && !state.sel;
    if (fresh && (!state.selId || watchingFinished)) selectRun(fresh.id);
  }, 300);
});

await loadRuns();
const first = state.runs.find((r) => r.status === 'running') ?? state.runs[0];
if (first) selectRun(first.id);
else render();
