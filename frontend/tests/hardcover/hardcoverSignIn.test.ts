import { afterEach, describe, expect, it } from "vite-plus/test";

import { adapterWithBrowser, fakeBrowser, harness, type Harness } from "./adapterHarness";
import { makeHardcoverStatus } from "../factories";

describe("HardcoverAdapter sign-in", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("replaces a pending sign-in when a retry starts", async () => {
    current = await harness({}, { enabled: true });
    let browser: (url: string) => void = () => {};
    const openedUrls: string[] = [];
    let opened!: () => void;
    const firstOpened = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const adapter = adapterWithBrowser(current, (url) => {
      openedUrls.push(url);
      browser(url);
      opened();
    });

    const first = adapter.signIn();
    await firstOpened;
    browser = fakeBrowser();
    const second = adapter.signIn();

    await expect(first).resolves.toEqual(
      makeHardcoverStatus({ enabled: true, writeHold: "unverified" }),
    );
    await expect(second).resolves.toEqual(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
      }),
    );
    expect(openedUrls[1]).toBeDefined();
    expect(openedUrls[1]).not.toBe(openedUrls[0]);
    expect(current.secrets.stored?.username).toBe("Reader");
  });

  it("cancels a sign-in stalled after the browser callback", async () => {
    current = await harness({}, { enabled: true });
    let tokenStarted!: () => void;
    const tokenRequested = new Promise<void>((resolve) => {
      tokenStarted = resolve;
    });
    let stallToken = true;
    const adapter = adapterWithBrowser(current, fakeBrowser(), (url, init) => {
      const isCodeExchange =
        url.endsWith("/oauth2/token") &&
        new URLSearchParams(String(init?.body)).get("grant_type") === "authorization_code";
      if (stallToken && isCodeExchange) {
        stallToken = false;
        tokenStarted();
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      return fetch(url, init);
    });

    const first = adapter.signIn();
    await tokenRequested;
    const second = adapter.signIn();

    await expect(first).resolves.toEqual(
      makeHardcoverStatus({ enabled: true, writeHold: "unverified" }),
    );
    await expect(second).resolves.toEqual(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
      }),
    );
  });

  it("rejects an account that has not finished Hardcover onboarding, then accepts a retry", async () => {
    current = await harness({}, { enabled: true });
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ username: "Reader", onboarded: false }] } }),
    });

    await expect(current.adapter.signIn()).rejects.toThrow(
      /finish setting up your Hardcover account/i,
    );
    expect(current.secrets.stored).toBeNull();
    expect(await current.adapter.status()).toMatchObject({
      enabled: true,
      signedIn: false,
      error: "Finish setting up your Hardcover account in hardcover.app, then sign in again.",
    });

    const status = await current.adapter.signIn();
    expect(status).toEqual(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
      }),
    );
  });

  it("cancels a pending sign-in on sign-out", async () => {
    current = await harness({}, { enabled: true });
    let opened!: () => void;
    const firstOpened = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const adapter = adapterWithBrowser(current, () => opened());

    const pending = adapter.signIn();
    await firstOpened;
    const status = await adapter.signOut();

    await expect(pending).resolves.toMatchObject({ signedIn: false, username: null });
    expect(status).toEqual(makeHardcoverStatus({ enabled: true, writeHold: "unverified" }));
    expect(current.secrets.stored).toBeNull();
  });
});
