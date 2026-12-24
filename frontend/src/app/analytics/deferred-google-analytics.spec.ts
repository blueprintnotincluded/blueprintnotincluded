import {
  ANALYTICS_DELAY_AFTER_LOAD_MS,
  ANALYTICS_IDLE_TIMEOUT_MS,
  afterPageLoad,
  deferredGoogleAnalyticsInitializer,
} from "./deferred-google-analytics";

// A window whose load event, timers and idle moments the test fires by hand.
function fakeWindow(readyState: DocumentReadyState) {
  const doc = document.implementation.createHTMLDocument("t");
  const listeners: Record<string, (() => void)[]> = {};
  const idle: { run: () => void; timeout?: number }[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  const win: any = {
    document: doc,
    addEventListener: (name: string, fn: () => void) =>
      (listeners[name] ??= []).push(fn),
    requestIdleCallback: (run: () => void, options?: { timeout: number }) =>
      idle.push({ run, timeout: options?.timeout }),
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
  };
  Object.defineProperty(doc, "readyState", { get: () => readyState });
  Object.defineProperty(doc, "defaultView", { get: () => win });
  return {
    win,
    doc,
    idle,
    timers,
    fire: (name: string) => (listeners[name] ?? []).forEach((fn) => fn()),
    scripts: () => Array.from(doc.head.querySelectorAll("script")),
  };
}

describe("deferred Google Analytics", () => {
  it("queues the configuration at once and adds the script only after load and idle", async () => {
    const page = fakeWindow("loading");
    const sent: unknown[][] = [];
    const init = deferredGoogleAnalyticsInitializer(
      { trackingCode: "G-TEST" } as any,
      (...args) => sent.push(args),
      page.doc,
    );
    await init();

    expect(sent.map((c) => c[0])).toEqual(["js", "config"]);
    expect(sent[0][1]).toBeInstanceOf(Date);
    expect(sent[1][1]).toBe("G-TEST");
    expect(page.scripts().length, "while the page loads").toBe(0);

    expect(page.timers.length).toBe(0);
    page.fire("load");
    expect(page.timers.map((t) => t.ms)).toEqual([
      ANALYTICS_DELAY_AFTER_LOAD_MS,
    ]);
    expect(page.idle.length, "loaded, delay not over").toBe(0);

    page.timers[0].run();
    expect(page.scripts().length, "delay over, not yet idle").toBe(0);
    expect(page.idle.length).toBe(1);
    expect(page.idle[0].timeout).toBe(ANALYTICS_IDLE_TIMEOUT_MS);

    page.idle[0].run();
    const scripts = page.scripts();
    expect(scripts.length).toBe(1);
    expect(scripts[0].getAttribute("src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-TEST",
    );
    expect(scripts[0].async).toBe(true);
  });

  it("does not wait for a load event that has already happened", () => {
    const page = fakeWindow("complete");
    let ran = 0;
    afterPageLoad(page.win, () => ran++);
    expect(ran).toBe(0);
    expect(page.timers.length).toBe(1);
    page.timers[0].run();
    expect(ran).toBe(0);
    page.idle[0].run();
    expect(ran).toBe(1);
  });

  it("runs when the delay is over where there is no requestIdleCallback", () => {
    const page = fakeWindow("complete");
    page.win.requestIdleCallback = undefined;
    let ran = 0;
    afterPageLoad(page.win, () => ran++);
    expect(ran).toBe(0);
    page.timers[0].run();
    expect(ran).toBe(1);
  });

  it("sends extra init commands after the configuration, and honours uri and nonce", async () => {
    const page = fakeWindow("complete");
    const sent: unknown[][] = [];
    await deferredGoogleAnalyticsInitializer(
      {
        trackingCode: "G-TEST",
        initCommands: [{ command: "set", values: ["x", 1] }],
        uri: "https://example.test/gtag.js",
        nonce: "abc",
      } as any,
      (...args) => sent.push(args),
      page.doc,
    )();
    expect(sent.map((c) => c[0])).toEqual(["js", "config", "set"]);
    page.timers[0].run();
    page.idle[0].run();
    const script = page.scripts()[0];
    expect(script.getAttribute("src")).toBe("https://example.test/gtag.js");
    expect(script.getAttribute("nonce")).toBe("abc");
  });

  it("does nothing without a tracking code", async () => {
    const page = fakeWindow("complete");
    const sent: unknown[][] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await deferredGoogleAnalyticsInitializer(
      { trackingCode: "" } as any,
      (...args) => sent.push(args),
      page.doc,
    )();
    error.mockRestore();
    expect(sent.length).toBe(0);
    expect(page.timers.length).toBe(0);
    expect(page.scripts().length).toBe(0);
  });
});
