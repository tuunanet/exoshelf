/** Byte counts as the fixed one-decimal MB figure the Settings tabs show. */
export function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A book's coarse reading position, shared by history and edition rows. */
export function formatReadingPosition(progressPercent: number | null): string {
  return progressPercent === null ? "Not started" : `${Math.round(progressPercent)}% read`;
}
