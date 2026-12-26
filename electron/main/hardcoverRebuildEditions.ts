import { isAudiobook } from "./hardcoverProgressRows";
import { positiveId } from "./hardcoverRebuildIds";

export interface MatchEdition {
  id: number;
  pages: number | null;
  audio: boolean;
}

function parseEdition(value: unknown): MatchEdition | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const id = positiveId(row.id);
  if (id === null) return null;
  const pages =
    typeof row.pages === "number" && Number.isSafeInteger(row.pages) && row.pages > 0
      ? row.pages
      : null;
  const audio = isAudiobook({
    edition_format: typeof row.format === "string" ? row.format : null,
    reading_format_id: typeof row.reading_format_id === "number" ? row.reading_format_id : null,
    audio_seconds: typeof row.audio_seconds === "number" ? row.audio_seconds : null,
  });
  return { id, pages, audio };
}

/** The matched edition from the cached facts, or the one the match pinned. */
export function matchedEdition(factsValue: unknown, editionId: number | null): MatchEdition | null {
  if (factsValue === null || typeof factsValue !== "object" || Array.isArray(factsValue)) {
    return null;
  }
  const facts = factsValue as Record<string, unknown>;
  const candidates: MatchEdition[] = [];
  const single = parseEdition(facts.edition);
  if (single !== null) candidates.push(single);
  if (Array.isArray(facts.editions)) {
    for (const item of facts.editions) {
      const parsed = parseEdition(item);
      if (parsed !== null && !candidates.some((candidate) => candidate.id === parsed.id)) {
        candidates.push(parsed);
      }
    }
  }
  if (editionId === null) return single;
  return candidates.find((candidate) => candidate.id === editionId) ?? null;
}
