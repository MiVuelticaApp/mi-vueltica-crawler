import { load } from 'cheerio';

import type SourceAdapter from '../interfaces/ISource.js';
import type { RawItem, RejectReason } from '../interfaces/ISource.js';

const BASE_URL = 'https://www.ucr.ac.cr';
const LISTING_PATH = '/actividades/';
const LISTING_DELAY_MS = 500;
/** Safety cap: the listing currently has ~2 pages; stop well before looping forever if pagination misbehaves. */
const MAX_LISTING_PAGES = 20;
/** Event detail pages: /actividades/YYYY/MM/DD/<slug>.html */
const EVENT_PATH_RE = /^\/actividades\/(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)\.html$/;

const USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server answers 503 to quick bursts, so retry transient statuses with backoff. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const RETRY_DELAYS_MS = [2000, 5000, 10000];

async function fetchHtml(url: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, {
            headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'es-CR,es;q=0.9' },
        });
        if (res.ok) return res.text();
        if (!RETRY_STATUSES.has(res.status) || attempt >= RETRY_DELAYS_MS.length) {
            throw new Error(`[ucr] GET ${url} failed with HTTP ${res.status}`);
        }
        await res.body?.cancel();
        await sleep(RETRY_DELAYS_MS[attempt]);
    }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Collapses whitespace (the site hard-wraps paragraphs and pads with tabs/&nbsp;). */
const clean = (s: string | null | undefined): string | null => str(s?.replace(/\s+/g, ' '));

/** Stable id from the URL path, e.g. "2026/10/06/fauna-que-resiste". */
function idFromUrl(url: string): string {
    const { pathname } = new URL(url, BASE_URL);
    const m = pathname.match(EVENT_PATH_RE);
    return m ? `${m[1]}/${m[2]}/${m[3]}/${decodeURIComponent(m[4])}` : pathname;
}

/** Normalizes an href to a canonical event URL, or null if it isn't an event detail page. */
function eventUrl(href: string | undefined): string | null {
    if (!href) return null;
    let url: URL;
    try {
        url = new URL(href, BASE_URL);
    } catch {
        return null;
    }
    if (url.hostname !== new URL(BASE_URL).hostname || !EVENT_PATH_RE.test(url.pathname)) return null;
    url.search = '';
    url.hash = '';
    return url.toString();
}

const MONTHS: Record<string, number> = {
    enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
    septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Lowercases and drops ordinal marks ("1° de junio" → "1 de junio"). */
const normalizeLabel = (label: string) => label.toLowerCase().replace(/(\d)\s*[°º]/g, '$1');

const MONTH_RE = '(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)';

/** Date from <time datetime> or, failing that, the YYYY/MM/DD in the URL. Usually the publish/start day. */
function fallbackDateOf(raw: RawItem): string | null {
    const fromAttr = str(raw?.datetimeAttr)?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
    if (fromAttr) return fromAttr;
    const m = new URL(raw.url, BASE_URL).pathname.match(EVENT_PATH_RE);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * Start date read from the label ("del 15 de octubre al …", "del 2 al 6 de noviembre", "jueves 5 de noviembre").
 * The <time datetime> attribute is sometimes the publish date rather than the start, so the label wins.
 */
export function labelStartDate(label: string | null, fallback: string | null): string | null {
    if (!label) return null;
    const l = normalizeLabel(label);
    // "del 2 al 6 de noviembre": the start shares the end's month.
    const shared = l.match(new RegExp(`\\b(\\d{1,2})\\s+(?:al|hasta(?:\\s+el)?)\\s+\\d{1,2}\\s+de\\s+${MONTH_RE}`));
    const single = l.match(new RegExp(`\\b(\\d{1,2})\\s+de\\s+${MONTH_RE}(?:[,\\s]+(?:del?\\s+)?(\\d{4}))?`));
    const m = shared ?? single;
    if (!m) return null;
    const day = Number(m[1]);
    const month = MONTHS[m[2]];
    if (!month || day < 1 || day > 31) return null;

    let year: number;
    const end = endDateOf(label, fallback);
    if (!shared && m[3]) year = Number(m[3]); // "5 de noviembre de 2026"
    else if (end) {
        // Range: anchor on the end's year; a start month after the end month means it began the year before.
        year = Number(end.slice(0, 4)) - (month > Number(end.slice(5, 7)) ? 1 : 0);
    } else {
        const ref = fallback?.match(/^(\d{4})-(\d{2})/);
        if (!ref) return null;
        // Published in December for a January event → next year; the reverse → previous year.
        const diff = month - Number(ref[2]);
        year = Number(ref[1]) + (diff <= -6 ? 1 : diff >= 6 ? -1 : 0);
    }
    return `${year}-${pad(month)}-${pad(day)}`;
}

function startDateOf(raw: RawItem): string | null {
    const fallback = fallbackDateOf(raw);
    return labelStartDate(raw?.dateLabel ?? null, fallback) ?? fallback;
}

/** End date from a range label like "del 6 de octubre al 6 de noviembre, 2026" or "del 2 al 6 de noviembre". */
export function endDateOf(label: string | null, startDate: string | null): string | null {
    if (!label) return null;
    const m = normalizeLabel(label).match(
        new RegExp(`\\b(?:al|hasta(?:\\s+el)?)\\s+(\\d{1,2})\\s+de\\s+${MONTH_RE}(?:[,\\s]+(?:del?\\s+)?(\\d{4}))?`),
    );
    if (!m) return null;
    const day = Number(m[1]);
    const month = MONTHS[m[2]];
    if (!month || day < 1 || day > 31) return null;
    let year = m[3] ? Number(m[3]) : NaN;
    if (Number.isNaN(year)) {
        const start = startDate?.match(/^(\d{4})-(\d{2})/);
        if (!start) return null;
        year = Number(start[1]) + (month < Number(start[2]) ? 1 : 0);
    }
    return `${year}-${pad(month)}-${pad(day)}`;
}

type Meridiem = 'am' | 'pm' | 'noon' | null;

function meridiemOf(s: string | undefined): Meridiem {
    if (!s) return null;
    const t = s.toLowerCase().replace(/[\s.]/g, '');
    if (t === 'am') return 'am';
    if (t === 'pm') return 'pm';
    if (t === 'm') return 'noon';
    return null;
}

function to24h(hour: number, minute: number, mer: Meridiem): number {
    if (mer === 'noon') return 12 * 60 + minute;
    if (mer === 'pm' && hour < 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
    return hour * 60 + minute;
}

const fmtMinutes = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;

/** Times from "de 8:00 a 11:00 a. m", "de 10:00 a. m. a 1:00 p. m.", "de 9:00 a. m. a 12:00 m.". Best effort. */
export function timesOf(label: string | null): { startTime: string | null; endTime: string | null } {
    const none = { startTime: null, endTime: null };
    if (!label) return none;
    label = label.replace(/(\d)\s*:\s*(\d{2})/g, '$1:$2'); // "7: 00 p. m."
    const m = label.match(
        /\bde\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?|m\.)?\s*a\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m\b\.?|p\.?\s*m\b\.?|m\b\.?)?/i,
    );
    if (!m) {
        // Single time: "5:00 p. m.", "a las 7:00 p. m." (meridiem required so day numbers never match).
        const s = label.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m\b\.?|p\.?\s*m\b\.?|m\.)/i);
        if (!s || Number(s[1]) > 23 || Number(s[2] ?? 0) > 59) return none;
        return { startTime: fmtMinutes(to24h(Number(s[1]), Number(s[2] ?? 0), meridiemOf(s[3]))), endTime: null };
    }
    const [h1, m1, h2, m2] = [Number(m[1]), Number(m[2] ?? 0), Number(m[4]), Number(m[5] ?? 0)];
    if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return none;
    const endMer = meridiemOf(m[6]);
    const end = to24h(h2, m2, endMer);
    let startMer = meridiemOf(m[3]);
    if (!startMer) startMer = endMer === 'noon' ? 'am' : endMer;
    let start = to24h(h1, m1, startMer);
    // "de 11:00 a 1:00 p. m." → the trailing p. m. only applies to the end.
    if (!m[3] && start > end) start = to24h(h1, m1, 'am');
    return { startTime: fmtMinutes(start), endTime: fmtMinutes(end) };
}

/** Maps the source's "Asistencia" text to the schema.org attendance-mode names the mcj source produces. */
function formatOf(asistencia: string | null): string | null {
    const a = asistencia?.toLowerCase();
    if (!a) return null;
    if (/h[ií]brid|bimodal|mixt/.test(a)) return 'MixedEventAttendanceMode';
    if (/presencial/.test(a)) return 'OfflineEventAttendanceMode';
    if (/virtual|en l[ií]nea|remot/.test(a)) return 'OnlineEventAttendanceMode';
    return asistencia;
}

const FIELD_KEYS: Record<string, string> = {
    'público': 'publico',
    costo: 'costo',
    lugar: 'lugar',
    organiza: 'organiza',
    colabora: 'colabora',
    'en el marco de': 'enElMarcoDe',
    participantes: 'participantes',
    asistencia: 'asistencia',
};

/** Parses the "<b>Label:</b> value<br/>" pairs inside the detail block. */
function labelledFields(html: string): Record<string, string | null> {
    const fields: Record<string, string | null> = {};
    const re = /<b>\s*([^<:]+?)\s*:\s*<\/b>([\s\S]*?)(?=<br\s*\/?>|<b>|<div|<\/div>|$)/gi;
    for (const m of html.matchAll(re)) {
        const key = FIELD_KEYS[m[1].trim().toLowerCase()];
        if (!key || fields[key]) continue;
        fields[key] = clean(load(`<div>${m[2]}</div>`)('div').text());
    }
    return fields;
}

const ucrSource: SourceAdapter = {
    id: 'ucr',

    async *discover() {
        const pageUrl = (page: number) => `${BASE_URL}${LISTING_PATH}${page > 1 ? `?pagina=${page}` : ''}`;
        const seen = new Set<string>();

        for (let page = 1; page <= MAX_LISTING_PAGES; page++) {
            if (page > 1) await sleep(LISTING_DELAY_MS);
            const $ = load(await fetchHtml(pageUrl(page)));

            let fresh = 0;
            for (const a of $('a[href]').toArray()) {
                const href = eventUrl($(a).attr('href'));
                if (!href || seen.has(href)) continue;
                seen.add(href);
                fresh++;
                yield { url: href, externalId: idFromUrl(href) };
            }
            // Pages past the end come back empty (or repeat what we've seen).
            if (fresh === 0) break;
        }
    },

    async extract(url: string): Promise<RawItem> {
        const $ = load(await fetchHtml(url));
        const $detail = $('.interna.detalle.evento').first();
        const $titulares = $detail.find('.titulares').first();
        const $h1 = $detail.find('h1').first();
        const $time = $titulares.find('time[datetime]').first();

        // Description: <p> children of the detail block, except values of a label (e.g. "Participantes: <p>…").
        const description = $detail
            .children('p')
            .toArray()
            .filter((p) => !$(p).prev().is('b'))
            .map((p) => clean($(p).text()))
            .filter(Boolean)
            .join('\n\n');

        const fields = labelledFields($detail.html() ?? '');
        const moreInfo = $detail.find('.mas a[href]').first().attr('href') ?? null;

        return {
            source: 'ucr',
            url,
            externalId: idFromUrl(url),
            fetchedAt: new Date().toISOString(),
            found: $detail.length > 0 && $h1.length > 0,
            title: clean($h1.text()),
            numericId: $h1.attr('title')?.match(/-\s*(\d+)\s*$/)?.[1] ?? null,
            modalidad: clean($titulares.find('.modalidad').first().text())?.replace(/:\s*$/, '') ?? null,
            category: clean($titulares.find('.categoria a').first().text()),
            datetimeAttr: str($time.attr('datetime')),
            // Human-readable date, e.g. "jueves 5 de noviembre, de 8:00 a 11:00 a. m" or "Inscripción abierta".
            dateLabel: clean($time.find('b').first().text()),
            description: description || null,
            fields,
            moreInfo,
            image:
                str($('meta[property="og:image"]').attr('content')) ??
                str($detail.find('.imagen-destacada img').first().attr('src')),
        };
    },

    prefilter(raw: RawItem): RejectReason | null {
        if (!raw?.found) return 'not-found';
        if (!raw.title) return 'invalid';
        const start = startDateOf(raw);
        if (!start || Number.isNaN(Date.parse(start))) return 'invalid';
        return null;
    },

    toEvidence(raw: RawItem) {
        const fields = raw?.fields ?? {};
        const startDate = startDateOf(raw);
        const { startTime, endTime } = timesOf(raw?.dateLabel ?? null);
        const extras = [
            raw?.dateLabel && `Fecha: ${raw.dateLabel}`,
            fields.publico && `Público: ${fields.publico}`,
            fields.organiza && `Organiza: ${fields.organiza}`,
            fields.colabora && `Colabora: ${fields.colabora}`,
            fields.enElMarcoDe && `En el marco de: ${fields.enElMarcoDe}`,
            fields.participantes && `Participantes: ${fields.participantes}`,
            raw?.moreInfo && `Más información: ${raw.moreInfo}`,
        ].filter(Boolean);

        return {
            source: 'ucr',
            url: raw.url,
            title: raw?.title ?? '',
            description: [raw?.description, extras.join('\n')].filter(Boolean).join('\n\n'),
            venue: fields.lugar ?? null,
            startDate,
            endDate: endDateOf(raw?.dateLabel ?? null, startDate),
            startTime,
            endTime,
            format: formatOf(fields.asistencia ?? null),
            categories: [raw?.modalidad, raw?.category].filter((c): c is string => !!str(c)),
            costoSegunFuente: fields.costo ?? null,
            imageUrl: raw?.image ?? null,
        };
    },
};

export default ucrSource;
