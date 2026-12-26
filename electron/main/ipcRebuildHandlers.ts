import { IPC_CHANNELS } from "../shared/pathSchema";
import {
  isHardcoverRebuildApplyRequest,
  isHardcoverRebuildCancelRequest,
  isHardcoverRebuildPreviewRequest,
  type HardcoverRebuildApplyRequest,
  type HardcoverRebuildApplyResult,
  type HardcoverRebuildCancelRequest,
  type HardcoverRebuildCancelResult,
  type HardcoverRebuildPreview,
  type HardcoverRebuildPreviewRequest,
} from "../shared/hardcoverRebuild";
import { SidecarError } from "./sidecar";

export interface RebuildIpcEvent {
  readonly senderFrame?: { readonly url: string } | null;
}

export interface RebuildIpcSurface {
  rebuildPreview(request: HardcoverRebuildPreviewRequest): Promise<HardcoverRebuildPreview>;
  rebuildCancel(request: HardcoverRebuildCancelRequest): Promise<HardcoverRebuildCancelResult>;
  rebuildApply(request: HardcoverRebuildApplyRequest): Promise<HardcoverRebuildApplyResult>;
}

/** The rebuild preview/cancel/apply channels; plans stay in main (exoshelf-8sfi). */
export function registerRebuildIpc(
  register: (
    channel: string,
    handler: (event: RebuildIpcEvent, request: unknown) => unknown,
  ) => void,
  hardcover: RebuildIpcSurface,
  requireAppSender: (event: RebuildIpcEvent) => void,
): void {
  register(IPC_CHANNELS.hardcoverRebuildPreview, async (event, request) => {
    requireAppSender(event);
    if (!isHardcoverRebuildPreviewRequest(request)) {
      throw new SidecarError("invalid rebuild preview request");
    }
    return hardcover.rebuildPreview({
      confirmedSourceAccountId: request.confirmedSourceAccountId ?? null,
    });
  });

  register(IPC_CHANNELS.hardcoverRebuildCancel, async (event, request) => {
    requireAppSender(event);
    if (!isHardcoverRebuildCancelRequest(request)) {
      throw new SidecarError("invalid rebuild cancel request");
    }
    return hardcover.rebuildCancel({ previewId: request.previewId });
  });

  register(IPC_CHANNELS.hardcoverRebuildApply, async (event, request) => {
    requireAppSender(event);
    if (!isHardcoverRebuildApplyRequest(request)) {
      throw new SidecarError("invalid rebuild apply request");
    }
    return hardcover.rebuildApply({ previewId: request.previewId });
  });
}
