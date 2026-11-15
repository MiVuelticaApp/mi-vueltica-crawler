// Right-hand drawer: node inspector (items that reached a node, with Input | Output) and item trace.
import { esc, fmtMs, NODE_DEFS } from './graph.js';
import { isPublished, itemsAt, nodeStats, outcomeOf } from './model.js';

const chip = (v, cls = v) => `<span class="chip c-${esc(cls)}">${esc(v)}</span>`;

const ABOUT = {
  trigger: 'Inicio de la corrida (cron o manual). Muestra la configuración con que arrancó.',
  discover: 'Recorre el listado de la fuente y emite una URL por evento.',
  extract: 'Descarga la página del evento y extrae el JSON-LD y los metadatos.',
  prefilter: 'Validación barata: descarta páginas sin evento, sin nombre o sin fecha.',
  decisions: 'OpenAI Decisions evalúa la evidencia y decide publicar, moderación o rechazar.',
  parser: 'DeepSeek usa las herramientas MCP para buscar duplicados, lugares y crear o actualizar el evento.',
  result: 'Acción final que reportó el parser.',
  errors: 'Items que lanzaron una excepción (normalmente la descarga de la página).',
  'rej:prefilter': 'Rechazados por el prefiltro.',
  'rej:decisions': 'Rechazados por Decisions (veredicto "rechazar").',
};

export function jsonHtml(value) {
  if (value === undefined) return '<span class="muted">no registrado</span>';
  let text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (typeof value === 'string') {
    try {
      text = JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return `<pre class="json">${esc(value)}</pre>`;
    }
  }
  const html = esc(text).replace(
    /(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi,
    (m, str, colon, lit, num) =>
      str ? `<span class="${colon ? 'j-key' : 'j-str'}">${str}</span>${colon ?? ''}` : lit ? `<span class="j-lit">${lit}</span>` : `<span class="j-num">${num}</span>`,
  );
  return `<pre class="json">${html}</pre>`;
}

const kv = (rows) =>
  `<dl class="kv">${rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

function answersTable(answers) {
  if (!Array.isArray(answers) || !answers.length) return '';
  const bar = (p) => `<span class="prob"><span style="width:${Math.round(p * 100)}%"></span></span>${(p * 100).toFixed(0)}%`;
  const cell = (a) =>
    a.type === 'predicate' ? bar(a.probability)
    : a.type === 'choice' ? `<b>${esc(a.choice)}</b> <span class="muted">${(a.confidence * 100).toFixed(0)}%</span>`
    : a.type === 'score' ? `<b>${esc(a.score)}</b> ${esc(a.probabilities?.find((p) => p.value === a.score)?.label ?? '')} <span class="muted">${(a.confidence * 100).toFixed(0)}%</span>`
    : a.type === 'refusal' ? chip('refusal', 'failed') : esc(JSON.stringify(a));
  return `<table class="answers">${answers.map((a) => `<tr><td class="name">${esc(a.name)}</td><td>${cell(a)}</td></tr>`).join('')}</table>`;
}

function toolCallHtml(c, i, open = false) {
  return `<details class="tool" ${open ? 'open' : ''}><summary>${chip(c.ok ? 'ok' : 'error', c.ok ? 'created' : 'failed')} <span class="muted">${i + 1}.</span> ${esc(c.name)} <span class="muted">paso ${c.step + 1}</span></summary>
    <div class="lbl">args</div>${jsonHtml(c.args)}<div class="lbl">resultado</div>${jsonHtml(c.result)}</details>`;
}

function publishHtml(p) {
  return `<details class="tool"><summary>${chip(p.ok ? 'ok' : 'error', p.ok ? 'created' : 'failed')} publicar ${esc(p.target)} <code>${esc(p.id)}</code></summary>
    <div class="lbl">resultado</div>${jsonHtml(p.result)}</details>`;
}

/** Input and output of one node for one item. */
function nodeIO(nodeId, it, m) {
  switch (nodeId) {
    case 'discover':
      return { input: kv([['fuente', esc(m.start?.source)]]), output: jsonHtml({ externalId: it.externalId, url: it.url }) };
    case 'extract':
      return {
        input: kv([['url', it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.url)}</a>` : null]]),
        output:
          (it.imageUrl ? `<img class="thumb" src="${esc(it.imageUrl)}" alt="" loading="lazy">` : '') +
          kv([['título', esc(it.title)], ['fecha', esc(it.startDate)], ['lugar', esc(it.venue)]]) +
          `<div class="lbl">raw</div>${jsonHtml(it.raw)}`,
      };
    case 'prefilter':
    case 'rej:prefilter':
      return {
        input: kv([['título', esc(it.title)], ['fecha', esc(it.startDate)]]),
        output: it.prefilter ? (it.prefilter.reason ? `${chip('rechazado', 'rejected')} ${chip(it.prefilter.reason, 'pending')}` : chip('pasa', 'created')) : '<span class="muted">pendiente</span>',
      };
    case 'decisions':
    case 'rej:decisions': {
      if (it.decisionError) return { input: jsonHtml(undefined), output: `${chip('error', 'failed')} ${esc(it.decisionError)} <div class="muted">→ enviado a moderación</div>` };
      const d = it.decision;
      if (!d) return { input: '<span class="muted">pendiente</span>', output: '<span class="muted">pendiente</span>' };
      const attrs = [d.priceTier, ...(d.audiences ?? []), ...(d.freeFor ?? []).map((g) => `gratis:${g}`), d.wheelchairAccessible && 'accesible'].filter(Boolean);
      return {
        input: jsonHtml(d.evidence),
        output: `<div class="row">${chip(d.verdict)} ${attrs.map((a) => chip(a, 'pending')).join(' ')}</div>
          ${d.reasons?.length ? `<p>${d.reasons.map(esc).join(' · ')}</p>` : '<p class="muted">Sin observaciones.</p>'}${answersTable(d.answers)}`,
      };
    }
    case 'parser': {
      const r = it.result;
      const publishes = it.publishes ?? [];
      return {
        input: jsonHtml({ source: m.start?.source, externalId: it.externalId, url: it.url, verdict: it.decision?.verdict ?? null }),
        output:
          (r ? `<div class="row">${chip(r.action)} ${isPublished(it, m) ? chip('PUBLISHED', 'created') : ''} <span class="muted">${fmtMs(r.durationMs)}</span></div><p>${esc(r.reason)}</p>${kv([['event', r.eventId && `<code>${esc(r.eventId)}</code>`], ['place', r.placeId && `<code>${esc(r.placeId)}</code>`]])}` : '<p class="muted">en proceso…</p>') +
          (it.tools.length ? `<div class="lbl">${it.tools.length} llamadas MCP</div>${it.tools.map((c, i) => toolCallHtml(c, i)).join('')}` : '') +
          (publishes.length ? `<div class="lbl">publicación</div>${publishes.map(publishHtml).join('')}` : ''),
      };
    }
    case 'result':
      return { input: '', output: it.result ? `${chip(it.result.action)} ${esc(it.result.reason)}` : '<span class="muted">pendiente</span>' };
    case 'errors':
      return { input: '', output: it.error ? `<pre class="json">${esc(it.error.message)}</pre>` : '' };
    default:
      if (nodeId.startsWith('tool:')) {
        const calls = it.tools.filter((c) => `tool:${c.name}` === nodeId);
        return { input: '', output: calls.map((c, i) => toolCallHtml(c, i, calls.length === 1)).join('') || '<span class="muted">sin llamadas</span>' };
      }
      return { input: '', output: it.result ? `${chip(outcomeOf(it))} ${esc(it.result.reason)}` : '' };
  }
}

function nodeTitle(id) {
  const d = NODE_DEFS[id];
  if (d) return { icon: d.icon, title: d.title, sub: d.sub };
  if (id.startsWith('tool:')) return { icon: '⚙', title: id.slice(5), sub: 'MCP tool' };
  return { icon: '•', title: id, sub: '' };
}

function itemRow(it, selected) {
  const o = outcomeOf(it);
  return `<button class="irow ${selected ? 'sel' : ''}" data-seq="${it.seq}"><span class="num">#${it.seq}</span><span class="it">${esc(it.title || it.externalId || '…')}</span>${chip(o)}</button>`;
}

/** sel: { node, seq?, tab? } | { trace: seq } */
export function renderInspector(el, m, sel) {
  if (!sel) {
    el.classList.remove('open');
    el.innerHTML = '';
    return;
  }
  el.classList.add('open');
  if (sel.trace != null) return renderTrace(el, m, sel);

  const id = sel.node;
  const { icon, title, sub } = nodeTitle(id);
  const st = nodeStats(m).get(id) ?? { in: 0, out: 0, active: 0, errors: 0, avg: null };

  if (id === 'trigger') {
    el.innerHTML = header(icon, title, sub) + `<div class="sec"><p class="muted">${ABOUT.trigger}</p>${jsonHtml(m.start ?? undefined)}${m.end ? `<div class="lbl">run.end</div>${jsonHtml(m.end)}` : ''}</div>`;
    return;
  }

  const items = itemsAt(m, id).filter((it) => !sel.q || `${it.title} ${it.externalId}`.toLowerCase().includes(sel.q.toLowerCase()));
  const current = sel.seq != null ? m.items.get(sel.seq) : null;
  const tab = sel.tab ?? 'output';
  const io = current ? nodeIO(id, current, m) : null;

  el.innerHTML =
    header(icon, title, sub) +
    `<div class="sec stats">
      <div class="stat"><b>${st.in}</b><small>in</small></div><div class="stat"><b>${st.out}</b><small>out</small></div>
      <div class="stat"><b>${st.active}</b><small>en curso</small></div><div class="stat"><b class="${st.errors ? 'err' : ''}">${st.errors}</b><small>errores</small></div>
      <div class="stat"><b>${fmtMs(st.avg)}</b><small>promedio</small></div></div>
    ${ABOUT[id] ? `<p class="about muted">${ABOUT[id]}</p>` : ''}
    <div class="split">
      <div class="list"><input type="search" class="q" placeholder="Filtrar items…" value="${esc(sel.q ?? '')}">
        ${items.length ? items.map((it) => itemRow(it, it.seq === sel.seq)).join('') : '<p class="muted pad">Ningún item pasó por aquí todavía.</p>'}</div>
      <div class="io">${
        current
          ? `<div class="io-head"><b>#${current.seq}</b> ${esc(current.title || current.externalId)} <button class="link" data-trace="${current.seq}">ver recorrido →</button></div>
             ${io.input ? `<div class="tabs"><button data-tab="input" class="${tab === 'input' ? 'on' : ''}">Input</button><button data-tab="output" class="${tab === 'output' ? 'on' : ''}">Output</button></div>` : ''}
             <div class="io-body">${io.input && tab === 'input' ? io.input : io.output}</div>`
          : '<p class="muted pad">Elegí un item para ver su input y output en este nodo.</p>'
      }</div>
    </div>`;
}

function header(icon, title, sub, extra = '') {
  return `<div class="ihead"><div class="ic">${icon}</div><div><div class="ttl">${esc(title)} ${extra}</div><div class="sub muted">${esc(sub)}</div></div><button class="close" data-close title="Cerrar (Esc)">✕</button></div>`;
}

function renderTrace(el, m, sel) {
  const it = m.items.get(sel.trace);
  if (!it) {
    el.innerHTML = header('•', 'Item', '') + '<p class="muted pad">Item no encontrado.</p>';
    return;
  }
  const o = outcomeOf(it);
  const total = it.t.done && it.startT ? it.t.done - it.startT : null;
  const sections = it.path
    .filter((n) => n !== 'result' && !n.startsWith('out:'))
    .map((n) => {
      const { icon, title } = nodeTitle(n);
      const io = nodeIO(n, it, m);
      const ms = it.times[n];
      return `<div class="tstep"><div class="tdot"></div><div class="tbody">
        <button class="link th" data-goto="${esc(n)}">${icon} ${esc(title)}</button>${ms != null ? ` <span class="muted">${fmtMs(ms)}</span>` : ''}
        ${io.input ? `<details><summary class="muted">input</summary>${io.input}</details>` : ''}<div>${io.output}</div></div></div>`;
    })
    .join('');
  el.innerHTML =
    header('◉', `#${it.seq} ${it.title || it.externalId || ''}`, it.externalId ?? '', chip(o)) +
    `<div class="sec">${kv([['duración', fmtMs(total)], ['url', it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener">abrir fuente</a>` : null]])}</div>
     <div class="trace">${sections}</div>`;
}
