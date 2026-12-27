import { CommonModule } from "@angular/common";
import {
  Component,
  ElementRef,
  HostListener,
  Input,
  ViewChild,
} from "@angular/core";

/** Where the picture is: its magnification and its offset from centre, in CSS px. */
export interface LightboxView {
  scale: number;
  x: number;
  y: number;
}

export const LIGHTBOX_MIN_SCALE = 1;
// The largest preview the server renders is 1200 px square. Past about four
// times a typical stage the pixels are all there is to see.
export const LIGHTBOX_MAX_SCALE = 6;

/**
 * Zoom to `scale` keeping the point under the pointer where it is. `px`/`py`
 * are the pointer's offset from the centre of the stage, which is also the
 * picture's transform origin. Pure, so the arithmetic is tested without a DOM.
 */
export function zoomAbout(
  view: LightboxView,
  scale: number,
  px: number,
  py: number,
): LightboxView {
  const next = Math.min(
    LIGHTBOX_MAX_SCALE,
    Math.max(LIGHTBOX_MIN_SCALE, scale),
  );
  const ratio = next / view.scale;
  return {
    scale: next,
    x: px - (px - view.x) * ratio,
    y: py - (py - view.y) * ratio,
  };
}

/**
 * Keep the picture on the stage. The preview is square and fitted inside the
 * stage, so at `scale` its side is the stage's shorter side times `scale`; it
 * can be dragged until its edge meets the stage's edge and no further, and on
 * an axis where it is smaller than the stage it stays centred.
 */
export function clampView(
  view: LightboxView,
  stageWidth: number,
  stageHeight: number,
): LightboxView {
  const side = Math.min(stageWidth, stageHeight) * view.scale;
  const maxX = Math.max(0, (side - stageWidth) / 2);
  const maxY = Math.max(0, (side - stageHeight) / 2);
  return {
    scale: view.scale,
    x: Math.min(maxX, Math.max(-maxX, view.x)),
    y: Math.min(maxY, Math.max(-maxY, view.y)),
  };
}

/**
 * The blueprint's preview, large: a modal with zoom and pan. The details page
 * showed the preview at about 450 px with no way to look closer, on a site
 * whose whole subject is the picture.
 *
 * A native <dialog>: it brings the focus trap, Escape and the inert page
 * behind it. Wheel or pinch zooms about the pointer, a drag pans, a double
 * click steps in and back out, and every one of those has a button and a key
 * (+, -, 0, arrows) for a reader without a pointer.
 */
@Component({
  selector: "app-preview-lightbox",
  templateUrl: "./preview-lightbox.component.html",
  styleUrls: ["./preview-lightbox.component.css"],
  standalone: true,
  imports: [CommonModule],
})
export class PreviewLightboxComponent {
  @Input() src: string | null = null;
  @Input() alt = "";

  @ViewChild("dialog") dialog?: ElementRef<HTMLDialogElement>;
  @ViewChild("stage") stage?: ElementRef<HTMLElement>;

  /** The picture is only requested once the lightbox has been opened. */
  opened = false;
  view: LightboxView = { scale: 1, x: 0, y: 0 };
  dragging = false;

  // Pointers down on the stage, by id: one pans, two pinch.
  private readonly pointers = new Map<number, { x: number; y: number }>();
  // Where a pinch began: the fingers' distance and midpoint, and the view
  // then. Every frame of the pinch is worked out from this, not from the
  // frame before, so the picture under each finger stays under it.
  private pinchStart: {
    distance: number;
    centre: [number, number];
    view: LightboxView;
  } | null = null;

  static readonly BUTTON_STEP = 1.5;
  static readonly KEY_PAN_PX = 80;

  get transform(): string {
    const { x, y, scale } = this.view;
    return `translate(${x}px, ${y}px) scale(${scale})`;
  }

  get canZoomIn(): boolean {
    return this.view.scale < LIGHTBOX_MAX_SCALE;
  }

  get canZoomOut(): boolean {
    return this.view.scale > LIGHTBOX_MIN_SCALE;
  }

  get zoomPercent(): number {
    return Math.round(this.view.scale * 100);
  }

  open(): void {
    this.opened = true;
    this.reset();
    const dialog = this.dialog?.nativeElement;
    // jsdom, and a browser from before 2022, has no showModal.
    if (dialog != null && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  }

  close(): void {
    const dialog = this.dialog?.nativeElement;
    if (dialog == null) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  reset(): void {
    this.view = { scale: 1, x: 0, y: 0 };
  }

  zoomBy(factor: number): void {
    this.apply(zoomAbout(this.view, this.view.scale * factor, 0, 0));
  }

  // A click on the backdrop (the dialog element itself, outside the frame)
  // closes, the way every lightbox does.
  onDialogClick(event: MouseEvent): void {
    if (event.target === this.dialog?.nativeElement) this.close();
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault();
    const [px, py] = this.fromCentre(event);
    // deltaY is ~100 a notch on a mouse and a few px a frame on a trackpad;
    // an exponential makes both feel like the same gesture.
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.apply(zoomAbout(this.view, this.view.scale * factor, px, py));
  }

  onDoubleClick(event: MouseEvent): void {
    const [px, py] = this.fromCentre(event);
    if (this.view.scale > 1) this.reset();
    else this.apply(zoomAbout(this.view, 2.5, px, py));
  }

  onPointerDown(event: PointerEvent): void {
    (event.target as Element | null)?.setPointerCapture?.(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.dragging = true;
    if (this.pointers.size === 2)
      this.pinchStart = {
        distance: this.pinchDistance(),
        centre: this.pinchCentre(),
        view: this.view,
      };
  }

  onPointerMove(event: PointerEvent): void {
    const last = this.pointers.get(event.pointerId);
    if (last == null) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 2 && this.pinchStart != null) {
      if (this.pinchStart.distance === 0) return;
      const start = this.pinchStart;
      const scale = (start.view.scale * this.pinchDistance()) / start.distance;
      // Zoom about where the fingers' midpoint was, then carry the picture
      // along with the midpoint: the point that was between the fingers is
      // still between them.
      const zoomed = zoomAbout(
        start.view,
        scale,
        start.centre[0],
        start.centre[1],
      );
      const [px, py] = this.pinchCentre();
      this.apply({
        scale: zoomed.scale,
        x: zoomed.x + px - start.centre[0],
        y: zoomed.y + py - start.centre[1],
      });
      return;
    }
    this.apply({
      scale: this.view.scale,
      x: this.view.x + event.clientX - last.x,
      y: this.view.y + event.clientY - last.y,
    });
  }

  onPointerUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinchStart = null;
    if (this.pointers.size === 0) this.dragging = false;
  }

  onKeydown(event: KeyboardEvent): void {
    const pan = PreviewLightboxComponent.KEY_PAN_PX;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [pan, 0],
      ArrowRight: [-pan, 0],
      ArrowUp: [0, pan],
      ArrowDown: [0, -pan],
    };
    if (event.key === "+" || event.key === "=")
      this.zoomBy(PreviewLightboxComponent.BUTTON_STEP);
    else if (event.key === "-" || event.key === "_")
      this.zoomBy(1 / PreviewLightboxComponent.BUTTON_STEP);
    else if (event.key === "0") this.reset();
    else if (moves[event.key] != null) {
      const [dx, dy] = moves[event.key];
      this.apply({
        scale: this.view.scale,
        x: this.view.x + dx,
        y: this.view.y + dy,
      });
    } else return;
    event.preventDefault();
  }

  // The stage follows the window, and the pan bounds follow the stage: a
  // picture dragged to the edge of a wide window would otherwise be left
  // outside a narrow one (a phone turned on its side).
  @HostListener("window:resize")
  onResize(): void {
    if (this.dialog?.nativeElement.open) this.apply(this.view);
  }

  private apply(view: LightboxView): void {
    const box = this.stage?.nativeElement.getBoundingClientRect();
    this.view =
      box == null || box.width === 0
        ? view
        : clampView(view, box.width, box.height);
  }

  /** A pointer position as an offset from the centre of the stage. */
  private fromCentre(point: {
    clientX: number;
    clientY: number;
  }): [number, number] {
    const box = this.stage?.nativeElement.getBoundingClientRect();
    if (box == null) return [0, 0];
    return [
      point.clientX - box.left - box.width / 2,
      point.clientY - box.top - box.height / 2,
    ];
  }

  private pinchDistance(): number {
    const [a, b] = Array.from(this.pointers.values());
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private pinchCentre(): [number, number] {
    const [a, b] = Array.from(this.pointers.values());
    return this.fromCentre({
      clientX: (a.x + b.x) / 2,
      clientY: (a.y + b.y) / 2,
    });
  }
}
