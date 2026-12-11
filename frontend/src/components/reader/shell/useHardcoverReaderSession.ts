import { useEffect, useRef } from "react";
import { getProviderMatchState, hardcoverReadUserBook } from "@/lib/bridge";
import { showsHardcoverSurfaces, useHardcover } from "@/state/hardcoverState";
import type { Book } from "@/types/domain";

/** One per-open display read for the reader; no polling, no page-turn calls. */
export function useHardcoverReaderSession(book: Book | null): void {
  const hardcover = useHardcover();
  const show = showsHardcoverSurfaces(hardcover?.status ?? null);
  const bookUid = book?.bookUid ?? null;
  const readRef = useRef<string | null>(null);

  useEffect(() => {
    if (!show || bookUid === null || readRef.current === bookUid) return;
    readRef.current = bookUid;
    let cancelled = false;
    void (async () => {
      const state = await getProviderMatchState(bookUid);
      if (cancelled || !state.match) return;
      await hardcoverReadUserBook({
        bookUid,
        hardcoverBookId: state.match.facts.hardcoverBookId,
      });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [show, bookUid]);
}
