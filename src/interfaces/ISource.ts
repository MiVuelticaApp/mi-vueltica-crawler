import type { DecisionEvidence } from './IDecisions.js';

export type RawItem = any;

export type RejectReason = 'not-found' | 'unsupported' | 'invalid';

export default interface SourceAdapter {
  id: 'mcj' | 'ucr';
  discover(): AsyncIterable<{ url: string; externalId: string }>;
  extract(url: string): Promise<RawItem>;  
  prefilter?(raw: RawItem): RejectReason | null;
  /** Maps a raw item to the evidence the decision engine evaluates. Sources without it skip the quality gate. */
  toEvidence?(raw: RawItem): DecisionEvidence;
}
