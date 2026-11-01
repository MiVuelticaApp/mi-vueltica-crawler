import type SourceAdapter from './interfaces/ISource.js';
import mcjSource from './sources/mcj.js';

const sources: SourceAdapter[] = [mcjSource];

for (const source of sources) {
    let accepted = 0;
    let rejected = 0;
    let failed = 0;

    for await (const { url, externalId } of source.discover()) {
        try {
            const raw = await source.extract(url);
            const reason = source.prefilter?.(raw) ?? null;

            if (reason) {
                rejected++;
                console.warn(`[${source.id}] rejected (${reason}) ${externalId}`);
                continue;
            }

            accepted++;
            console.log(`[${source.id}] ${externalId}`);
            console.dir(raw, { depth: null });
        } catch (err) {
            failed++;
            console.error(`[${source.id}] failed ${url}:`, err instanceof Error ? err.message : err);
        }
    }

    console.log(`[${source.id}] done — accepted: ${accepted}, rejected: ${rejected}, failed: ${failed}`);
}
