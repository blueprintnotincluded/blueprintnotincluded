import {
  Directive,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
} from "@angular/core";

/**
 * Gives an img the smallest of several renditions of one square picture that
 * still covers its box on this screen.
 *
 * `srcset` with `sizes` does the choosing, but `sizes` can only describe a
 * width, and a box that crops with `object-fit: cover` needs the picture as
 * wide as its *longer* side: a hero that stretches to the height of the text
 * beside it can be taller than it is wide. So the box is measured, `sizes` is
 * set to its longer side, and only then are `srcset` and `src` set: setting
 * them before the measurement would start a download of the wrong file.
 * The measurement comes from ResizeObserver, whose first report arrives after
 * layout and before the frame is painted.
 */
@Directive({
  selector: "img[appFittedImage]",
  standalone: true,
})
export class FittedImageDirective implements OnInit, OnChanges, OnDestroy {
  /** A width-descriptor srcset ("a.webp 480w, b.webp 1200w"), or null for `fittedSrc` alone. */
  @Input("appFittedImage") srcset: string | null = null;
  /** The src: the largest rendition, or whatever replaces the set after an error. */
  @Input() fittedSrc: string | null = null;

  private observer: ResizeObserver | null = null;
  /** CSS px of the box's longer side; null until measured. */
  private need: number | null = null;

  constructor(private element: ElementRef<HTMLImageElement>) {}

  ngOnInit() {
    if (typeof ResizeObserver === "undefined") {
      // No measurement to wait for: the largest rendition is always enough.
      this.need = Infinity;
      this.apply();
      return;
    }
    this.observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1].contentRect;
      const need = Math.ceil(Math.max(box.width, box.height));
      if (need === 0 || need === this.need) return;
      this.need = need;
      this.apply();
    });
    this.observer.observe(this.element.nativeElement);
  }

  ngOnChanges() {
    if (this.need != null) this.apply();
  }

  ngOnDestroy() {
    this.observer?.disconnect();
  }

  private apply() {
    const img = this.element.nativeElement;
    // sizes before srcset, srcset before src: each later one triggers the
    // choice, which must see the earlier ones.
    if (this.srcset && this.need != null && isFinite(this.need)) {
      img.sizes = `${this.need}px`;
      if (img.getAttribute("srcset") !== this.srcset) img.srcset = this.srcset;
    } else {
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
    }
    if (this.fittedSrc == null) img.removeAttribute("src");
    else if (img.getAttribute("src") !== this.fittedSrc)
      img.src = this.fittedSrc;
  }
}
