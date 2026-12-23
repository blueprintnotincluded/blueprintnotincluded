import {
  Directive,
  ElementRef,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
} from "@angular/core";
import {
  PreviewQueueService,
  PreviewQueueTicket,
} from "../services/preview-queue.service";
import {
  PreviewProximity,
  PreviewViewportService,
} from "../services/preview-viewport.service";

/**
 * If neither load nor error ever fires (stalled connection, tab throttling),
 * free the slot anyway so one bad request cannot wedge the whole queue.
 */
const LOAD_SAFETY_TIMEOUT_MS = 30_000;

/**
 * Loads a server-rendered preview through PreviewQueueService: the img gets
 * its src only when no earlier preview is still loading, and swaps to the
 * fallback src if the preview request errors.
 *
 * The preview joins the queue only once the img is near the viewport
 * (PreviewViewportService), goes ahead of the others while it is on screen,
 * and gives its place up if it moves away before its request started: a page
 * of a hundred cards asks for the previews a visitor can see, not a hundred.
 * Do not combine with loading="lazy" — a deferred offscreen fetch never fires
 * load and would stall the queue.
 */
@Directive({
  selector: "img[appQueuedPreview]",
  standalone: true,
})
export class QueuedPreviewDirective implements OnChanges, OnDestroy {
  @Input("appQueuedPreview") previewUrl!: string;
  /** Fallback src (stored-thumbnail endpoint url) used when the preview request errors. */
  @Input() previewFallback: string | null = null;

  private ticket: PreviewQueueTicket | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackApplied = false;
  /** The current previewUrl has been given to the img (or is waiting in the queue when a ticket is held). */
  private started = false;
  private proximity: PreviewProximity = { near: false, visible: false };
  private stopObserving: (() => void) | null = null;

  constructor(
    private element: ElementRef<HTMLImageElement>,
    private queue: PreviewQueueService,
    private viewport: PreviewViewportService,
  ) {}

  ngOnChanges(changes: SimpleChanges) {
    if (!changes["previewUrl"]) return;
    this.releaseSlot();
    this.fallbackApplied = false;
    this.started = false;
    if (this.stopObserving) this.sync();
    else
      this.stopObserving = this.viewport.observe(
        this.element.nativeElement,
        (proximity) => {
          this.proximity = proximity;
          this.sync();
        },
      );
  }

  /** Brings the queue in line with where the img is now. */
  private sync() {
    if (this.started) return;
    if (!this.proximity.near) {
      // Moved away before its turn came: give the place up.
      this.releaseSlot();
      return;
    }
    if (this.ticket) {
      this.ticket.setUrgent(this.proximity.visible);
      return;
    }
    this.ticket = this.queue.enqueue(() => {
      this.started = true;
      this.element.nativeElement.src = this.previewUrl;
      this.safetyTimer = setTimeout(
        () => this.releaseSlot(),
        LOAD_SAFETY_TIMEOUT_MS,
      );
    }, this.proximity.visible);
  }

  @HostListener("load")
  onLoad() {
    this.releaseSlot();
  }

  @HostListener("error")
  onError() {
    if (this.previewFallback && !this.fallbackApplied) {
      this.fallbackApplied = true;
      this.element.nativeElement.src = this.previewFallback;
    }
    this.releaseSlot();
  }

  ngOnDestroy() {
    this.stopObserving?.();
    this.stopObserving = null;
    this.releaseSlot();
  }

  private releaseSlot() {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    this.ticket?.done();
    this.ticket = null;
  }
}
