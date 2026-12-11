import type { HardcoverAdapter, HardcoverMatcher } from "./hardcover";
import { HardcoverCompare } from "./hardcoverCompare";
import type { HardcoverSurface } from "./ipcHandlers";
import type { Sidecar } from "./sidecar";

/**
 * The renderer-facing Hardcover surface: settings, matching, rating writes, and
 * the metadata comparison. Network calls stay behind the adapter and matcher.
 */
export function createHardcoverSurface(
  hardcover: HardcoverAdapter,
  matcher: HardcoverMatcher,
  sidecar: Pick<Sidecar, "call">,
): HardcoverSurface {
  const compare = new HardcoverCompare({
    graphql: (query, variables) => hardcover.graphql(query, variables),
    sidecar: { call: (method, params) => sidecar.call(method, params) },
  });
  return {
    status: () => hardcover.status(),
    signIn: () => hardcover.signIn(),
    signOut: () => hardcover.signOut(),
    matchBook: (request) => matcher.matchBook(request),
    searchBooks: (request) => matcher.searchBooks(request),
    acceptMatch: (request) => matcher.acceptMatch(request),
    pasteLink: (request) => matcher.pasteLink(request),
    readUserBook: (request) => matcher.readUserBook(request),
    setRating: (request) => matcher.setRating(request),
    readComparison: (request) => compare.readComparison(request),
    applyMetadata: (request) => compare.applyMetadata(request),
  };
}
