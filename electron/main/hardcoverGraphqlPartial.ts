import { HardcoverRequestError, retryAfterMs } from "./hardcoverAuth";

/** What a partial GraphQL response carries: data and per-field errors. */
export interface GraphqlPartialResult<T> {
  data?: T;
  errors?: Array<{ message?: unknown; path?: unknown }>;
}

/**
 * Reads one GraphQL response keeping partial data when the server reports
 * per-field errors, so a batched lookup can isolate a failed alias to its
 * book instead of failing every book in the request. HTTP failures throw
 * HardcoverRequestError with retryAfterMs, and a body carrying neither
 * data nor errors is malformed.
 */
export async function readGraphqlPartial<T>(
  response: Response,
  now: number,
): Promise<GraphqlPartialResult<T>> {
  if (!response.ok) {
    const retry = retryAfterMs(response.headers.get("retry-after"), now);
    await response.body?.cancel();
    throw new HardcoverRequestError(response.status, retry);
  }
  const payload = (await response.json()) as GraphqlPartialResult<T>;
  if (payload.data === undefined && (payload.errors === undefined || payload.errors.length === 0)) {
    throw new Error("Hardcover returned no data");
  }
  return {
    ...(payload.data === undefined ? {} : { data: payload.data }),
    errors: payload.errors ?? [],
  };
}
