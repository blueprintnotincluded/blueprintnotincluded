import {
  PREVIEW_NEAR_MARGIN,
  PreviewProximity,
  PreviewViewportService,
} from "./preview-viewport.service";

class FakeObserver {
  static created: FakeObserver[] = [];
  observed = new Set<Element>();
  disconnected = false;
  constructor(
    private callback: (entries: IntersectionObserverEntry[]) => void,
    public options: IntersectionObserverInit = {},
  ) {
    FakeObserver.created.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.disconnected = true;
  }
  fire(target: Element, isIntersecting: boolean) {
    this.callback([{ target, isIntersecting } as IntersectionObserverEntry]);
  }
}

describe("PreviewViewportService", () => {
  const original = (globalThis as any).IntersectionObserver;
  let service: PreviewViewportService;
  const near = () => FakeObserver.created[0];
  const visible = () => FakeObserver.created[1];

  beforeEach(() => {
    FakeObserver.created = [];
    (globalThis as any).IntersectionObserver = FakeObserver;
    service = new PreviewViewportService();
  });

  afterEach(() => {
    (globalThis as any).IntersectionObserver = original;
  });

  it("shares one look-ahead observer and one on-screen observer", () => {
    service.observe(document.createElement("img"), () => {});
    service.observe(document.createElement("img"), () => {});

    expect(FakeObserver.created.length).toBe(2);
    expect(near().options.rootMargin).toBe(PREVIEW_NEAR_MARGIN);
    expect(visible().options.rootMargin).toBeUndefined();
    expect(near().observed.size).toBe(2);
  });

  it("reports near and on screen separately, and only changes", () => {
    const el = document.createElement("img");
    const seen: PreviewProximity[] = [];
    service.observe(el, (p) => seen.push(p));

    near().fire(el, false);
    near().fire(el, true);
    visible().fire(el, true);
    visible().fire(el, true);
    visible().fire(el, false);
    near().fire(el, false);

    expect(seen).toEqual([
      { near: true, visible: false },
      { near: true, visible: true },
      { near: true, visible: false },
      { near: false, visible: false },
    ]);
  });

  it("stops reporting on an element once its stop function is called", () => {
    const el = document.createElement("img");
    const seen: PreviewProximity[] = [];
    const stop = service.observe(el, (p) => seen.push(p));

    stop();
    near().fire(el, true);

    expect(seen).toEqual([]);
    expect(near().observed.has(el)).toBe(false);
    expect(visible().observed.has(el)).toBe(false);
  });

  it("reads everything as on screen where there is no IntersectionObserver", () => {
    (globalThis as any).IntersectionObserver = undefined;
    const seen: PreviewProximity[] = [];

    service.observe(document.createElement("img"), (p) => seen.push(p));

    expect(seen).toEqual([{ near: true, visible: true }]);
  });

  it("disconnects both observers when destroyed", () => {
    service.observe(document.createElement("img"), () => {});

    service.ngOnDestroy();

    expect(near().disconnected).toBe(true);
    expect(visible().disconnected).toBe(true);
  });
});
