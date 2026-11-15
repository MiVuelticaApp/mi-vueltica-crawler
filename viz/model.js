// Folds run events into graph state. Pure and deterministic: replay = reset + re-apply up to a cursor.
//
// Node ids: trigger, discover, extract, prefilter, decisions, parser, result, tool:<name>,
//           out:created|updated|skipped|failed, rej:prefilter, rej:decisions, errors
// Edge ids: "<from>><to>" plus an optional lane, e.g. "decisions>parser#publicar".

export const OUTCOMES = ['created', 'updated', 'skipped', 'failed'];
const TERMINAL = (node) => node.startsWith('out:') || node.startsWith('rej:') || node === 'errors';

export function createModel() {
  return {
    start: null,
    end: null,
    items: new Map(),
    order: [],
    tools: new Map(), // name -> { calls, errors }
    edges: new Map(), // edgeId -> count
    nodeErrors: new Map(), // nodeId -> count
    firstT: null,
    lastT: null,
  };
}

export const edgeId = (from, to, lane) => `${from}>${to}${lane ? `#${lane}` : ''}`;
export const parseEdge = (id) => {
  const [ft, lane] = id.split('#');
  const [from, to] = ft.split('>');
  return { from, to, lane: lane ?? null };
};

function item(m, seq, t) {
  let it = m.items.get(seq);
  if (!it) {
    it = { seq, stage: 'discover', path: ['discover'], edges: [], tools: [], publishes: [], times: {}, t: {}, startT: t };
    m.items.set(seq, it);
    m.order.push(seq);
  }
  return it;
}

/** Moves an item along an edge; returns the transition for animation. */
function move(m, it, to, { lane = null, color = null } = {}) {
  const from = it.stage;
  const id = edgeId(from, to, lane);
  m.edges.set(id, (m.edges.get(id) ?? 0) + 1);
  it.edges.push(id);
  if (!it.path.includes(to)) it.path.push(to);
  it.stage = to;
  return { seq: it.seq, from, to, edge: id, color };
}

const bump = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);

/**
 * Applies one event. Returns transitions to animate:
 * [{ seq, from, to, edge, color, ping? }]. `ping` = a round-trip (parser ⇄ tool).
 */
export function applyEvent(m, ev) {
  const t = Date.parse(ev.t);
  if (!Number.isNaN(t)) {
    m.firstT ??= t;
    m.lastT = t;
  }
  const out = [];

  switch (ev.type) {
    case 'run.start':
      m.start = ev;
      for (const name of ev.mcpTools ?? []) if (!m.tools.has(name)) m.tools.set(name, { calls: 0, errors: 0 });
      bump(m.edges, edgeId('trigger', 'discover'));
      out.push({ seq: 0, from: 'trigger', to: 'discover', edge: edgeId('trigger', 'discover'), color: 'run' });
      return out;

    case 'run.end':
      m.end = ev;
      return out;

    case 'item.discovered': {
      const it = item(m, ev.seq, t);
      Object.assign(it, { externalId: ev.externalId, url: ev.url });
      it.t.discovered = t;
      out.push(move(m, it, 'extract'));
      return out;
    }

    case 'item.extracted': {
      const it = item(m, ev.seq, t);
      Object.assign(it, { title: ev.title, startDate: ev.startDate, venue: ev.venue, imageUrl: ev.imageUrl, raw: ev.raw });
      it.t.extracted = t;
      it.times.extract = t - (it.t.discovered ?? t);
      out.push(move(m, it, 'prefilter'));
      return out;
    }

    case 'item.prefilter': {
      const it = item(m, ev.seq, t);
      it.prefilter = { reason: ev.reason };
      it.t.prefilter = t;
      if (ev.reason) return out; // the following item.result (rejected) moves it
      const next = m.start?.decisionsEnabled === false ? 'parser' : 'decisions';
      out.push(move(m, it, next, next === 'parser' ? { lane: 'directo' } : {}));
      return out;
    }

    case 'item.decision': {
      const it = item(m, ev.seq, t);
      it.decision = ev;
      it.times.decisions = t - (it.t.prefilter ?? t);
      it.t.decided = t;
      if (ev.verdict === 'rechazar') out.push(move(m, it, 'rej:decisions', { color: 'rechazar' }));
      else out.push(move(m, it, 'parser', { lane: ev.verdict, color: ev.verdict }));
      return out;
    }

    case 'item.decision_error': {
      const it = item(m, ev.seq, t);
      it.decisionError = ev.message;
      it.times.decisions = t - (it.t.prefilter ?? t);
      it.t.decided = t;
      bump(m.nodeErrors, 'decisions');
      out.push(move(m, it, 'parser', { lane: 'moderacion', color: 'moderacion' }));
      return out;
    }

    case 'item.tool_call': {
      const it = item(m, ev.seq, t);
      it.tools.push(ev);
      const node = `tool:${ev.name}`;
      const stats = m.tools.get(ev.name) ?? { calls: 0, errors: 0 };
      stats.calls++;
      if (!ev.ok) stats.errors++;
      m.tools.set(ev.name, stats);
      if (!it.path.includes(node)) it.path.push(node);
      const id = edgeId('parser', node);
      bump(m.edges, id);
      if (!it.edges.includes(id)) it.edges.push(id);
      out.push({ seq: it.seq, from: 'parser', to: node, edge: id, color: ev.ok ? 'tool' : 'failed', ping: true });
      return out;
    }

    case 'item.publish': {
      const it = item(m, ev.seq, t);
      it.publishes.push(ev);
      if (!ev.ok) bump(m.nodeErrors, 'parser');
      return out;
    }

    case 'item.result': {
      const it = item(m, ev.seq, t);
      it.result = ev;
      it.t.done = t;
      if (ev.action === 'rejected') {
        if (!TERMINAL(it.stage)) out.push(move(m, it, 'rej:prefilter', { color: 'rejected' }));
        return out;
      }
      it.times.parser = t - (it.t.decided ?? it.t.prefilter ?? t);
      if (it.stage !== 'parser') it.stage = 'parser';
      out.push(move(m, it, 'result', { color: ev.action }));
      const outcome = OUTCOMES.includes(ev.action) ? ev.action : 'failed';
      if (outcome === 'failed') bump(m.nodeErrors, 'parser');
      out.push(move(m, it, `out:${outcome}`, { color: outcome }));
      return out;
    }

    case 'item.error': {
      const it = item(m, ev.seq, t);
      it.error = ev;
      it.t.done = t;
      bump(m.nodeErrors, it.stage);
      out.push(move(m, it, 'errors', { color: 'failed' }));
      return out;
    }
  }
  return out;
}

export const isDone = (it) => TERMINAL(it.stage);

export function outcomeOf(it) {
  if (it.error) return 'failed';
  if (it.result) return it.result.action;
  return 'pending';
}

/** `published` comes from the publish tool; runs recorded before it carried a `status` instead. */
export function isPublished(it, m) {
  const r = it.result;
  if (!r) return false;
  if ('published' in r) return r.published === true;
  return Boolean(r.status) && ['created', 'updated'].includes(r.action) && !m.start?.dryRun;
}

/** Totals for the top bar. */
export function totals(m) {
  const c = { created: 0, updated: 0, skipped: 0, rejected: 0, failed: 0, pending: 0, published: 0, items: m.order.length };
  for (const seq of m.order) {
    const it = m.items.get(seq);
    const o = outcomeOf(it);
    c[o in c ? o : 'failed']++;
    if (isPublished(it, m)) c.published++;
  }
  return c;
}

/** Per-node stats: in, out, active (items currently there), errors, avg ms. */
export function nodeStats(m) {
  const s = new Map();
  const get = (id) => {
    if (!s.has(id)) s.set(id, { in: 0, out: 0, active: 0, errors: m.nodeErrors.get(id) ?? 0, times: [] });
    return s.get(id);
  };
  for (const [id, n] of m.edges) {
    const { from, to } = parseEdge(id);
    if (to.startsWith('tool:')) continue; // tool calls are round-trips, not flow
    get(from).out += n;
    get(to).in += n;
  }
  for (const seq of m.order) {
    const it = m.items.get(seq);
    if (!isDone(it)) get(it.stage).active++;
    for (const [node, ms] of Object.entries(it.times)) if (ms >= 0) get(node).times.push(ms);
  }
  for (const [name, t] of m.tools) {
    const st = get(`tool:${name}`);
    st.in = t.calls;
    st.errors = t.errors;
  }
  get('discover').in = m.start ? 1 : 0;
  get('discover').out = m.order.length;
  for (const st of s.values()) st.avg = st.times.length ? st.times.reduce((a, b) => a + b, 0) / st.times.length : null;
  return s;
}

/** Items that went through a node (tool nodes: items that called the tool). */
export function itemsAt(m, nodeId) {
  return m.order.map((s) => m.items.get(s)).filter((it) => it.path.includes(nodeId) || (nodeId === 'discover'));
}
