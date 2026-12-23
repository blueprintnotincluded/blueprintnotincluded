import { Inject, Injectable, InjectionToken } from "@angular/core";

/**
 * How many preview requests one page keeps in flight.
 *
 * Nearly every preview is stored and only read (a few ms at the server), so
 * what a visitor waits for is round trips, and one at a time makes a screen of
 * six cards six round trips long. The limit is not higher because a preview
 * that was never rendered joins the server's render queue, which renders one
 * at a time, holds 8 (PREVIEW_RENDER_QUEUE_MAX) and answers a ninth with the
 * stored thumbnail: at 4, two visitors can each land on a page of unrendered
 * previews at the same moment without any of them getting the thumbnail.
 */
export const PREVIEW_MAX_IN_FLIGHT = new InjectionToken<number>(
  "PREVIEW_MAX_IN_FLIGHT",
  { providedIn: "root", factory: () => 4 },
);

export interface PreviewQueueTicket {
  /**
   * Idempotent: removes a still-waiting task from the queue, or frees the
   * active slot so the next waiting task starts.
   */
  done(): void;
  /**
   * A waiting urgent task starts before every waiting task that is not
   * urgent. No effect once the task has started.
   */
  setUrgent(urgent: boolean): void;
}

interface QueuedTask {
  run: () => void;
  urgent: boolean;
}

/**
 * Limits server-rendered preview loads to a few requests in flight per client
 * (PREVIEW_MAX_IN_FLIGHT). The backend renders previews one at a time; a
 * page of cards firing 20+ simultaneous requests just queued on the render
 * worker until they all timed out together.
 *
 * Waiting tasks start in the order they were queued, except that urgent ones
 * (previews on screen now) go first: a visitor who jumps down the page sees
 * the cards in front of them fill before the ones they passed.
 */
@Injectable({ providedIn: "root" })
export class PreviewQueueService {
  private queue: QueuedTask[] = [];
  private activeCount = 0;

  constructor(
    @Inject(PREVIEW_MAX_IN_FLIGHT) private readonly maxConcurrent: number,
  ) {}

  /** Queues `start`; it runs (synchronously if a slot is free) once a slot frees up. */
  enqueue(start: () => void, urgent = false): PreviewQueueTicket {
    let state: "waiting" | "active" | "done" = "waiting";
    const task: QueuedTask = {
      run: () => {
        state = "active";
        this.activeCount++;
        start();
      },
      urgent,
    };
    this.queue.push(task);
    this.pump();
    return {
      done: () => {
        if (state === "done") return;
        const wasActive = state === "active";
        state = "done";
        if (wasActive) {
          this.activeCount--;
          this.pump();
        } else {
          this.queue = this.queue.filter((queued) => queued !== task);
        }
      },
      setUrgent: (value: boolean) => {
        task.urgent = value;
      },
    };
  }

  private pump() {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const urgent = this.queue.findIndex((task) => task.urgent);
      this.queue.splice(urgent === -1 ? 0 : urgent, 1)[0].run();
    }
  }
}
