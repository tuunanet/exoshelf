import { FakeHardcoverServer } from "./fakeHardcoverServer";
import { HardcoverFixtureState, type HardcoverFixtureScenario } from "./fixtureState";

export interface FixtureHardcoverServerOptions {
  scenario?: HardcoverFixtureScenario;
  expiresIn?: number;
}

export class FixtureHardcoverServer extends FakeHardcoverServer {
  readonly state: HardcoverFixtureState;

  constructor(options: FixtureHardcoverServerOptions = {}) {
    const state = new HardcoverFixtureState();
    state.reset(options.scenario ?? {});
    super({
      expiresIn: options.expiresIn,
      graphqlResponder: (body, baseUrl) => state.respond(body, baseUrl),
    });
    this.state = state;
  }

  reset(scenario: HardcoverFixtureScenario): void {
    this.state.reset(scenario);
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
