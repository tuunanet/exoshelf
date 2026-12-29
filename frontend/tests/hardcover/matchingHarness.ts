import {
  HardcoverAdapter,
  type HardcoverCredentials,
  type HardcoverSecretStore,
  type HardcoverStateStore,
  type HardcoverStatus,
} from "../../../electron/main/hardcover";
import { STATUS_LABEL_BY_ID, WANT_TO_READ_LABEL } from "../../../electron/main/hardcoverConstants";
import { HardcoverMatcher } from "../../../electron/main/hardcoverMatching";
import {
  FakeHardcoverServer,
  type GraphqlResponder,
} from "../../../tests/support/hardcover/fakeHardcoverServer";
import { fakeSidecar, type SidecarOptions } from "./fakeSidecar";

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

export interface HarnessOptions {
  sidecar?: SidecarOptions;
  library?: Record<number, Array<{ id?: number; rating?: number | null; status?: string | null }>>;
  /**
   * A sequence serves its entries to successive ReaderProgress queries,
   * modeling a read record that appears, changes, or vanishes between
   * fetches; the last entry repeats once exhausted.
   */
  reads?: Record<number, ReadSeed | Array<ReadSeed | null>>;
  /** Read record ids whose update mutation answers `user_book_read: null`, error-free. */
  deadReadIds?: number[];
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
  const store = {
    current: {
      enabled: false,
      signedIn: false,
      username: null,
      error: null,
      accountId: null,
      verifiedAccountId: null,
      writeHold: "none",
      ...initial,
    } as HardcoverStatus,
    heldWork: false,
    declined: false,
  };
  const read = async (): Promise<HardcoverStatus> => {
    const { current } = store;
    const writeHold =
      current.verifiedAccountId === null
        ? "unverified"
        : current.accountId === null
          ? store.declined
            ? "legacy_declined"
            : store.heldWork
              ? "legacy_pending"
              : "unbound"
          : current.accountId === current.verifiedAccountId
            ? "none"
            : "different_account";
    return { ...current, syncChoice: current.syncChoice ?? null, writeHold };
  };
  return {
    read,
    async setEnabled(enabled: boolean) {
      store.current = { ...store.current, enabled };
      return read();
    },
    async setSession(session: {
      signedIn: boolean;
      username: string | null;
      error: string | null;
      accountId?: number | null;
    }) {
      store.current = {
        ...store.current,
        signedIn: session.signedIn,
        username: session.username,
        error: session.error,
        ...(session.accountId === undefined ? {} : { verifiedAccountId: session.accountId }),
      };
      return read();
    },
    async confirmAccount() {
      store.current = {
        ...store.current,
        accountId: store.current.verifiedAccountId,
      };
      store.declined = false;
      return read();
    },
    async declineAccount() {
      store.declined = true;
      return read();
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
    "ReaderLatestRead",
    "InsertRatedUserBook",
    "UpdateUserBookRating",
    "InsertStatusUserBook",
    "InsertProgressUserBook",
    "UpdateUserBookStatus",
    "InsertUserBookRead",
    "UpdateUserBookRead",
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
  const progressFetches = new Map<number, number>();
  return async ({ query, variables }) => {
    counters.inFlight += 1;
    counters.max = Math.max(counters.max, counters.inFlight);
    try {
      return await answerCatalog(catalog, options, progressFetches, { query, variables });
    } finally {
      counters.inFlight -= 1;
    }
  };
}

async function answerCatalog(
  catalog: BookRow[],
  options: HarnessOptions,
  progressFetches: Map<number, number>,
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
    case "ReaderProgress":
    case "ReaderLatestRead": {
      const bookId = Number(variables?.bookId);
      const seed = options.reads?.[bookId] ?? null;
      const fetchIndex = progressFetches.get(bookId) ?? 0;
      progressFetches.set(bookId, fetchIndex + 1);
      const read =
        seed === null || Array.isArray(seed)
          ? (seed?.[Math.min(fetchIndex, (seed?.length ?? 1) - 1)] ?? null)
          : seed;
      const userBooks = (options.library?.[bookId] ?? []).map((entry, index) => ({
        id: entry.id ?? 5000 + index,
        edition_id: read?.edition_id ?? null,
        rating: entry.rating ?? null,
        user_book_status: { status: entry.status ?? WANT_TO_READ_LABEL, slug: "want_to_read" },
        user_book_reads: read ? [read] : [],
      }));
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
    case "InsertStatusUserBook": {
      const object = (variables?.object ?? {}) as Record<string, unknown>;
      const bookId = Number(object.book_id);
      if (options.library) {
        const bucket = options.library[bookId] ?? [];
        bucket.push({
          id: 8100,
          rating: null,
          status: STATUS_LABEL_BY_ID[Number(object.status_id)] ?? null,
        });
        options.library[bookId] = bucket;
      }
      return {
        body: {
          data: {
            insert_user_book: { error: options.mutationError ?? null, id: 8100 },
          },
        },
      };
    }
    case "InsertUserBookRead": {
      const object = (variables?.userBookRead ?? {}) as Record<string, unknown>;
      return {
        body: {
          data: {
            insert_user_book_read: {
              error: options.mutationError ?? null,
              id: 7100,
              user_book_read: {
                id: 7100,
                progress_pages: object.progress_pages ?? null,
                finished_at: object.finished_at ?? null,
              },
            },
          },
        },
      };
    }
    case "UpdateUserBookRead": {
      const object = (variables?.object ?? {}) as Record<string, unknown>;
      const dead = options.deadReadIds?.includes(Number(variables?.id)) ?? false;
      return {
        body: {
          data: {
            update_user_book_read: {
              error: options.mutationError ?? null,
              id: dead ? null : variables?.id,
              user_book_read: dead
                ? null
                : {
                    id: variables?.id,
                    progress_pages: object.progress_pages ?? null,
                    finished_at: object.finished_at ?? null,
                  },
            },
          },
        },
      };
    }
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
    identity: { epoch: () => adapter.identityEpoch },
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
