import type { CollectionSummary, EditionBook } from "@/types/domain";

/**
 * The display label of one candidate in the link-edition picker. Title and
 * author fall back the same way the old `<select>` options did, so what the
 * filter matches is exactly what the row shows.
 */
export function candidateLabel(candidate: EditionBook): string {
  const title = candidate.title?.trim() || "Unknown title";
  const author = candidate.author?.trim() || "Unknown author";
  const surface = candidate.inLibrary ? "Library" : "Detached records";
  return `${title} · ${author} (${surface})`;
}

/** Book id -> the ids of every collection containing that book. */
export function collectionMembership(collections: CollectionSummary[]): Map<number, number[]> {
  const membership = new Map<number, number[]>();
  for (const collection of collections) {
    for (const bookId of collection.bookIds) {
      const ids = membership.get(bookId);
      if (ids === undefined) membership.set(bookId, [collection.id]);
      else ids.push(collection.id);
    }
  }
  return membership;
}

export interface EditionCandidateFilter {
  /** Case-insensitive substring match against the candidate's display label. */
  query: string;
  /**
   * Selected collection ids. Empty means "All collections": no scoping, and
   * detached Reading history records stay offered.
   */
  scopeIds: number[];
  collections: CollectionSummary[];
}

/**
 * The candidate list after the picker's two filters. Scoping to specific
 * collections keeps only library books that at least one of them contains;
 * detached records belong to no collection, so a scope always excludes them.
 */
export function filterEditionCandidates(
  candidates: EditionBook[],
  { query, scopeIds, collections }: EditionCandidateFilter,
): EditionBook[] {
  const needle = query.trim().toLowerCase();
  const scope = new Set(scopeIds);
  const membership = scope.size > 0 ? collectionMembership(collections) : null;
  return candidates.filter((candidate) => {
    if (membership !== null) {
      const ids = membership.get(candidate.id);
      if (ids === undefined || !ids.some((id) => scope.has(id))) return false;
    }
    if (needle !== "" && !candidateLabel(candidate).toLowerCase().includes(needle)) return false;
    return true;
  });
}
