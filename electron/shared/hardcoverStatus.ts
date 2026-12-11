/** The renderer-facing Hardcover state: the per-device switch and the last sign-in. */
export interface HardcoverStatus {
  enabled: boolean;
  signedIn: boolean;
  username: string | null;
  error: string | null;
}
