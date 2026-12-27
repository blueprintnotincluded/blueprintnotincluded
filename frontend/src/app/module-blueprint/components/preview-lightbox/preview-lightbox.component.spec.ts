import { ComponentFixture, TestBed } from "@angular/core/testing";

import {
  LIGHTBOX_MAX_SCALE,
  PreviewLightboxComponent,
  clampView,
  zoomAbout,
} from "./preview-lightbox.component";

describe("lightbox view arithmetic", () => {
  it("keeps the point under the pointer still while zooming", () => {
    // the picture point under (100, 50) at 1x is (100, 50) from its centre
    const view = zoomAbout({ scale: 1, x: 0, y: 0 }, 2, 100, 50);
    expect(view.scale).toBe(2);
    // that point is now drawn at x + 100 * 2 = 100: where the pointer is
    expect(view.x + 100 * view.scale).toBe(100);
    expect(view.y + 50 * view.scale).toBe(50);
  });

  it("stops at the largest and the smallest magnification", () => {
    expect(zoomAbout({ scale: 1, x: 0, y: 0 }, 99, 0, 0).scale).toBe(
      LIGHTBOX_MAX_SCALE,
    );
    expect(zoomAbout({ scale: 2, x: 0, y: 0 }, 0.1, 0, 0).scale).toBe(1);
  });

  it("centres the picture on an axis where it is smaller than the stage", () => {
    // 1000x600 stage: the picture is 600 square at 1x
    expect(clampView({ scale: 1, x: 300, y: 300 }, 1000, 600)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it("lets the picture be dragged only until its edge meets the stage's", () => {
    // at 2x it is 1200 square: 100 px spare each side across, 300 down
    expect(clampView({ scale: 2, x: 999, y: -999 }, 1000, 600)).toEqual({
      scale: 2,
      x: 100,
      y: -300,
    });
  });
});

describe("PreviewLightboxComponent", () => {
  let component: PreviewLightboxComponent;
  let fixture: ComponentFixture<PreviewLightboxComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PreviewLightboxComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(PreviewLightboxComponent);
    component = fixture.componentInstance;
    component.src = "/api/blueprints/bp1/preview/hero.webp";
    component.alt = "A build";
    fixture.detectChanges();
  });

  const image = () =>
    fixture.nativeElement.querySelector(".lightbox__img") as HTMLImageElement;

  it("does not request the picture until it is opened", () => {
    expect(image()).toBeNull();
    component.open();
    fixture.detectChanges();
    expect(image().getAttribute("src")).toContain("hero.webp");
    expect(image().getAttribute("alt")).toBe("A build");
    expect(fixture.nativeElement.querySelector("dialog").open).toBe(true);
  });

  it("zooms from the buttons and fits again", () => {
    component.open();
    component.zoomBy(1.5);
    expect(component.view.scale).toBe(1.5);
    expect(component.canZoomOut).toBe(true);
    fixture.detectChanges();
    expect(image().style.transform).toContain("scale(1.5)");
    component.reset();
    expect(component.view).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it("zooms and pans from the keyboard", () => {
    component.open();
    const key = (k: string) => {
      const event = { key: k, preventDefault: vi.fn() };
      component.onKeydown(event as unknown as KeyboardEvent);
      return event;
    };
    expect(key("+").preventDefault).toHaveBeenCalled();
    expect(component.view.scale).toBe(1.5);
    key("ArrowLeft");
    expect(component.view.x).toBe(80);
    key("0");
    expect(component.view).toEqual({ scale: 1, x: 0, y: 0 });
    // keys it has no use for are left to the dialog (Escape, Tab)
    expect(key("Escape").preventDefault).not.toHaveBeenCalled();
  });

  it("pans by dragging and forgets the drag on release", () => {
    component.open();
    component.zoomBy(2);
    const at = (x: number, y: number) =>
      ({ pointerId: 1, clientX: x, clientY: y, target: null }) as any;
    component.onPointerDown(at(10, 10));
    expect(component.dragging).toBe(true);
    component.onPointerMove(at(40, 25));
    expect(component.view.x).toBe(30);
    expect(component.view.y).toBe(15);
    component.onPointerUp(at(40, 25));
    expect(component.dragging).toBe(false);
    component.onPointerMove(at(90, 90));
    expect(component.view.x).toBe(30);
  });

  it("keeps the picture under a finger that stays still during a pinch", () => {
    component.open();
    // a 600x600 stage whose centre is at (300, 300)
    component.stage = {
      nativeElement: {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 600,
          height: 600,
        }),
      },
    } as any;
    const finger = (id: number, x: number) =>
      ({ pointerId: id, clientX: x, clientY: 300, target: null }) as any;
    component.onPointerDown(finger(1, 200)); // 100 left of centre
    component.onPointerDown(finger(2, 400)); // 100 right of centre
    component.onPointerMove(finger(2, 450));
    component.onPointerMove(finger(2, 500)); // now 200 right: 1.5x
    expect(component.view.scale).toBe(1.5);
    // the picture point under finger 1 (-100 from centre) is drawn at
    // x + (-100 * 1.5), and finger 1 has not moved from -100
    expect(component.view.x + -100 * component.view.scale).toBe(-100);
  });

  it("brings the picture back inside the stage when the window shrinks", () => {
    component.open();
    let width = 1000;
    component.stage = {
      nativeElement: {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width,
          height: 1000,
        }),
      },
    } as any;
    component.zoomBy(4);
    component.onPointerDown({ pointerId: 1, clientX: 0, clientY: 0 } as any);
    component.onPointerMove({ pointerId: 1, clientX: 5000, clientY: 0 } as any);
    expect(component.view.x).toBe(1500);
    width = 300;
    component.onResize();
    // 300 px stage side at 4x is 1200: 450 px to spare each side
    expect(component.view.x).toBe(450);
  });

  it("zooms on the wheel without scrolling the page", () => {
    component.open();
    const event = {
      deltaY: -200,
      clientX: 0,
      clientY: 0,
      preventDefault: vi.fn(),
    };
    component.onWheel(event as unknown as WheelEvent);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(component.view.scale).toBeGreaterThan(1);
  });

  it("closes on a click outside the frame, not on one inside it", () => {
    component.open();
    const dialog = fixture.nativeElement.querySelector("dialog");
    component.onDialogClick({
      target: fixture.nativeElement.querySelector(".lightbox__frame"),
    } as unknown as MouseEvent);
    expect(dialog.open).toBe(true);
    component.onDialogClick({ target: dialog } as unknown as MouseEvent);
    expect(dialog.open).toBe(false);
  });
});
