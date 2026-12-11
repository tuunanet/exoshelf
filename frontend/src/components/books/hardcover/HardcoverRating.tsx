import { useRef } from "react";

import { Button } from "@/components/ui/button";

const STEPS = Array.from({ length: 10 }, (_, index) => (index + 1) / 2);

export interface HardcoverRatingProps {
  /** The cached rating, 0.5–5 in halves; null when unrated. */
  value: number | null;
  disabled: boolean;
  /** Called with the picked half star, or null to clear. */
  onRatingChange: (rating: number | null) => void;
}

function nextStep(value: number | null, key: string): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return Math.min(5, (value ?? 0) + 0.5);
    case "ArrowLeft":
    case "ArrowDown":
      return Math.max(0.5, (value ?? 0.5) - 0.5);
    case "Home":
      return 0.5;
    case "End":
      return 5;
    default:
      return null;
  }
}

/**
 * The half-star rating control. The buttons are the keyboard surface (a
 * radiogroup with roving focus); the star glyphs are decorative, so the
 * exact value is also announced as text.
 */
export function HardcoverRating({ value, disabled, onRatingChange }: HardcoverRatingProps) {
  const options = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (rating: number) => {
    onRatingChange(rating);
    options.current[Math.round(rating * 2) - 1]?.focus();
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Your rating" className="flex items-center">
        {STEPS.map((step, index) => {
          const checked = value === step;
          const tabbable = checked || (value === null && index === 0);
          return (
            <button
              key={step}
              ref={(element) => {
                options.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`Rate ${step} out of 5`}
              data-testid={`hardcover-rating-${step}`}
              tabIndex={tabbable ? 0 : -1}
              disabled={disabled}
              className="rounded-sm p-0.5 text-xl leading-none disabled:opacity-40"
              onKeyDown={(event) => {
                const next = nextStep(value, event.key);
                if (next === null) return;
                event.preventDefault();
                select(next);
              }}
              onClick={() => select(step)}
            >
              <span
                aria-hidden="true"
                className={step <= (value ?? 0) ? "text-amber-500" : "text-muted-foreground"}
              >
                {step <= (value ?? 0) ? "★" : "☆"}
              </span>
            </button>
          );
        })}
      </div>
      <span data-testid="hardcover-rating-value" aria-live="polite" className="text-sm">
        {value === null ? "Not rated" : `${value} out of 5`}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="hardcover-rating-clear"
        disabled={disabled || value === null}
        onClick={() => onRatingChange(null)}
      >
        Clear
      </Button>
    </div>
  );
}
