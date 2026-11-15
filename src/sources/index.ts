import type SourceAdapter from '../interfaces/ISource.js';
import mcjSource from './mcj.js';
import ucrSource from './ucr.js';

/** Registry of crawlable sources, keyed by the id used on the command line (`npm run crawl <id>`). */
export const SOURCES: Record<string, SourceAdapter> = {
    [mcjSource.id]: mcjSource,
    [ucrSource.id]: ucrSource,
};
