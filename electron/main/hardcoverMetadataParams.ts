import { SidecarError } from "./sidecar";
import type { HardcoverMetadataForm } from "../shared/hardcoverCompare";

/**
 * Path-B form validation for "Update from Hardcover": the sidecar receives
 * only a normalized metadata form, never an arbitrary renderer object.
 */

const MAX_TEXT = 10_000;
const MAX_LIST = 200;
const MAX_LIST_ENTRY = 1_000;

function objectParams(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SidecarError("invalid form");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > MAX_TEXT) {
    throw new SidecarError(`invalid ${label}`);
  }
  return value;
}

function requiredText(value: unknown, label: string): string {
  const parsed = text(value, label);
  if (parsed === null || parsed.trim() === "") {
    throw new SidecarError(`invalid ${label}`);
  }
  return parsed;
}

function list(value: unknown, label: string): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_LIST) {
    throw new SidecarError(`invalid ${label}`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || entry.length > MAX_LIST_ENTRY) {
      throw new SidecarError(`invalid ${label}`);
    }
    return entry;
  });
}

export function matchMetadataForm(value: unknown): HardcoverMetadataForm {
  const form = objectParams(value);
  const seriesIndex = form.seriesIndex;
  if (
    seriesIndex !== null &&
    seriesIndex !== undefined &&
    (typeof seriesIndex !== "number" || !Number.isFinite(seriesIndex))
  ) {
    throw new SidecarError("invalid seriesIndex");
  }
  return {
    title: requiredText(form.title, "title"),
    subtitle: text(form.subtitle, "subtitle"),
    publisher: text(form.publisher, "publisher"),
    language: text(form.language, "language"),
    isbn: text(form.isbn, "isbn"),
    description: text(form.description, "description"),
    publicationDate: text(form.publicationDate, "publicationDate"),
    series: text(form.series, "series"),
    seriesIndex: typeof seriesIndex === "number" ? seriesIndex : null,
    authors: list(form.authors, "authors"),
    subjects: list(form.subjects, "subjects"),
  };
}
