import type SourceAdapter from './ISource.js';
import type { RawItem } from './ISource.js';

export interface ParseInput {
    source: SourceAdapter['id'];
    externalId: string;
    url: string;
    raw: RawItem;
    /**
     * Status that code (never the model) injects into create/update tool calls, e.g. "PUBLISHED" after a
     * `publicar` decision. When omitted, any status the model sends is stripped and the server default applies.
     */
    status?: string;
}

export type ParseAction = 'created' | 'updated' | 'skipped' | 'failed';

export interface ParseResult {
    action: ParseAction;
    eventId?: string;
    placeId?: string;
    /** Short explanation from the model (or the error that caused a failure). */
    reason: string;
    /** Tools the model invoked, in order — for logging/auditing. */
    toolCalls: { name: string; ok: boolean }[];
}

export default interface IAIParser {
    parse(input: ParseInput): Promise<ParseResult>;
}
