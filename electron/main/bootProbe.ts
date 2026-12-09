import { app, BrowserWindow } from "electron";

/**
 * The packaged boot probe (EXOSHELF_BOOT_PROBE=1) the packaging gates drive:
 * after the shell mounts, it runs the exoshelf:// probe and logs the [boot]
 * markers the gates grep, then quits the process. Success keeps a 15s grace
 * that still proves startup survives; a failed mount, a failed page load, or
 * a probe error quits sooner so the gate's --no-sandbox retry starts without
 * idling out the gate's bounded timeout. Dev runs (VITE_DEV_SERVER_URL) log
 * the markers but never quit; packaged runs without the probe env log
 * nothing. A payload that hangs before either load event still rides out the
 * gate's own timeout, which is the designed bound for it.
 */
export function runBootProbe(window: BrowserWindow, bootElapsed: (label: string) => void): void {
  const probeQuit = (delayMs: number): void => {
    if (process.env.EXOSHELF_BOOT_PROBE !== "1") return;
    setTimeout(() => app.quit(), delayMs);
  };
  window.webContents.on("did-fail-load", (_event, _code, _desc, _url, isMainFrame) => {
    if (!isMainFrame) return;
    console.error("[boot] page load failed");
    probeQuit(5000);
  });
  window.webContents.on("did-finish-load", () => {
    if (
      app.isPackaged &&
      process.env.EXOSHELF_BOOT_PROBE !== "1" &&
      process.env.VITE_DEV_SERVER_URL === undefined
    ) {
      return;
    }
    const probe =
      process.env.EXOSHELF_BOOT_PROBE === "1"
        ? `Promise.all([
              fetch("exoshelf://book/1")
                .then((r) => r.arrayBuffer().then((b) => "fetch-book:" + r.status + ":" + b.byteLength))
                .catch((e) => "fetch-book failed: " + e.message),
              fetch("exoshelf://cover/x")
                .then((r) => "fetch-cover:" + r.status)
                .catch((e) => "fetch-cover failed: " + e.message),
              new Promise((resolve) => {
                const img = new Image();
                img.onload = () => resolve("img-book:loaded " + img.naturalWidth);
                img.onerror = () => resolve("img-book:error");
                img.src = "exoshelf://book/1";
              }),
            ]).then((results) => results.join(" | "))`
        : "null";
    void window.webContents
      .executeJavaScript(
        `(() => {
          const state = {
            mounted: Boolean(document.querySelector('[data-testid="app-shell"]')),
            rootChildren: document.getElementById("root")?.children.length ?? 0,
          };
          const probePromise = ${probe};
          return probePromise
            ? probePromise.then((probe) => ({ ...state, probe }))
            : state;
        })()`,
      )
      .then((state: { mounted: boolean; rootChildren: number; probe?: string }) => {
        if (!state.mounted) {
          console.error(`[boot] app shell did not mount (root children: ${state.rootChildren})`);
          probeQuit(5000);
          return;
        }
        console.log("[boot] renderer mounted");
        bootElapsed("renderer mounted");
        if (state.probe !== undefined) {
          console.log(`[boot] exoshelf://book/1 -> ${state.probe}`);
        }
        probeQuit(15000);
      })
      .catch((error: unknown) => {
        console.error("[boot] check failed:", error);
        probeQuit(5000);
      });
  });
}
