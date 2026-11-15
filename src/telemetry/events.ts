// Structured events written by each crawl run (one JSON object per line) and read by the visualizer.
// `seq` is the item's 1-based index within the run.

export type RunEvent =
    | {
          type: 'run.start';
          runId: string;
          source: string;
          pid: number;
          dryRun: boolean;
          maxItems: number | null;
          decisionsEnabled: boolean;
          mcpTools: string[];
      }
    | { type: 'item.discovered'; seq: number; externalId: string; url: string }
    | { type: 'item.extracted'; seq: number; title: string | null; startDate: string | null; venue: string | null; imageUrl: string | null; raw?: unknown }
    | { type: 'item.prefilter'; seq: number; reason: string | null }
    | {
          type: 'item.decision';
          seq: number;
          verdict: string;
          reasons: string[];
          priceTier: string | null;
          audiences: string[];
          freeFor: string[];
          wheelchairAccessible: boolean;
          answers: unknown;
          /** Evidence object sent to the decision engine. */
          evidence?: unknown;
      }
    | { type: 'item.decision_error'; seq: number; message: string }
    | { type: 'item.tool_call'; seq: number; step: number; name: string; args: unknown; ok: boolean; result: string }
    | {
          type: 'item.result';
          seq: number;
          action: string;
          eventId: string | null;
          placeId: string | null;
          reason: string;
          /** True when the event was published through the publish tool after a `publicar` verdict. */
          published: boolean;
          durationMs: number;
      }
    | { type: 'item.publish'; seq: number; target: 'event' | 'place'; id: string; ok: boolean; result: string }
    | { type: 'item.error'; seq: number; message: string; durationMs: number }
    | { type: 'run.end'; counts: Record<string, number> | null; exitCode: number; durationMs: number; error?: string };

/** What a recorded line looks like on disk. */
export type RecordedEvent = RunEvent & { t: string };
