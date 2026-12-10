import type { Book } from "../../../types/domain";
import type { HardcoverMatchState } from "../../../types/hardcover";

/**
 * Props of the Hardcover section on the Overview tab. The parent (BookDetail)
 * fetches the match state and gates rendering on the switch + sign-in; this
 * component renders only the matched state. No-match states are a sibling
 * component (`HardcoverMatchPanel`), so neither imports the other.
 */
export interface HardcoverSectionProps {
  book: Book;
  state: HardcoverMatchState;
  /** "Change match" — the parent swaps to the match panel. */
  onChangeMatch: () => void;
}

/**
 * Slice 2 shell: the real section (rows, switch-editions, actions) lands with
 * tuxbooks-qcax.3. Renders nothing until then.
 */
export function HardcoverSection(props: HardcoverSectionProps): null {
  void props;
  return null;
}
