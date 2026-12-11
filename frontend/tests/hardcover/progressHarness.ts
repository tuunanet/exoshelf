import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { UID_A, type Harness } from "./matchingHarness";

export const BOOK_ID = 777;
export const EDITION = {
  id: 11,
  edition_format: "Hardcover",
  pages: 400,
  reading_format_id: 1,
  audio_seconds: null,
};
export const MATCH = {
  editionId: EDITION.id,
  facts: {
    hardcoverBookId: BOOK_ID,
    slug: "dune",
    title: "Dune",
    authors: ["Frank Herbert"],
    year: 1965,
    series: null,
    genres: [],
    rating: null,
    ratingsCount: null,
    edition: {
      id: EDITION.id,
      format: "Hardcover",
      pages: EDITION.pages,
      publisher: null,
      isbn13: null,
      isbn10: null,
      releaseYear: 1965,
    },
    editions: [
      {
        id: EDITION.id,
        format: "Hardcover",
        pages: EDITION.pages,
        publisher: null,
        isbn13: null,
        isbn10: null,
        releaseYear: 1965,
      },
    ],
  },
  coverPath: null,
};

interface ManualTimer {
  at: number;
  fn: () => void;
}

export class Clock {
  now = 0;
  private nextId = 1;
  private readonly timers = new Map<number, ManualTimer>();

  readonly setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };

  readonly clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  nextDelay(): number | null {
    const timed = [...this.timers.values()].map((timer) => timer.at);
    if (timed.length === 0) return null;
    return Math.min(...timed) - this.now;
  }

  async advance(ms: number): Promise<void> {
    this.now += ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= this.now)
        .sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0) break;
      for (const [id, timer] of due) {
        this.timers.delete(id);
        timer.fn();
      }
      await settle();
    }
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
}

export function makeSync(current: Harness, clock: Clock): HardcoverProgressSync {
  return new HardcoverProgressSync({
    graphql: (query, variables) => current.adapter.graphql(query, variables),
    sidecar: current.sidecar,
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
}

export function baseOptions() {
  return {
    sidecar: {
      match: MATCH,
      pending: [
        {
          bookUid: UID_A,
          provider: "hardcover",
          progressPercent: 25,
          queuedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
    library: {
      [BOOK_ID]: [{ id: 5000, rating: null, status: "Currently Reading" }],
    },
    reads: {
      [BOOK_ID]: {
        id: 6000,
        progress_pages: 10,
        edition_id: EDITION.id,
        edition: EDITION,
      },
    },
  };
}

export async function queue(sync: HardcoverProgressSync, finished = false): Promise<void> {
  sync.handleEvent("provider-progress-queued", {
    bookUid: UID_A,
    provider: "hardcover",
    progressPercent: 25,
    finished,
  });
  await settle();
}
