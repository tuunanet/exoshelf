import { FakeHardcoverServer } from "./fakeHardcoverServer";
import { HardcoverFixtureState, operationOf, type HardcoverFixtureScenario } from "./fixtureState";

export interface FixtureHardcoverServerOptions {
  scenario?: HardcoverFixtureScenario;
  expiresIn?: number;
}

export class FixtureHardcoverServer extends FakeHardcoverServer {
  readonly state: HardcoverFixtureState;
  private readonly failures: Array<{ operation: string; bookId?: number }>;

  constructor(options: FixtureHardcoverServerOptions = {}) {
    const state = new HardcoverFixtureState();
    const failures: Array<{ operation: string; bookId?: number }> = [];
    state.reset(options.scenario ?? {});
    super({
      expiresIn: options.expiresIn,
      graphqlResponder: (body, baseUrl) => {
        const operation = operationOf(body.query);
        const index = failures.findIndex(
          (failure) =>
            failure.operation === operation &&
            (failure.bookId === undefined || failure.bookId === body.variables?.bookId),
        );
        if (index >= 0) {
          failures.splice(index, 1);
          return { status: 503, body: "fixture destination lookup failed" };
        }
        return state.respond(body, baseUrl);
      },
      onAuthorizationCode: () => state.activatePendingAccount(),
    });
    this.state = state;
    this.failures = failures;
  }

  reset(scenario: HardcoverFixtureScenario): void {
    this.state.reset(scenario);
    this.failures.length = 0;
  }

  failNextOperation(operation: string, bookId?: number): void {
    this.failures.push({ operation, ...(bookId === undefined ? {} : { bookId }) });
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
