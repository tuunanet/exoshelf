import { FakeHardcoverServer, type GraphqlReply } from "./fakeHardcoverServer";
import {
  HardcoverFixtureState,
  operationOf,
  rebuildDestinationAliases,
  type HardcoverFixtureScenario,
} from "./fixtureState";

export interface FixtureHardcoverServerOptions {
  scenario?: HardcoverFixtureScenario;
  expiresIn?: number;
}

interface FixtureFailure {
  operation: string;
  bookId?: number;
  /** The write lands in state but its response is lost on the way back. */
  land: boolean;
}

interface FixtureDelay {
  operation: string;
  bookId?: number;
  promise: Promise<void>;
  release: () => void;
  once: boolean;
}

/**
 * A targeted failure on a batched lookup poisons only that book's alias,
 * keeping per-alias failure isolation the journey asserts on.
 */
function poisonBatchedBook(
  reply: GraphqlReply,
  body: { query: string; variables?: Record<string, unknown> },
  bookId: number,
): GraphqlReply | null {
  const target = rebuildDestinationAliases(body.query).find(
    (entry) => body.variables?.[entry.variable] === bookId,
  );
  const data = (reply.body as { data?: { me?: Array<Record<string, unknown>> } } | undefined)?.data;
  const me = data?.me?.[0];
  if (target === undefined || me === undefined) return null;
  me[target.alias] = null;
  return {
    status: 200,
    body: {
      data,
      errors: [{ message: "fixture destination lookup failed", path: ["me", target.alias] }],
    },
  };
}

export class FixtureHardcoverServer extends FakeHardcoverServer {
  readonly state: HardcoverFixtureState;
  private readonly failures: FixtureFailure[];
  private readonly delays: FixtureDelay[];

  constructor(options: FixtureHardcoverServerOptions = {}) {
    const state = new HardcoverFixtureState();
    const failures: FixtureFailure[] = [];
    const delays: FixtureDelay[] = [];
    state.reset(options.scenario ?? {});
    super({
      expiresIn: options.expiresIn,
      graphqlResponder: async (body, baseUrl) => {
        const operation = operationOf(body.query);
        const variables = body.variables ?? {};
        const index = failures.findIndex(
          (failure) =>
            failure.operation === operation &&
            (failure.bookId === undefined ||
              failure.bookId === variables.bookId ||
              failure.bookId === variables.id ||
              Object.values(variables).includes(failure.bookId)),
        );
        if (index >= 0) {
          const failure = failures.splice(index, 1)[0]!;
          if (failure.land) state.respond(body, baseUrl);
          if (failure.bookId !== undefined && operation === "RebuildDestinations") {
            const poisoned = poisonBatchedBook(state.respond(body, baseUrl), body, failure.bookId);
            if (poisoned !== null) return poisoned;
          }
          return { status: 503, body: "fixture destination lookup failed" };
        }
        const delayIndex = delays.findIndex(
          (delay) =>
            delay.operation === operation &&
            (delay.bookId === undefined || Object.values(variables).includes(delay.bookId)),
        );
        if (delayIndex >= 0) {
          const delay = delays[delayIndex]!;
          await delay.promise;
          const completedIndex = delays.indexOf(delay);
          if (delay.once && completedIndex >= 0) delays.splice(completedIndex, 1);
        }
        return state.respond(body, baseUrl);
      },
      onAuthorizationCode: () => state.activatePendingAccount(),
    });
    this.state = state;
    this.failures = failures;
    this.delays = delays;
  }

  async close(): Promise<void> {
    for (const delay of [...this.delays]) delay.release();
    this.delays.length = 0;
    await super.close();
  }

  reset(scenario: HardcoverFixtureScenario): void {
    this.state.reset(scenario);
    this.failures.length = 0;
    for (const delay of [...this.delays]) delay.release();
    this.delays.length = 0;
  }

  failNextOperation(operation: string, bookId?: number): void {
    this.failures.push({ operation, ...(bookId === undefined ? {} : { bookId }), land: false });
  }

  /** The next operation applies its write, then its response is lost (503). */
  landThenFailNextOperation(operation: string, bookId?: number): void {
    this.failures.push({ operation, ...(bookId === undefined ? {} : { bookId }), land: true });
  }

  private registerDelay(
    operation: string,
    bookId: number | undefined,
    once: boolean,
  ): { delay: FixtureDelay; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    const delay: FixtureDelay = {
      operation,
      ...(bookId === undefined ? {} : { bookId }),
      promise,
      release: () => resolve(),
      once,
    };
    this.delays.push(delay);
    return { delay, resolve };
  }

  delayNextOperation(operation: string, bookId?: number): () => void {
    return this.registerDelay(operation, bookId, true).resolve;
  }

  delayOperation(operation: string, bookId?: number): () => void {
    const { delay, resolve } = this.registerDelay(operation, bookId, false);
    delay.release = () => {
      resolve();
      const index = this.delays.indexOf(delay);
      if (index >= 0) this.delays.splice(index, 1);
    };
    return delay.release;
  }

  /**
   * Make the next authorization-code grant sign in as `accountId` (the A→B
   * switch); the current account stays active until then.
   */
  switchAccount(accountId: number): void {
    this.state.switchAccount(accountId);
  }

  /** A rename on the site: display data only, the account id stays. */
  renameActive(username: string): void {
    this.state.renameActive(username);
  }

  graphqlBodies(operation?: string): Array<{
    query: string;
    variables?: Record<string, unknown>;
  }> {
    const bodies: Array<{ query: string; variables?: Record<string, unknown> }> = [];
    for (const request of this.requestsFor("/v1/graphql")) {
      try {
        const parsed = JSON.parse(request.body) as {
          query?: string;
          variables?: Record<string, unknown>;
        };
        if (parsed.query === undefined) continue;
        if (operation !== undefined && !parsed.query.includes(` ${operation}(`)) continue;
        bodies.push({ query: parsed.query, variables: parsed.variables });
      } catch {
        // Ignore malformed request bodies; request recording still keeps them.
      }
    }
    return bodies;
  }
}
