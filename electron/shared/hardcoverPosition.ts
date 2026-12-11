import type { HardcoverEditionFacts, HardcoverFacts, HardcoverUserBook } from "./hardcoverMatch";

/** Shared page/percent conversions for the section and the progress adapter. */

export function findEdition(
  facts: HardcoverFacts,
  editionId: number | null | undefined,
): HardcoverEditionFacts | null {
  if (editionId === null || editionId === undefined) return facts.edition;
  return (
    facts.editions.find((edition) => edition.id === editionId) ??
    (facts.edition?.id === editionId ? facts.edition : null)
  );
}

export function editionPages(
  facts: HardcoverFacts,
  editionId: number | null | undefined,
): number | null {
  return findEdition(facts, editionId)?.pages ?? null;
}

export function pageForPercent(
  percent: number,
  pages: number | null,
  finished: boolean,
): number | null {
  if (pages === null || pages <= 0) return null;
  if (finished) return pages;
  const raw = Math.round((percent / 100) * pages);
  return Math.min(Math.max(1, raw), Math.max(1, pages - 1));
}

export function remotePercentFor(
  userBook: HardcoverUserBook | null,
  facts: HardcoverFacts,
): number | null {
  if (userBook === null) return null;
  const pages = editionPages(facts, userBook.editionId);
  if (userBook.progressPages !== null && userBook.progressPages !== undefined && pages !== null) {
    return Math.max(0, Math.min(100, (userBook.progressPages / pages) * 100));
  }
  return userBook.progress ?? null;
}

export function remotePositionLabel(
  userBook: HardcoverUserBook | null,
  facts: HardcoverFacts,
): string {
  if (userBook === null) return "—";
  const pages = editionPages(facts, userBook.editionId);
  if (userBook.progressPages !== null && userBook.progressPages !== undefined && pages !== null) {
    return `Page ${userBook.progressPages.toLocaleString("en-US")} of ${pages.toLocaleString("en-US")}`;
  }
  const percent = remotePercentFor(userBook, facts);
  return percent === null ? "—" : `${Math.round(percent)}%`;
}

export function positionDiffers(
  userBook: HardcoverUserBook | null,
  facts: HardcoverFacts,
  localPercent: number | null,
): boolean {
  const remotePercent = remotePercentFor(userBook, facts);
  if (remotePercent === null || remotePercent >= 100) return false;
  const pages = editionPages(facts, userBook?.editionId);
  const onePage = pages !== null && pages > 0 ? 100 / pages : 1;
  if (localPercent === null) return remotePercent > onePage;
  const remotePages = userBook?.progressPages ?? null;
  if (remotePages !== null && pages !== null) {
    const localPage = Math.round((localPercent / 100) * pages);
    return Math.abs(localPage - remotePages) > 1;
  }
  return Math.abs(remotePercent - localPercent) > onePage;
}
