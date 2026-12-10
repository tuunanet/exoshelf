import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A local stand-in for Hardcover's authorize, token, and GraphQL hosts. The
 * adapter is pointed at it through its endpoint seam, so its sign-in and
 * refresh paths run against the real loopback listener without the network.
 */

export interface RecordedRequest {
  method: string;
  path: string;
  /** The full request target, including the query string. */
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface FakeHardcoverOptions {
  /** Value the authorize redirect puts in `iss`. */
  issuer?: string;
  /** Value the authorize redirect puts in `state`; defaults to the request's. */
  callbackState?: (state: string) => string;
  /** Return an OAuth error instead of a code. */
  authorizeError?: string;
  /** Seconds the token endpoint reports for the current pair. */
  expiresIn?: number;
  /** One-shot GraphQL responses, consumed in order before the default. */
  graphqlQueue?: Array<{ status: number; headers?: Record<string, string>; body?: string }>;
}

interface TokenState {
  access: string;
  refresh: string;
  generation: number;
}

export class FakeHardcoverServer {
  private server: Server | null = null;
  private options: FakeHardcoverOptions;
  private tokens: TokenState | null = null;
  private refreshGeneration = 0;
  private readonly usedRefresh = new Set<string>();
  readonly requests: RecordedRequest[] = [];
  private graphqlQueue: NonNullable<FakeHardcoverOptions["graphqlQueue"]>;

  constructor(options: FakeHardcoverOptions = {}) {
    this.options = options;
    this.graphqlQueue = [...(options.graphqlQueue ?? [])];
  }

  /** Queue one-shot GraphQL responses for the next requests. */
  enqueueGraphql(...responses: NonNullable<FakeHardcoverOptions["graphqlQueue"]>): void {
    this.graphqlQueue.push(...responses);
  }

  /** Revoke the current server-side sign-in; refresh and `me` now fail. */
  revoke(): void {
    this.tokens = null;
    this.usedRefresh.clear();
  }

  get baseUrl(): string {
    const address = this.server?.address();
    if (!address || typeof address === "string") {
      throw new Error("fake Hardcover server is not listening");
    }
    return `http://127.0.0.1:${(address as AddressInfo).port}`;
  }

  get issuer(): string {
    return this.options.issuer ?? this.baseUrl;
  }

  async listen(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => resolve());
    });
  }

  async close(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  requestsFor(path: string): RecordedRequest[] {
    return this.requests.filter((request) => request.path === path);
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.baseUrl);
    const body = await this.readBody(req);
    this.requests.push({
      method: req.method ?? "GET",
      path: url.pathname,
      url: req.url ?? "/",
      headers: req.headers,
      body,
    });

    if (url.pathname === "/oauth2/authorize") return this.authorize(url, res);
    if (url.pathname === "/oauth2/token") return this.token(body, res);
    if (url.pathname === "/v1/graphql") return this.graphql(req, body, res);
    res.writeHead(404).end("not found");
  }

  private authorize(url: URL, res: ServerResponse): void {
    const redirect = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state") ?? "";
    if (!redirect) {
      res.writeHead(400).end("missing redirect_uri");
      return;
    }
    const callback = new URL(redirect);
    if (this.options.authorizeError) {
      callback.searchParams.set("error", this.options.authorizeError);
    } else {
      callback.searchParams.set("code", "fake-code");
    }
    callback.searchParams.set("state", this.options.callbackState?.(state) ?? state);
    callback.searchParams.set("iss", this.issuer);
    res.writeHead(302, { location: callback.href }).end();
  }

  private token(body: string, res: ServerResponse): void {
    const params = new URLSearchParams(body);
    const grant = params.get("grant_type");
    if (grant === "authorization_code") {
      if (params.get("code") !== "fake-code" || !params.get("code_verifier")) {
        this.json(res, 400, { error: "invalid_grant" });
        return;
      }
      this.refreshGeneration += 1;
      this.tokens = {
        access: `hc_at_${this.refreshGeneration}`,
        refresh: `hc_rt_${this.refreshGeneration}`,
        generation: this.refreshGeneration,
      };
      this.usedRefresh.clear();
      this.usedRefresh.add(this.tokens.refresh);
      this.json(res, 200, {
        access_token: this.tokens.access,
        refresh_token: this.tokens.refresh,
        expires_in: this.options.expiresIn ?? 3600,
        token_type: "Bearer",
      });
      return;
    }
    if (grant === "refresh_token") {
      const presented = params.get("refresh_token") ?? "";
      if (this.tokens === null || !this.usedRefresh.has(presented)) {
        this.json(res, 400, { error: "invalid_grant" });
        return;
      }
      if (presented !== this.tokens.refresh) {
        this.json(res, 400, { error: "invalid_grant" });
        return;
      }
      this.usedRefresh.delete(presented);
      this.refreshGeneration += 1;
      this.tokens = {
        access: `hc_at_${this.refreshGeneration}`,
        refresh: `hc_rt_${this.refreshGeneration}`,
        generation: this.refreshGeneration,
      };
      this.usedRefresh.add(this.tokens.refresh);
      this.json(res, 200, {
        access_token: this.tokens.access,
        refresh_token: this.tokens.refresh,
        expires_in: this.options.expiresIn ?? 3600,
        token_type: "Bearer",
      });
      return;
    }
    this.json(res, 400, { error: "unsupported_grant_type" });
  }

  private graphql(req: IncomingMessage, body: string, res: ServerResponse): void {
    const auth = req.headers.authorization ?? "";
    if (this.tokens === null || auth !== `Bearer ${this.tokens.access}`) {
      this.json(res, 401, { error: "unauthorized" });
      return;
    }
    const queued = this.graphqlQueue.shift();
    if (queued) {
      res.writeHead(queued.status, queued.headers ?? {}).end(queued.body ?? "");
      return;
    }
    const parsed = JSON.parse(body) as { query?: string };
    if (parsed.query?.includes("me")) {
      this.json(res, 200, { data: { me: { username: "Reader" } } });
      return;
    }
    this.json(res, 200, { data: {} });
  }

  private json(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload));
  }
}
