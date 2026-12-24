export interface SidecarOptions {
  links?: Array<{ provider: string; remoteId: string }>;
  match?: unknown;
  missCheckedAt?: string | null;
  delayMs?: number;
  pending?: Array<{
    bookUid: string;
    provider: string;
    progressPercent: number;
    queuedAt: string;
  }>;
}

interface SidecarFake {
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  calls: Array<{ method: string; params: Record<string, unknown> | undefined }>;
  methods(): string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fakeSidecar(options: SidecarOptions = {}): SidecarFake & {
  counters: { inFlight: number; maxInFlight: number };
  pending: Map<
    string,
    { bookUid: string; provider: string; progressPercent: number; queuedAt: string }
  >;
} {
  const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  const counters = { inFlight: 0, maxInFlight: 0 };
  let cachedCovers = 0;
  const links = options.links ?? [];
  const matches = new Map<string, unknown>();
  const misses = new Map<string, string | null>();
  const userBooks = new Map<string, Record<string, unknown>>();
  const pending = new Map<
    string,
    { bookUid: string; provider: string; progressPercent: number; queuedAt: string }
  >();
  for (const row of options.pending ?? []) pending.set(row.bookUid, { ...row });
  const uid = (params?: Record<string, unknown>): string => String(params?.bookUid ?? "");
  const call = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    counters.inFlight += 1;
    counters.maxInFlight = Math.max(counters.maxInFlight, counters.inFlight);
    try {
      if (options.delayMs) await sleep(options.delayMs);
      calls.push({ method, params });
      switch (method) {
        case "get_provider_match_state":
          return {
            match: matches.has(uid(params)) ? matches.get(uid(params)) : (options.match ?? null),
            missCheckedAt: misses.has(uid(params))
              ? misses.get(uid(params))
              : (options.missCheckedAt ?? null),
            userBook: userBooks.get(uid(params)) ?? null,
          };
        case "list_provider_links":
          return links;
        case "link_provider_book":
          return { ...(params ?? {}) };
        case "set_provider_match": {
          matches.set(uid(params), {
            editionId: params?.editionId ?? null,
            facts: params?.facts,
            coverPath: "/covers/stored.png",
          });
          misses.set(uid(params), null);
          const existing = userBooks.get(uid(params));
          if (existing?.removedOnSite === true) {
            userBooks.set(uid(params), { ...existing, removedOnSite: false });
          }
          return {
            match: matches.get(uid(params)),
            missCheckedAt: null,
            userBook: userBooks.get(uid(params)) ?? null,
          };
        }
        case "cache_provider_cover":
          cachedCovers += 1;
          return { path: `/covers/cached-${cachedCovers}.png` };
        case "record_provider_match_miss":
          misses.set(uid(params), "2026-01-01T00:00:00.000Z");
          return null;
        case "set_provider_match_user_book": {
          const expected = params?.hardcoverBookId;
          if (typeof expected === "number") {
            const match = (matches.get(uid(params)) ?? options.match) as
              | { facts?: { hardcoverBookId?: unknown } }
              | null
              | undefined;
            const knownBookId = match?.facts?.hardcoverBookId;
            if (typeof knownBookId === "number" && knownBookId !== expected) {
              throw new Error("The Hardcover book changed while the cache write was in flight.");
            }
          }
          const current = userBooks.get(uid(params)) ?? { rating: null, status: null };
          const entry: Record<string, unknown> = { ...current };
          for (const key of [
            "rating",
            "status",
            "userBookId",
            "progress",
            "progressPages",
            "editionId",
            "removedOnSite",
          ]) {
            if (params && key in params) entry[key] = params[key];
          }
          userBooks.set(uid(params), entry);
          return { match: null, missCheckedAt: null, userBook: entry };
        }
        case "get_pending_provider_progress":
          return pending.get(uid(params)) ?? null;
        case "list_pending_provider_progress":
          return [...pending.values()];
        case "ack_provider_progress": {
          const row = pending.get(uid(params));
          if (row !== undefined && row.queuedAt === params?.queuedAt) {
            pending.delete(uid(params));
            return true;
          }
          return false;
        }
        default:
          return null;
      }
    } finally {
      counters.inFlight -= 1;
    }
  };
  return { call, calls, methods: () => calls.map((entry) => entry.method), counters, pending };
}
