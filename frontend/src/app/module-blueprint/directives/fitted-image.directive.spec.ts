import { Component } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";

import { FittedImageDirective } from "./fitted-image.directive";

@Component({
  template: `<img [appFittedImage]="srcset" [fittedSrc]="src" />`,
  standalone: true,
  imports: [FittedImageDirective],
})
class HostComponent {
  srcset: string | null = "/card.webp 480w, /hero.webp 1200w";
  src: string | null = "/hero.webp";
}

class FakeResizeObserver {
  static last: FakeResizeObserver | null = null;
  disconnected = false;
  constructor(private callback: (entries: ResizeObserverEntry[]) => void) {
    FakeResizeObserver.last = this;
  }
  observe() {}
  disconnect() {
    this.disconnected = true;
  }
  report(width: number, height: number) {
    this.callback([
      { contentRect: { width, height } } as unknown as ResizeObserverEntry,
    ]);
  }
}

describe("FittedImageDirective", () => {
  const original = (globalThis as any).ResizeObserver;
  let fixture: ComponentFixture<HostComponent>;
  const img = (): HTMLImageElement =>
    fixture.debugElement.query(By.css("img")).nativeElement;

  afterEach(() => {
    (globalThis as any).ResizeObserver = original;
  });

  describe("with the box measured", () => {
    beforeEach(() => {
      (globalThis as any).ResizeObserver = FakeResizeObserver;
      fixture = TestBed.createComponent(HostComponent);
      fixture.detectChanges();
    });

    it("requests nothing before the box is measured", () => {
      expect(img().getAttribute("src")).toBeNull();
      expect(img().getAttribute("srcset")).toBeNull();
    });

    it("sets sizes to the longer side of the box, then the set and the src", () => {
      FakeResizeObserver.last!.report(348, 452.4);

      expect(img().getAttribute("sizes")).toBe("453px");
      expect(img().getAttribute("srcset")).toBe(
        "/card.webp 480w, /hero.webp 1200w",
      );
      expect(img().getAttribute("src")).toBe("/hero.webp");
    });

    it("follows the box when it changes size", () => {
      FakeResizeObserver.last!.report(458, 344);
      FakeResizeObserver.last!.report(700, 525);

      expect(img().getAttribute("sizes")).toBe("700px");
    });

    it("ignores a box with no size yet", () => {
      FakeResizeObserver.last!.report(0, 0);

      expect(img().getAttribute("src")).toBeNull();
    });

    it("drops the set when it is withdrawn, so a replacement src is the one shown", () => {
      FakeResizeObserver.last!.report(458, 344);

      fixture.componentInstance.srcset = null;
      fixture.componentInstance.src = "data:image/png;base64,xyz";
      fixture.detectChanges();

      expect(img().getAttribute("srcset")).toBeNull();
      expect(img().getAttribute("sizes")).toBeNull();
      expect(img().getAttribute("src")).toBe("data:image/png;base64,xyz");
    });

    it("stops measuring when destroyed", () => {
      const observer = FakeResizeObserver.last!;
      fixture.destroy();

      expect(observer.disconnected).toBe(true);
    });
  });

  it("uses the src alone where the box cannot be measured", () => {
    (globalThis as any).ResizeObserver = undefined;
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    expect(img().getAttribute("src")).toBe("/hero.webp");
    expect(img().getAttribute("srcset")).toBeNull();
  });
});
