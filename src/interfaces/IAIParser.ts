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

export interface ToolCallTrace {
    /** Model round-trip the call belongs to (0-based). */
    step: number;
    name: string;
    /** Arguments actually sent to the tool (after code-controlled fields such as `status` are applied). */
    args: Record<string, unknown>;
    ok: boolean;
    result: string;
}

/** Optional observers, e.g. for the run visualizer. They must not throw. */
export interface ParseHooks {
    onToolCall?(call: ToolCallTrace): void;
}

export default interface IAIParser {
    parse(input: ParseInput, hooks?: ParseHooks): Promise<ParseResult>;
}
