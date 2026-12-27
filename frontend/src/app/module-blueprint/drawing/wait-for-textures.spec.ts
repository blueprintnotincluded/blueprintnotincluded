import { waitForTextures } from "./wait-for-textures";

describe("waitForTextures", () => {
  class FakeBaseTexture {
    resource: any = { source: { complete: false }, _process: null };
    private listeners: Record<string, () => void> = {};
    constructor(public valid: boolean) {}
    once(event: string, listener: () => void) {
      this.listeners[event] = listener;
    }
    off(event: string, listener: () => void) {
      if (this.listeners[event] === listener) delete this.listeners[event];
    }
    get listening() {
      return Object.keys(this.listeners);
    }
    emit(event: "loaded" | "error") {
      this.valid = event == "loaded";
      this.listeners[event]();
    }
  }
  const tree = (...textures: FakeBaseTexture[]) => ({
    children: [
      { children: textures.map((t) => ({ texture: { baseTexture: t } })) },
    ],
  });
  const settled = async (promise: Promise<boolean> | null) => {
    let done = false;
    void promise!.then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve));
    return done;
  };

  it("has nothing to wait for when every image is in", () => {
    expect(waitForTextures(tree(new FakeBaseTexture(true)))).toBeNull();
  });

  it("waits for every image, loaded or failed", async () => {
    const [a, b] = [new FakeBaseTexture(false), new FakeBaseTexture(false)];
    const wait = waitForTextures(tree(a, b));
    a.emit("loaded");
    expect(await settled(wait)).toBe(false);
    b.emit("error");
    expect(await settled(wait)).toBe(true);
    expect([...a.listening, ...b.listening]).toEqual([]);
    expect(await wait).toBe(false);
  });

  it("waits for a loaded image to be decoded", async () => {
    const texture = new FakeBaseTexture(true);
    let decoded = () => {};
    texture.resource._process = new Promise<void>((r) => (decoded = r));
    const wait = waitForTextures(tree(texture));
    expect(await settled(wait)).toBe(false);
    decoded();
    expect(await settled(wait)).toBe(true);
    expect(await wait).toBe(true);
  });

  it("does not wait for an image that failed earlier", async () => {
    const texture = new FakeBaseTexture(false);
    texture.resource.source = { complete: true, naturalWidth: 0 };
    const wait = waitForTextures(tree(texture));
    expect(await settled(wait)).toBe(true);
    expect(await wait).toBe(false);
  });

  it("gives up on an image that never answers", async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      let ready: boolean | undefined;
      const texture = new FakeBaseTexture(false);
      void waitForTextures(tree(texture))!.then((result) => {
        done = true;
        ready = result;
      });
      await vi.advanceTimersByTimeAsync(14000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(done).toBe(true);
      expect(ready).toBe(false);
      expect(texture.listening).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
