import { Injectable, OnDestroy } from "@angular/core";

/** Where an element is relative to the viewport, as far as previews care. */
export interface PreviewProximity {
  /** Within the look-ahead margin of the viewport, so worth requesting. */
  near: boolean;
  /** On screen now, so it goes ahead of previews that are only near. */
  visible: boolean;
}

export type PreviewProximityListener = (proximity: PreviewProximity) => void;

/**
 * How far past the viewport a preview is requested: one viewport height above
 * and below. A page of cards scrolls a screen in well under the time a
 * handful of stored previews take to arrive, so the cards scrolled to are
 * usually already filled, while a first visit asks for about two screens of
 * previews and not the whole page of results.
 */
export const PREVIEW_NEAR_MARGIN = "100% 0px";

/**
 * Tells preview images when they come near the viewport and when they are on
 * screen, from two shared IntersectionObservers. Where the browser has no
 * IntersectionObserver, every element reads as on screen, which is the old
 * behaviour: every preview is requested in document order.
 */
@Injectable({ providedIn: "root" })
export class PreviewViewportService implements OnDestroy {
  private listeners = new Map<Element, PreviewProximityListener>();
  private state = new Map<Element, PreviewProximity>();
  private nearObserver: IntersectionObserver | null = null;
  private visibleObserver: IntersectionObserver | null = null;

  /** Starts reporting on `element`; the returned function stops it. */
  observe(element: Element, listener: PreviewProximityListener): () => void {
    if (typeof IntersectionObserver === "undefined") {
      listener({ near: true, visible: true });
      return () => {};
    }
    this.listeners.set(element, listener);
    this.state.set(element, { near: false, visible: false });
    this.nearObserver ??= new IntersectionObserver(
      (entries) => this.update(entries, "near"),
      { rootMargin: PREVIEW_NEAR_MARGIN },
    );
    this.visibleObserver ??= new IntersectionObserver((entries) =>
      this.update(entries, "visible"),
    );
    this.nearObserver.observe(element);
    this.visibleObserver.observe(element);
    return () => {
      this.listeners.delete(element);
      this.state.delete(element);
      this.nearObserver?.unobserve(element);
      this.visibleObserver?.unobserve(element);
    };
  }

  ngOnDestroy() {
    this.nearObserver?.disconnect();
    this.visibleObserver?.disconnect();
    this.listeners.clear();
    this.state.clear();
  }

  private update(
    entries: IntersectionObserverEntry[],
    key: keyof PreviewProximity,
  ) {
    for (const entry of entries) {
      const current = this.state.get(entry.target);
      if (!current || current[key] === entry.isIntersecting) continue;
      const next = { ...current, [key]: entry.isIntersecting };
      this.state.set(entry.target, next);
      this.listeners.get(entry.target)?.(next);
    }
  }
}
