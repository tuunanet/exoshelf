import {
  HardcoverAdapter,
  type HardcoverCredentials,
  type HardcoverSecretStore,
  type HardcoverStateStore,
  type HardcoverStatus,
} from "../../../electron/main/hardcover";
import { WANT_TO_READ_LABEL } from "../../../electron/main/hardcoverConstants";
import { HardcoverMatcher } from "../../../electron/main/hardcoverMatching";
import { FakeHardcoverServer, type GraphqlResponder } from "./fakeHardcoverServer";

const CLIENT_ID = "fake-client-id";
export const UID_A = "a".repeat(32);
export const UID_B = "b".repeat(32);

interface EditionRow {
  id: number;
  edition_format?: string | null;
  reading_format_id?: number | null;
  audio_seconds?: number | null;
  pages?: number | null;
  release_year?: number | null;
  isbn_10?: string | null;
  isbn_13?: string | null;
  subtitle?: string | null;
  release_date?: string | null;
  language?: { code2?: string | null; language?: string | null } | null;
  users_read_count?: number;
  publisher?: { name?: string | null } | null;
}

interface BookRow {
  id: number;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  release_date?: string | null;
  slug?: string | null;
  release_year?: number | null;
  rating?: number | null;
  ratings_count?: number;
  cached_tags?: unknown;
  image?: { url?: string | null } | null;
  cached_image?: unknown;
  contributions?: Array<{ contribution?: string | null; author?: { name?: string } | null }> | null;
  book_series?: Array<{ position?: number | null; series?: { name?: string } | null }> | null;
  featured_book_series?: { position?: number | null; series?: { name?: string } | null } | null;
  editions?: EditionRow[];
}

interface ReadSeed {
  id?: number;
  progress?: number | null;
  progress_pages?: number | null;
  edition_id?: number | null;
  edition?: EditionRow | null;
}

interface SidecarOptions {
  links?: Array<{ provider: string; remoteId: string }>;
  match?: unknown;
  missCheckedAt?: string | null;
  delayMs?: number;
  /** Queued turns the progress adapter drains, keyed by book uid. */
  pending?: Array<{
    bookUid: string;
    provider: string;
    progressPercent: number;
    queuedAt: string;
  }>;
}

export interface HarnessOptions {
  sidecar?: SidecarOptions;
  library?: Record<number, Array<{ id?: number; rating?: number | null; status?: string | null }>>;
  reads?: Record<number, ReadSeed>;
  searchIds?: number[];
  graphqlDelayMs?: number;
  userBookShape?: "list" | "object";
  mutationError?: unknown;
  mutationSelection?: "echo" | "absent";
  mutationData?: "object" | "null";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function memoryState(initial: Partial<HardcoverStatus> = {}): HardcoverStateStore {
  let current: HardcoverStatus = {
    enabled: false,
    signedIn: false,
    username: null,
    error: null,
    ...initial,
  };
  return {
    async read() {
      return { ...current };
    },
    async setEnabled(enabled: boolean) {
      current = { ...current, enabled };
      return { ...current };
    },
    async setSession(session: {
      signedIn: boolean;
      username: string | null;
      error: string | null;
    }) {
      current = { ...current, ...session };
      return { ...current };
    },
  };
}

function memorySecrets(initial: HardcoverCredentials | null = null): HardcoverSecretStore {
  let stored = initial;
  return {
    async load() {
      return stored;
    },
    async save(credentials: HardcoverCredentials) {
      stored = credentials;
    },
    async clear() {
      stored = null;
    },
  };
}

function fakeBrowser() {
  return (url: string): void => {
    void (async () => {
      const authorize = await fetch(url, { redirect: "manual" });
      const location = authorize.headers.get("location");
      if (!location) throw new Error("authorize did not redirect");
      await fetch(location);
    })();
  };
}

interface SidecarFake {
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  calls: Array<{ method: string; params: Record<string, unknown> | undefined }>;
  methods(): string[];
}

function fakeSidecar(options: SidecarOptions = {}): SidecarFake & {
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
        case "set_provider_match":
          matches.set(uid(params), {
            editionId: params?.editionId ?? null,
            facts: params?.facts,
            coverPath: "/covers/stored.png",
          });
          misses.set(uid(params), null);
          return { match: matches.get(uid(params)), missCheckedAt: null, userBook: null };
        case "cache_provider_cover":
          cachedCovers += 1;
          return { path: `/covers/cached-${cachedCovers}.png` };
        case "record_provider_match_miss":
          misses.set(uid(params), "2026-01-01T00:00:00.000Z");
          return null;
        case "set_provider_match_user_book": {
          const current = userBooks.get(uid(params)) ?? { rating: null, status: null };
          const entry: Record<string, unknown> = { ...current };
          for (const key of [
            "rating",
            "status",
            "userBookId",
            "progress",
            "progressPages",
            "editionId",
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

function operationOf(query: string): string {
  for (const name of [
    "SearchIds",
    "BooksByIsbn",
    "BooksByIds",
    "BookById",
    "BooksBySlug",
    "HardcoverComparison",
    "ReaderUserBook",
    "ReaderProgress",
    "InsertRatedUserBook",
    "UpdateUserBookRating",
    "InsertProgressUserBook",
    "UpdateUserBookStatus",
    "UpsertUserBookRead",
  ]) {
    if (query.includes(`query ${name}(`) || query.includes(`mutation ${name}(`)) return name;
  }
  return "unknown";
}

function catalogResponder(
  catalog: BookRow[],
  options: HarnessOptions,
  counters: { inFlight: number; max: number },
): GraphqlResponder {
  return async ({ query, variables }) => {
    counters.inFlight += 1;
    counters.max = Math.max(counters.max, counters.inFlight);
    try {
      return await answerCatalog(catalog, options, { query, variables });
    } finally {
      counters.inFlight -= 1;
    }
  };
}

async function answerCatalog(
  catalog: BookRow[],
  options: HarnessOptions,
  request: { query: string; variables?: Record<string, unknown> },
): Promise<{ body: object } | undefined> {
  const { query, variables } = request;
  if (options.graphqlDelayMs) await sleep(options.graphqlDelayMs);
  const operation = operationOf(query);
  const bookIds = (variables?.ids as number[] | undefined) ?? [];
  switch (operation) {
    case "SearchIds": {
      const words = String(variables?.q ?? "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      const matched = catalog.filter((book) => {
        const haystack = `${book.title} ${authorOf(book)}`.toLowerCase();
        return words.length > 0 && words.every((word) => haystack.includes(word));
      });
      const ids = options.searchIds ?? matched.map((book) => book.id);
      return { body: { data: { search: { ids } } } };
    }
    case "BooksByIsbn": {
      const books = catalog.filter((book) =>
        (book.editions ?? []).some(
          (edition) => edition.isbn_13 === variables?.isbn || edition.isbn_10 === variables?.isbn,
        ),
      );
      return {
        body: {
          data: {
            books,
          },
        },
      };
    }
    case "BooksByIds":
      return { body: { data: { books: catalog.filter((book) => bookIds.includes(book.id)) } } };
    case "BookById":
      return { body: { data: { books: catalog.filter((book) => book.id === variables?.id) } } };
    case "BooksBySlug":
      return { body: { data: { books: catalog.filter((book) => book.slug === variables?.slug) } } };
    case "HardcoverComparison":
      return { body: { data: { books: catalog.filter((book) => book.id === variables?.id) } } };
    case "ReaderUserBook":
    case "ReaderProgress": {
      const read = options.reads?.[Number(variables?.bookId)] ?? null;
      const userBooks = (options.library?.[Number(variables?.bookId)] ?? []).map(
        (entry, index) => ({
          id: entry.id ?? 5000 + index,
          edition_id: read?.edition_id ?? null,
          rating: entry.rating ?? null,
          user_book_status: { status: entry.status ?? WANT_TO_READ_LABEL, slug: "want_to_read" },
          user_book_reads: read ? [read] : [],
        }),
      );
      const me =
        options.userBookShape === "object"
          ? { user_books: userBooks }
          : [{ user_books: userBooks }];
      return { body: { data: { me } } };
    }
    case "InsertProgressUserBook":
      return {
        body: {
          data: {
            insert_user_book: { error: options.mutationError ?? null, id: 8100 },
          },
        },
      };
    case "UpdateUserBookStatus":
      return {
        body: {
          data: {
            update_user_book: { error: options.mutationError ?? null, id: variables?.id },
          },
        },
      };
    case "UpsertUserBookRead":
      return {
        body: {
          data: {
            upsert_user_book_reads: {
              error: options.mutationError ?? null,
              user_book_id: variables?.userBookId,
            },
          },
        },
      };
    case "InsertRatedUserBook": {
      const object = (variables?.object ?? {}) as Record<string, unknown>;
      return {
        body: {
          data:
            options.mutationData === "null"
              ? null
              : { insert_user_book: mutationPayload(options, object, WANT_TO_READ_LABEL) },
        },
      };
    }
    case "UpdateUserBookRating": {
      const object = (variables?.object ?? {}) as Record<string, unknown>;
      const existing = Object.values(options.library ?? {})
        .flat()
        .find((entry) => entry.id === variables?.id);
      return {
        body: {
          data:
            options.mutationData === "null"
              ? null
              : {
                  update_user_book: mutationPayload(
                    options,
                    object,
                    existing?.status ?? WANT_TO_READ_LABEL,
                    variables?.id,
                  ),
                },
        },
      };
    }
    default:
      return undefined;
  }
}

function mutationPayload(
  options: HarnessOptions,
  object: Record<string, unknown>,
  status: string,
  id: unknown = 7001,
): Record<string, unknown> {
  return {
    error: options.mutationError ?? null,
    id,
    user_book:
      options.mutationSelection === "absent"
        ? null
        : {
            rating: object.rating ?? null,
            user_book_status: { status, slug: status.toLowerCase().replace(/\s+/g, "_") },
          },
  };
}

function authorOf(book: BookRow): string {
  return book.contributions?.[0]?.author?.name ?? "";
}

export interface Harness {
  server: FakeHardcoverServer;
  adapter: HardcoverAdapter;
  matcher: HardcoverMatcher;
  sidecar: ReturnType<typeof fakeSidecar>;
  catalog: BookRow[];
  graphqlCounters: { inFlight: number; max: number };
}

export async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const catalog: BookRow[] = [];
  const graphqlCounters = { inFlight: 0, max: 0 };
  const server = new FakeHardcoverServer({
    graphqlResponder: catalogResponder(catalog, options, graphqlCounters),
  });
  await server.listen();
  const adapter = new HardcoverAdapter({
    fetch: (input, init) => fetch(input, init),
    openExternal: fakeBrowser(),
    state: memoryState({ enabled: true }),
    secrets: memorySecrets(),
    clientId: CLIENT_ID,
    endpoints: {
      authorizeUrl: `${server.baseUrl}/oauth2/authorize`,
      tokenUrl: `${server.baseUrl}/oauth2/token`,
      graphqlUrl: `${server.baseUrl}/v1/graphql`,
      issuer: server.baseUrl,
    },
  });
  await adapter.signIn();
  const sidecar = fakeSidecar(options.sidecar);
  const matcher = new HardcoverMatcher({
    graphql: (query, variables) => adapter.graphql(query, variables),
    fetch: (input, init) => fetch(input, init),
    sidecar,
  });
  return { server, adapter, matcher, sidecar, catalog, graphqlCounters };
}

export function seed(current: Harness, book: BookRow): BookRow {
  current.catalog.push(book);
  return book;
}

export function coverRequests(current: Harness): string[] {
  return current.server.requests
    .filter((request) => request.path.startsWith("/covers/"))
    .map((request) => request.path);
}

function graphqlBodies(current: Harness, operation: string): string[] {
  return current.server
    .requestsFor("/v1/graphql")
    .map((request) => request.body)
    .filter((body) => requestBody(body)?.query?.includes(`${operation}(`));
}

export function graphqlRequests(current: Harness, operation: string): string[] {
  return graphqlBodies(current, operation);
}

export function graphqlVariables(
  current: Harness,
  operation: string,
): Array<Record<string, unknown> | undefined> {
  return graphqlBodies(current, operation).map((body) => requestBody(body)?.variables);
}

function requestBody(body: string): { query?: string; variables?: Record<string, unknown> } | null {
  try {
    return JSON.parse(body) as { query?: string; variables?: Record<string, unknown> };
  } catch {
    return null;
  }
}
