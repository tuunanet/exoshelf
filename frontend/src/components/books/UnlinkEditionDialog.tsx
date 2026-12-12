import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface UnlinkEditionDialogProps {
  open: boolean;
  /** Title of the edition being unlinked from this book. */
  editionTitle?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Confirm-guarded removal of one edition relation (ADR 0014 D9). The dialog
 * names what unlinking keeps so it reads as the inverse of linking: only the
 * relation goes, both books stay whole, and they can be linked again.
 */
export function UnlinkEditionDialog({
  open,
  editionTitle,
  busy,
  error,
  onConfirm,
  onCancel,
}: UnlinkEditionDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent data-testid="unlink-edition-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Unlink this edition?</DialogTitle>
          <DialogDescription>
            {editionTitle === undefined
              ? "This removes the confirmed relation between the two books."
              : `This removes the confirmed relation between this book and ${editionTitle}.`}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-muted/40 p-3 text-sm">
          <p className="font-medium">What stays</p>
          <p className="mt-1 text-muted-foreground">
            Both books keep their identities, files, reading positions, annotations, and provider
            links. You can link them again at any time.
          </p>
        </div>
        {error && (
          <p data-testid="unlink-edition-error" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="unlink-edition-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="unlink-edition-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            Unlink Edition
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
