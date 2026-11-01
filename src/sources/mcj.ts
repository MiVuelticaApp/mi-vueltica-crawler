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
};

export default mcjSource;
