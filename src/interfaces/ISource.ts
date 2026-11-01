export type RawItem = any;

export type RejectReason = 'not-found' | 'unsupported' | 'invalid';

export default interface SourceAdapter {
  id: 'mcj' | 'ucr';
  discover(): AsyncIterable<{ url: string; externalId: string }>;
  extract(url: string): Promise<RawItem>;  
  prefilter?(raw: RawItem): RejectReason | null;
}