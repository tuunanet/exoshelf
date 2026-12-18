import {
  AUDIOBOOK_READING_FORMAT_ID,
  DROPPED_STATUS_ID,
  PAUSED_STATUS_ID,
  READING_STATUS_ID,
  READ_STATUS_ID,
  WANT_TO_READ_STATUS_ID,
} from "./hardcoverConstants";
import type {
  HardcoverEditionFacts,
  HardcoverFacts,
  HardcoverUserBook,
} from "../shared/hardcoverMatch";

export interface PendingProgress {
  bookUid: string;
  provider: string;
  progressPercent: number;
  queuedAt: string;
}

export interface StoredMatchState {
  match: { editionId: number | null; facts: HardcoverFacts } | null;
  userBook: HardcoverUserBook | null;
}

export interface EditionRow {
  id?: number | null;
  pages?: number | null;
  edition_format?: string | null;
  reading_format_id?: number | null;
  audio_seconds?: number | null;
}

export interface ReadRow {
  id?: number | null;
  progress?: number | null;
  progress_pages?: number | null;
  edition_id?: number | null;
  started_at?: string | null;
  edition?: EditionRow | null;
}

export interface UserBookRow {
  id?: number | null;
  edition_id?: number | null;
  rating?: number | null;
  user_book_status?: { status?: string | null; slug?: string | null } | null;
  user_book_reads?: ReadRow[] | null;
}

export interface Me {
  user_books?: UserBookRow[] | null;
}

export interface ReadState {
  readId: number | null;
  userBookId: number | null;
  statusLabel: string | null;
  editionId: number | null;
  pages: number | null;
  startedAt: string | null;
}

export function statusLabelOf(row: UserBookRow | null): string | null {
  if (row === null) return null;
  return row.user_book_status?.status ?? row.user_book_status?.slug ?? null;
}

export function statusIdOf(label: string | null): number | null {
  const normalized = (label ?? "").toLowerCase();
  if (normalized === "read" || normalized === "finished") return READ_STATUS_ID;
  if (normalized === "currently reading" || normalized === "reading") return READING_STATUS_ID;
  if (normalized === "want to read") return WANT_TO_READ_STATUS_ID;
  if (normalized === "paused") return PAUSED_STATUS_ID;
  if (normalized === "dnf" || normalized === "dropped" || normalized === "did not finish") {
    return DROPPED_STATUS_ID;
  }
  return null;
}

export function isAudiobook(
  edition: EditionRow | HardcoverEditionFacts | null | undefined,
): boolean {
  if (edition === null || edition === undefined) return false;
  const format =
    "edition_format" in edition
      ? (edition.edition_format ?? "")
      : ((edition as HardcoverEditionFacts).format ?? "");
  if (format.toLowerCase() === "audiobook") return true;
  const readingFormat = "reading_format_id" in edition ? edition.reading_format_id : null;
  if (readingFormat === AUDIOBOOK_READING_FORMAT_ID) return true;
  const audio = "audio_seconds" in edition ? edition.audio_seconds : null;
  return typeof audio === "number" && audio > 0;
}

export function isoDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function mutationError(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") return "no response from Hardcover";
  const record = payload as { error?: unknown; errors?: unknown };
  const error = record.error;
  if (typeof error === "string") {
    if (error.trim() !== "") return error;
  } else if (error !== null && error !== undefined) {
    return String(error);
  }
  const messages = (Array.isArray(record.errors) ? record.errors : [])
    .map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
    .filter((message) => message.trim() !== "");
  return messages.length > 0 ? messages.join("; ") : null;
}
