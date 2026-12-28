import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildBlankField,
  HardcoverRebuildExceptionKind,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "@/lib/bridge";

export const RESULT_LABEL: Record<HardcoverRebuildItem["action"], string> = {
  "add-entry": "Missing from Hardcover",
  "fill-blank-status": "Missing reading status",
  preserve: "Unchanged",
  exclude: "Skipped",
};

export const DESTINATION_LABEL: Record<HardcoverRebuildItem["destination"], string> = {
  missing: "Missing",
  existing: "Existing",
  "not-checked": "Not checked",
  "lookup-failed": "Couldn’t check",
};

export const READ_STATE_LABEL: Record<HardcoverRebuildItem["readState"], string> = {
  "not-checked": "Not checked",
  "no-read": "No reading history",
  "blank-position": "No saved position",
  "populated-position": "Saved",
  "multiple-reads": "Multiple reading sessions",
};

export const EXCEPTION_LABEL: Record<HardcoverRebuildExceptionKind, string> = {
  "ambiguous-evidence": "Conflicting book details",
  "deliberate-removal": "Possibly removed",
  "lookup-failed": "Couldn’t check Hardcover",
  "source-confirmation-required": "Confirm the account",
  "source-unavailable": "Account unavailable",
  "invalid-evidence": "Unusable book details",
  "pending-progress": "Waiting to sync",
};

export const BLANK_FIELD_LABEL: Record<HardcoverRebuildBlankField, string> = {
  status: "Status",
  rating: "Rating",
  edition: "Edition",
  position: "Position",
};

export const OUTCOME_LABEL: Record<
  HardcoverRebuildApplyResult["outcomes"][number]["outcome"],
  string
> = {
  completed: "Completed",
  skipped: "Skipped",
  failed: "Failed",
};

export const CHANGE_LABEL: Record<
  HardcoverRebuildApplyResult["outcomes"][number]["change"],
  string
> = {
  entry: "Missing entry",
  status: "Reading status",
  position: "Position",
};

export function canConfirmSource(issue: {
  kind: HardcoverRebuildExceptionKind;
  sourceAccountId: number | null;
}): boolean {
  return (
    issue.kind === "source-confirmation-required" &&
    issue.sourceAccountId !== null &&
    issue.sourceAccountId > 0
  );
}

export function summarySentence(totals: HardcoverRebuildPreview["totals"]): string {
  const parts: string[] = [];
  if (totals.addEntry > 0) parts.push("add the missing entries");
  if (totals.fillBlankStatus > 0) parts.push("restore the missing statuses");
  if (totals.positions > 0) parts.push("fill the missing positions");
  const joined =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `ExoShelf can ${joined} below.`;
}
