import { Component } from "@angular/core";
import { NgIf } from "@angular/common";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";

import { QueuedPreviewDirective } from "./queued-preview.directive";
import { PREVIEW_MAX_IN_FLIGHT } from "../services/preview-queue.service";
import {
  PreviewProximityListener,
  PreviewViewportService,
} from "../services/preview-viewport.service";

@Component({
  template: `
    <img
      id="a"
      *ngIf="showA"
      [appQueuedPreview]="urlA"
      [previewFallback]="fallbackA"
    />
    <img id="b" *ngIf="showB" [appQueuedPreview]="urlB" />
    <img id="c" *ngIf="showB" [appQueuedPreview]="urlC" />
  `,
  standalone: true,
  imports: [NgIf, QueuedPreviewDirective],
})
class HostComponent {
  showA = true;
  showB = true;
  urlA = "/api/blueprints/a/preview/card.webp?v=1";
  urlB = "/api/blueprints/b/preview/card.webp?v=1";
  urlC = "/api/blueprints/c/preview/card.webp?v=1";
  fallbackA = "data:image/png;base64,aaa";
}

describe("QueuedPreviewDirective", () => {
  let fixture: ComponentFixture<HostComponent>;

  const img = (id: string) =>
    fixture.debugElement.query(By.css(`#${id}`)).nativeElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [{ provide: PREVIEW_MAX_IN_FLIGHT, useValue: 1 }],
    }).compileComponents();

    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  it("loads one preview at a time", () => {
    expect(img("a").getAttribute("src")).toBe(
      "/api/blueprints/a/preview/card.webp?v=1",
    );
    expect(img("b").getAttribute("src")).toBeNull();

    img("a").dispatchEvent(new Event("load"));

    expect(img("b").getAttribute("src")).toBe(
      "/api/blueprints/b/preview/card.webp?v=1",
    );
  });

  it("swaps to the fallback on error and frees the slot", () => {
    img("a").dispatchEvent(new Event("error"));

    expect(img("a").getAttribute("src")).toBe("data:image/png;base64,aaa");
    expect(img("b").getAttribute("src")).toBe(
      "/api/blueprints/b/preview/card.webp?v=1",
    );
  });

  it("does not loop when the fallback itself errors", () => {
    img("a").dispatchEvent(new Event("error"));
    // A changed fallback makes a second write visible: re-applying it on the
    // fallback's own error would refetch it, error again, and loop.
    fixture.componentInstance.fallbackA = "data:image/png;base64,bbb";
    fixture.detectChanges();
    img("a").dispatchEvent(new Event("error"));

    expect(img("a").getAttribute("src")).toBe("data:image/png;base64,aaa");
  });

  describe("with a preview that never answers", () => {
    beforeEach(() => {
      // The safety timer is armed when a slot is granted, so the fake clock
      // has to be in place before the images are created.
      fixture.destroy();
      vi.useFakeTimers();
      fixture = TestBed.createComponent(HostComponent);
      fixture.detectChanges();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("frees the slot after 30 s, so one stalled request cannot wedge the queue", () => {
      vi.advanceTimersByTime(29_999);
      expect(img("b").getAttribute("src")).toBeNull();

      vi.advanceTimersByTime(1);
      expect(img("b").getAttribute("src")).toBe(
        "/api/blueprints/b/preview/card.webp?v=1",
      );
    });
  });

  it("frees the slot when the active image is destroyed", () => {
    // b is waiting behind a; destroying a mid-load must not strand it.
    expect(img("b").getAttribute("src")).toBeNull();
    fixture.componentInstance.showA = false;
    fixture.detectChanges();

    expect(img("b").getAttribute("src")).toBe(
      "/api/blueprints/b/preview/card.webp?v=1",
    );
  });

  describe("with the viewport reported", () => {
    let listeners: Map<Element, PreviewProximityListener>;
    let stopped: Element[];

    const report = (id: string, near: boolean, visible = false) =>
      listeners.get(img(id))!({ near, visible });

    beforeEach(async () => {
      listeners = new Map();
      stopped = [];
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [HostComponent],
        providers: [
          { provide: PREVIEW_MAX_IN_FLIGHT, useValue: 1 },
          {
            provide: PreviewViewportService,
            useValue: {
              observe: (el: Element, listener: PreviewProximityListener) => {
                listeners.set(el, listener);
                return () => stopped.push(el);
              },
            },
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(HostComponent);
      fixture.detectChanges();
    });

    it("requests nothing until an image comes near the viewport", () => {
      expect(img("a").getAttribute("src")).toBeNull();
      expect(img("b").getAttribute("src")).toBeNull();

      report("b", true);

      expect(img("a").getAttribute("src")).toBeNull();
      expect(img("b").getAttribute("src")).toBe(
        "/api/blueprints/b/preview/card.webp?v=1",
      );
    });

    it("lets an image on screen go ahead of one that is only near", () => {
      report("a", true);
      report("b", true);
      report("c", true, true);

      img("a").dispatchEvent(new Event("load"));

      expect(img("b").getAttribute("src")).toBeNull();
      expect(img("c").getAttribute("src")).toBe(
        "/api/blueprints/c/preview/card.webp?v=1",
      );
    });

    it("gives its place up when it moves away before its request started", () => {
      report("a", true);
      report("b", true);
      report("b", false);

      img("a").dispatchEvent(new Event("load"));
      expect(img("b").getAttribute("src")).toBeNull();

      report("b", true);
      expect(img("b").getAttribute("src")).toBe(
        "/api/blueprints/b/preview/card.webp?v=1",
      );
    });

    it("keeps a request that already started when the image moves away", () => {
      report("a", true);
      report("a", false);
      report("b", true);

      // "a" still holds the slot until it loads.
      expect(img("b").getAttribute("src")).toBeNull();
      img("a").dispatchEvent(new Event("load"));
      expect(img("b").getAttribute("src")).not.toBeNull();

      // Coming back does not request it a second time.
      const src = img("a").getAttribute("src");
      report("a", true, true);
      expect(img("a").getAttribute("src")).toBe(src);
    });

    it("requests a changed url for an image that is still near", () => {
      report("a", true);
      img("a").dispatchEvent(new Event("load"));

      fixture.componentInstance.urlA =
        "/api/blueprints/a/preview/card.webp?v=2";
      fixture.detectChanges();

      expect(img("a").getAttribute("src")).toBe(
        "/api/blueprints/a/preview/card.webp?v=2",
      );
    });

    it("stops observing a destroyed image", () => {
      const a = img("a");
      fixture.componentInstance.showA = false;
      fixture.detectChanges();

      expect(stopped).toEqual([a]);
    });
  });
});
