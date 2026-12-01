/** Types for span.mjs, so TypeScript setup code can record groundwork timeline spans. */
export interface SpanRecord {
  name: string;
  start: number;
  end: number;
  cat?: string;
  worker?: string;
  attrs?: Record<string, string | number | boolean>;
}

export function record(span: SpanRecord): void;

export function span<T>(name: string, fn: () => T, attrs?: Record<string, string | number | boolean>): T;

export const TEST_HEADER: "x-groundwork-test";

export function testHeaderValue(testInfo: { testId: string; retry: number }): string;

export function serverSpan<T>(
  name: string,
  headers: { get(name: string): string | null } | Record<string, string | undefined> | undefined,
  fn: () => T,
  attrs?: Record<string, string | number | boolean>,
): T;
