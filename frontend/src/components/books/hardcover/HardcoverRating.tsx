import { useRef, useState } from "react";
import { Star } from "lucide-react";

import { Button } from "@/components/ui/button";

const SLOTS = [0, 1, 2, 3, 4];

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

/** The radio that holds the group's single tab stop: the nearest half star. */
function tabbableStep(value: number | null): number {
  if (value === null || !Number.isFinite(value)) return 0.5;
  const clamped = Math.max(0.5, Math.min(5, value));
  return Math.round(clamped * 2) / 2;
}

function nextStep(value: number | null, key: string): number | null {
  const base = value === null ? 0 : tabbableStep(value);
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return Math.min(5, base + 0.5);
    case "ArrowLeft":
    case "ArrowDown":
      return Math.max(0.5, base - 0.5);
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
    <Star
      aria-hidden="true"
      className="h-7 w-7"
      fill={filled ? "currentColor" : "none"}
      strokeWidth={1.5}
    />
  );
}

/**
 * The half-star rating control: five star slots, each split into two radios.
 * Hovering previews the half star under the pointer, and the selected rating's
 * star carries a box. The exact value is also announced as text.
 */
export function HardcoverRating({ value, disabled, onRatingChange }: HardcoverRatingProps) {
  const options = useRef<Array<HTMLButtonElement | null>>([]);
  const [hovered, setHovered] = useState<number | null>(null);
  const tabStop = tabbableStep(value);
  const display = disabled ? value : (hovered ?? value);
  const selectedSlot = value === null ? null : Math.min(4, Math.max(0, Math.ceil(value) - 1));

  const select = (rating: number) => {
    setHovered(null);
    onRatingChange(rating);
    options.current[Math.round(rating * 2) - 1]?.focus();
  };

  const radio = (step: number, side: "left" | "right") => {
    const checked = value === step;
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
        tabIndex={step === tabStop ? 0 : -1}
        disabled={disabled}
        className={`absolute inset-y-0 w-1/2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed ${
          side === "left" ? "left-0" : "right-0"
        }`}
        onPointerEnter={() => {
          if (!disabled) setHovered(step);
        }}
        onKeyDown={(event) => {
          const next = nextStep(value, event.key);
          if (next === null) return;
          event.preventDefault();
          if (next === value) return;
          select(next);
        }}
        onClick={() => select(step)}
      />
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="radiogroup"
        aria-label="Your rating"
        className="flex items-center gap-1"
        onPointerLeave={() => setHovered(null)}
      >
        {SLOTS.map((slot) => {
          const fill = fillFor(display, slot);
          const selected = selectedSlot === slot;
          return (
            <span
              key={slot}
              data-testid="hardcover-rating-star"
              data-selected={selected ? "true" : undefined}
              className={`relative inline-flex h-7 w-7 shrink-0 rounded-md ${
                selected ? "ring-2 ring-yellow-400 ring-offset-2 ring-offset-background" : ""
              }`}
            >
              <span aria-hidden="true" className="absolute inset-0 text-yellow-400">
                <StarShape filled={false} />
              </span>
              <span
                data-testid="hardcover-rating-star-fill"
                aria-hidden="true"
                className="absolute inset-y-0 left-0 overflow-hidden text-yellow-400"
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
        {display === null ? "Not rated" : `${display} out of 5`}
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
