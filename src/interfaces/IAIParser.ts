import type SourceAdapter from './ISource.js';
import type { RawItem } from './ISource.js';

export interface ParseInput {
    source: SourceAdapter['id'];
    externalId: string;
    url: string;
    raw: RawItem;
    /**
     * Applied by code to each tool call's arguments before it is sent (e.g. Decisions attributes, `sourceId`).
     * Never shown to the model.
     */
    patchArgs?(tool: string, args: Record<string, unknown>): Record<string, unknown>;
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
    /** Arguments actually sent to the tool. */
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
