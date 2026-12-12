import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface MoveProviderLinkDialogProps {
  open: boolean;
  /** Title of the edition the link moves away from. */
  editionTitle?: string;
  /** Provider ids whose links move (e.g. hardcover). */
  providers?: string[];
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

const PROVIDER_LABELS: Record<string, string> = { hardcover: "Hardcover" };

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/**
 * Confirm-guarded move of one edition's provider links to the edition whose
 * Overview is open (ADR 0014 D9 amendment). The dialog names what moves and
 * what stays: the link, its cached status, and its queued page turn change
 * owners; reading progress and annotations never cross editions.
 */
export function MoveProviderLinkDialog({
  open,
  editionTitle,
  providers,
  busy,
  error,
  onConfirm,
  onCancel,
}: MoveProviderLinkDialogProps) {
  const names = (providers ?? []).map(providerLabel).join(", ");
  const source = editionTitle === undefined ? "the other edition" : `"${editionTitle}"`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent data-testid="move-provider-link-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move the {names} link to this edition?</DialogTitle>
          <DialogDescription>
            This moves {names}'s link, its reading status, and its queued page turn from {source} to
            this edition.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-muted/40 p-3 text-sm">
          <p className="font-medium">What stays</p>
          <p className="mt-1 text-muted-foreground">
            Each edition keeps its own reading position and annotations. Nothing is copied or
            overwritten, and you can move the link back the same way.
          </p>
        </div>
        {error && (
          <p data-testid="move-provider-link-error" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="move-provider-link-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="move-provider-link-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            Move Link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
