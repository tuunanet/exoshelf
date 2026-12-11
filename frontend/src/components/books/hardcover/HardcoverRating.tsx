import { useRef } from "react";

import { Button } from "@/components/ui/button";

const SLOTS = [0, 1, 2, 3, 4];

const STAR_PATH =
  "M12 2.6l2.86 5.8 6.4.93-4.63 4.5 1.1 6.37L12 17.2l-5.73 3 1.1-6.37-4.63-4.5 6.4-.93z";

export interface HardcoverRatingProps {
  /** The cached rating, 0.5–5 in halves; null when unrated. */
  value: number | null;
  disabled: boolean;
  /** Called with the picked half star, or null to clear. */
  onRatingChange: (rating: number | null) => void;
}

function fillFor(value: number | null, slot: number): number {
  if (value === null) return 0;
  return Math.max(0, Math.min(1, value - slot));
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

function StarShape({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-7 w-7">
      <path
        d={STAR_PATH}
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The half-star rating control: five star slots, each split into two radios.
 * The fill is clipped to the fit fraction (0, 0.5, or 1), and the exact value
 * is also announced as text.
 */
export function HardcoverRating({ value, disabled, onRatingChange }: HardcoverRatingProps) {
  const options = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (rating: number) => {
    onRatingChange(rating);
    options.current[Math.round(rating * 2) - 1]?.focus();
  };

  const radio = (step: number, side: "left" | "right") => {
    const checked = value === step;
    const tabbable = checked || (value === null && step === 0.5);
    return (
      <button
        key={step}
        ref={(element) => {
          options.current[Math.round(step * 2) - 1] = element;
        }}
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={`Rate ${step} out of 5`}
        data-testid={`hardcover-rating-${step}`}
        tabIndex={tabbable ? 0 : -1}
        disabled={disabled}
        className={`absolute inset-y-0 w-1/2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed ${
          side === "left" ? "left-0" : "right-0"
        }`}
        onKeyDown={(event) => {
          const next = nextStep(value, event.key);
          if (next === null) return;
          event.preventDefault();
          select(next);
        }}
        onClick={() => select(step)}
      />
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Your rating" className="flex items-center">
        {SLOTS.map((slot) => {
          const fill = fillFor(value, slot);
          return (
            <span
              key={slot}
              data-testid="hardcover-rating-star"
              className="relative inline-flex h-7 w-7 shrink-0"
            >
              <span aria-hidden="true" className="absolute inset-0 text-muted-foreground">
                <StarShape filled={false} />
              </span>
              <span
                data-testid="hardcover-rating-star-fill"
                aria-hidden="true"
                className="absolute inset-y-0 left-0 overflow-hidden text-amber-500"
                style={{ width: `${fill * 100}%` }}
              >
                <span className="flex h-7 w-7 items-center justify-center">
                  <StarShape filled />
                </span>
              </span>
              {radio(slot + 0.5, "left")}
              {radio(slot + 1, "right")}
            </span>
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
