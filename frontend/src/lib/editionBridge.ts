/**
 * Edition bridge wrappers. They live beside `bridge.ts` so that file stays
 * within its size budget; `bridge.ts` re-exports this module.
 */

import { exoshelf } from "./bridge";
import type { EditionBook, EditionLinkOutcome, ProviderLinkMoveOutcome } from "@/types/domain";

async function invoke<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const bridge = exoshelf();
  return bridge.invoke(method, params) as Promise<T>;
}

export function listBookEditions(bookId: number): Promise<EditionBook[]> {
  return invoke("list_book_editions", { bookId });
}

export function linkBookEdition(
  sourceBookId: number,
  targetBookId: number,
): Promise<EditionLinkOutcome> {
  return invoke("link_book_edition", { sourceBookId, targetBookId });
}

/** Drop the edition relation; both books keep their state. */
export function unlinkBookEdition(sourceBookId: number, targetBookId: number): Promise<boolean> {
  return invoke("unlink_book_edition", { sourceBookId, targetBookId });
}

/**
 * Move the provider links one linked edition holds (link, cached status, and
 * queued page turn) onto the other; reading progress stays put.
 */
export function moveProviderLinks(
  sourceBookId: number,
  targetBookId: number,
): Promise<ProviderLinkMoveOutcome> {
  return invoke("move_provider_links", { sourceBookId, targetBookId });
}
