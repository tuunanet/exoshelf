import { useState, type ReactNode } from "react";
import { CircleHelp } from "lucide-react";

/** Chrome shared by every Overview section card. */
export const sectionCardClass = "rounded-md border p-4";

/** Advice copy behind the "?" toggle. The id wires aria-controls to the target. */
export interface SectionHelp {
  id: string;
  text: ReactNode;
  testId?: string;
  buttonTestId?: string;
}

interface SectionHeadingProps {
  title: string;
  /** When set, a "?" toggle at the row's right edge reveals the copy. */
  help?: SectionHelp;
  /** Extra row-end content (e.g. a Cancel button) beside the toggle. */
  trailing?: ReactNode;
}

/**
 * Title row of an Overview section card. The title reads one step stronger
 * than the field labels inside the card, since it carries the grouping.
 * Advice copy sits behind a "?" toggle at the row's right edge: hidden until
 * clicked, dismissed by a second click.
 */
export function SectionHeading({ title, help, trailing }: SectionHeadingProps) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {(help !== undefined || trailing !== undefined) && (
          <div className="flex items-center gap-1">
            {help !== undefined && (
              <button
                type="button"
                data-testid={help.buttonTestId}
                aria-label={`About ${title.toLowerCase()}`}
                aria-expanded={open}
                aria-controls={open ? help.id : undefined}
                onClick={() => setOpen((value) => !value)}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CircleHelp className="size-4" aria-hidden="true" />
              </button>
            )}
            {trailing}
          </div>
        )}
      </div>
      {help !== undefined && open && (
        <p
          id={help.id}
          data-testid={help.testId}
          className="mt-2 text-sm leading-relaxed text-muted-foreground"
        >
          {help.text}
        </p>
      )}
    </div>
  );
}
