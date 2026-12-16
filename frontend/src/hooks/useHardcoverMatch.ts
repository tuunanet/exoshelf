import { useCallback, useEffect, useState } from "react";
import {
  getProviderMatchState,
  hardcoverAcceptMatch,
  hardcoverMatchBook,
  hardcoverPasteLink,
  hardcoverSearchBooks,
  onHardcoverChanged,
} from "@/lib/bridge";
import type { Book } from "@/types/domain";
import type {
  HardcoverCandidate,
  HardcoverMatchOutcome,
  HardcoverMatchState,
} from "../../../electron/shared/hardcoverMatch";

type Attempt = {
  bookUid: string;
  phase: "matching" | "done";
  outcome: HardcoverMatchOutcome | null;
  error: string | null;
};

export interface HardcoverMatchController {
  state: HardcoverMatchState | null;
  matching: boolean;
  outcome: HardcoverMatchOutcome | null;
  error: string | null;
  /** Re-reads the stored state; resolves the fresh state for the caller. */
  refresh: () => Promise<HardcoverMatchState | null>;
  retry: () => Promise<void>;
  search: (title: string, author: string) => Promise<HardcoverCandidate[]>;
  accept: (hardcoverBookId: number) => Promise<void>;
  paste: (url: string) => Promise<void>;
}

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Runs the automatic match when a signed-in reader opens a book, and exposes
 * the manual search/accept/paste actions to the match panel. Every write is
 * followed by a state read so the panel converges even if the
 * `hardcover-changed` event lands later.
 */
export function useHardcoverMatch(book: Book, show: boolean): HardcoverMatchController {
  const bookUid = book.bookUid ?? null;
  const [loaded, setLoaded] = useState<{ bookUid: string; state: HardcoverMatchState } | null>(
    null,
  );
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  const current = loaded !== null && loaded.bookUid === bookUid ? loaded.state : null;
  const currentAttempt = attempt !== null && attempt.bookUid === bookUid ? attempt : null;

  const refresh = useCallback(async (): Promise<HardcoverMatchState | null> => {
    if (bookUid === null) return null;
    const state = await getProviderMatchState(bookUid);
    setLoaded({ bookUid, state });
    if (!state.match) {
      setAttempt((previous) =>
        previous !== null && previous.bookUid === bookUid
          ? previous
          : { bookUid, phase: "done", outcome: null, error: null },
      );
    }
    return state;
  }, [bookUid]);

  const retry = useCallback(async () => {
    if (bookUid === null) return;
    setAttempt({ bookUid, phase: "matching", outcome: null, error: null });
    try {
      const outcome = await hardcoverMatchBook({
        bookUid,
        isbn: book.isbn,
        title: book.title,
        author: book.author,
      });
      setAttempt({ bookUid, phase: "done", outcome, error: null });
      if (outcome.outcome === "linked") await refresh();
    } catch (err) {
      setAttempt({ bookUid, phase: "done", outcome: null, error: toMessage(err) });
    }
  }, [bookUid, book.isbn, book.title, book.author, refresh]);

  useEffect(() => {
    if (!show || bookUid === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const state = await refresh();
        if (cancelled || state === null || state.match) return;
        await retry();
      } catch (err) {
        if (!cancelled) {
          setAttempt({ bookUid, phase: "done", outcome: null, error: toMessage(err) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [show, bookUid, refresh, retry]);

  useEffect(() => {
    if (!show || bookUid === null) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void onHardcoverChanged((payload) => {
      if (!disposed && payload.bookUid === bookUid) void refresh().catch(() => {});
    }).then((fn) => {
      if (disposed) fn();
      else unsubscribe = fn;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [show, bookUid, refresh]);

  const search = useCallback(async (title: string, author: string) => {
    const { candidates } = await hardcoverSearchBooks({ title, author });
    return candidates;
  }, []);

  const accept = useCallback(
    async (hardcoverBookId: number) => {
      if (bookUid === null) return;
      await hardcoverAcceptMatch({ bookUid, hardcoverBookId });
      await refresh();
    },
    [bookUid, refresh],
  );

  const paste = useCallback(
    async (url: string) => {
      if (bookUid === null) return;
      await hardcoverPasteLink({ bookUid, url });
      await refresh();
    },
    [bookUid, refresh],
  );

  const state = show ? current : null;
  const error = show ? (currentAttempt?.error ?? null) : null;
  const outcome = show ? (currentAttempt?.outcome ?? null) : null;

  return {
    state,
    matching:
      show &&
      error === null &&
      outcome === null &&
      !state?.match &&
      currentAttempt?.phase !== "done",
    outcome,
    error,
    refresh,
    retry,
    search,
    accept,
    paste,
  };
}
