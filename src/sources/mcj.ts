import { load } from 'cheerio';

import type SourceAdapter from '../interfaces/ISource.js';
import type { RawItem, RejectReason } from '../interfaces/ISource.js';

const BASE_URL = 'https://agenda.mcj.go.cr';
const LISTING_PATH = '/listado-eventos';
const EVENT_PATH_PREFIX = '/evento/';
const LISTING_DELAY_MS = 500;

const USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchHtml(url: string): Promise<string> {
    const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'es-CR,es;q=0.9' },
    });
    if (!res.ok) {
        throw new Error(`[mcj] GET ${url} failed with HTTP ${res.status}`);
    }
    return res.text();
}

function slugFromUrl(url: string): string {
    const { pathname } = new URL(url, BASE_URL);
    return pathname.startsWith(EVENT_PATH_PREFIX)
        ? decodeURIComponent(pathname.slice(EVENT_PATH_PREFIX.length).replace(/\/+$/, ''))
        : pathname;
}

function hasType(node: any, type: string): boolean {
    const t = node?.['@type'];
    return Array.isArray(t) ? t.includes(type) : t === type;
}

/** Returns the schema.org Event node from the page's JSON-LD, or null if absent. */
function findJsonLdEvent($: ReturnType<typeof load>): Record<string, any> | null {
    for (const el of $('script[type="application/ld+json"]').toArray()) {
        let data: any;
        try {
            data = JSON.parse($(el).contents().text());
        } catch {
            continue;
        }
        const nodes = (Array.isArray(data) ? data : [data]).flatMap((d: any) =>
            Array.isArray(d?.['@graph']) ? d['@graph'] : [d],
        );
        const event = nodes.find((n: any) => hasType(n, 'Event'));
        if (event) return event;
    }
    return null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Splits an ISO-ish date ("2026-10-31T19:00:00-06:00") into its date and HH:MM parts. */
function splitDateTime(value: unknown): { date: string | null; time: string | null } {
    const s = str(value);
    if (!s) return { date: null, time: null };
    const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
    return m ? { date: m[1], time: m[2] ?? null } : { date: s, time: null };
}

function venueOf(location: any): string | null {
    const loc = Array.isArray(location) ? location[0] : location;
    if (!loc) return null;
    if (typeof loc === 'string') return str(loc);
    const address = loc.address;
    const addressText =
        typeof address === 'string'
            ? address
            : [address?.streetAddress, address?.addressLocality, address?.addressRegion].filter(Boolean).join(', ');
    return [str(loc.name), str(addressText)].filter(Boolean).join(' — ') || null;
}

/** Cost as the source states it in JSON-LD, without interpreting it. */
function costOf(event: any): string | null {
    if (event?.isAccessibleForFree === true || event?.isAccessibleForFree === 'true') return 'Gratis';
    const offers = (Array.isArray(event?.offers) ? event.offers : event?.offers ? [event.offers] : []).filter(Boolean);
    const prices = offers
        .map((o: any) => (o.price !== undefined ? `${o.price}${o.priceCurrency ? ` ${o.priceCurrency}` : ''}` : null))
        .filter(Boolean);
    return prices.length ? prices.join(' / ') : null;
}

function imageOf(raw: RawItem): string | null {
    const img = raw?.event?.image;
    const first = Array.isArray(img) ? img[0] : img;
    return str(typeof first === 'object' ? first?.url : first) ?? str(raw?.og?.image);
}

const mcjSource: SourceAdapter = {
    id: 'mcj',

    async *discover() {
        const pageUrl = (page: number) => `${BASE_URL}${LISTING_PATH}?page=${page}`;
        const seen = new Set<string>();

        let lastPage = 1;
        for (let page = 1; page <= lastPage; page++) {
            if (page > 1) await sleep(LISTING_DELAY_MS);
            const $ = load(await fetchHtml(pageUrl(page)));

            if (page === 1) {
                $('a[href*="listado-eventos?page="]').each((_, a) => {
                    const n = Number(new URL($(a).attr('href')!, BASE_URL).searchParams.get('page'));
                    if (Number.isInteger(n) && n > lastPage) lastPage = n;
                });
            }

            for (const a of $(`a[href^="${EVENT_PATH_PREFIX}"]`).toArray()) {
                const url = new URL($(a).attr('href')!, BASE_URL);
                url.search = '';
                url.hash = '';
                const href = url.toString();
                if (seen.has(href)) continue;
                seen.add(href);
                yield { url: href, externalId: slugFromUrl(href) };
            }
        }
    },

    async extract(url: string): Promise<RawItem> {
        const $ = load(await fetchHtml(url));
        const meta = (prop: string) => $(`meta[property="${prop}"]`).attr('content') ?? null;

        return {
            source: 'mcj',
            url,
            externalId: slugFromUrl(url),
            fetchedAt: new Date().toISOString(),
            event: findJsonLdEvent($),
            og: { title: meta('og:title'), image: meta('og:image') },
            // Human-readable date badge rendered next to the title, e.g. "31 de octubre - 1 de noviembre 2026".
            dateLabel: $('h1').first().prev('div').text().trim() || null,
        };
    },

    prefilter(raw: RawItem): RejectReason | null {
        const event = raw?.event;
        if (!event) return 'not-found';
        if (!event.name || !event.startDate) return 'invalid';
        if (Number.isNaN(Date.parse(event.startDate))) return 'invalid';
        return null;
    },

    toEvidence(raw: RawItem) {
        const event = raw?.event ?? {};
        const start = splitDateTime(event.startDate);
        const end = splitDateTime(event.endDate);
        const keywords = event.keywords;
        return {
            source: 'mcj',
            url: raw.url,
            title: str(event.name) ?? str(raw?.og?.title) ?? '',
            description: str(event.description) ?? '',
            venue: venueOf(event.location),
            startDate: start.date,
            endDate: end.date,
            startTime: start.time,
            endTime: end.time,
            format: str(event.eventAttendanceMode)?.replace(/^https?:\/\/schema\.org\//, '') ?? null,
            categories: Array.isArray(keywords)
                ? keywords.filter((k: unknown) => typeof k === 'string')
                : typeof keywords === 'string'
                  ? keywords.split(',').map((k) => k.trim()).filter(Boolean)
                  : [],
            costoSegunFuente: costOf(event),
            imageUrl: imageOf(raw),
        };
    },
};

export default mcjSource;
