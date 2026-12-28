export type Operation = 'snapshot' | 'read' | 'compare' | 'cue';
export type Request = { signal: AbortSignal; maxBytes: number };
type Pending<T> = T | Promise<T>;
export interface RunnerOptions {
  page?: { readonly backend?: 'Folio'; snapshot(request: Request): Pending<string> };
  note?: { read(request: Request): Pending<string | null> };
  compareDouble?: (snapshot: string, summary: string, request: Request & { maxTokens: number }) =>
    Pending<{ text: string; tokens: number }>;
  completion?: (cue: 'Completion', request: Request) => Pending<boolean>;
  authorize?: (operation: Operation) => boolean;
  limits?: Partial<Record<'elapsed' | 'live' | 'tokens' | 'calls', number>>;
  now?: () => number;
}
type Metrics = { stats: { calls: number; peak: number; charged: number }; drained: Promise<void> };
type Failure = { error: { code: string; line?: number; droppedAt?: number }; value?: never };
export type Outcome = ({ value: string; error?: never } & Metrics) | (Failure & Partial<Metrics>);
export function createRunner(options?: RunnerOptions): {
  run(source: string, options?: { signal?: AbortSignal }): Promise<Outcome>;
};
