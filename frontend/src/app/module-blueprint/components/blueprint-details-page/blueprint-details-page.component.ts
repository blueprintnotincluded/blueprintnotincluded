import {
  Component,
  ElementRef,
  HostListener,
  Inject,
  LOCALE_ID,
  OnInit,
  ViewChild,
} from "@angular/core";
import { Location } from "@angular/common";
import { Title } from "@angular/platform-browser";
import { HttpErrorResponse } from "@angular/common/http";
import { ActivatedRoute, Router } from "@angular/router";
import { EMPTY, Observable } from "rxjs";
import { catchError, finalize, switchMap, tap } from "rxjs/operators";
import {
  BlueprintDetailsResponse,
  BlueprintListItem,
  BlueprintRateResponse,
  BlueprintSummaryResponse,
  formatMassKg,
} from "../../../../../../lib/index";
import { MessageService } from "primeng/api";
import { BlueprintService } from "../../services/blueprint-service";
import { AuthenticationService } from "../../services/authentification-service";
import { VersionHistoryDialogComponent } from "../dialogs/version-history-dialog/version-history-dialog.component";
import {
  baseGameTooltip,
  categoryTooltip,
  subcategoryTooltip,
  dlcTooltip,
  moddedTooltip,
  modChipTooltip,
  roomTooltip,
} from "../../utils/chip-tooltip";
import { dlcLabel, previewImageUrl } from "../../../../../../lib/index";
import { roomTypeLabel } from "../../utils/room-labels";
import { categoryLabel, subcategoryLabel } from "../../utils/category-labels";
import sanitize from "sanitize-filename";
import { ModsService } from "../../services/mods-service";
import { TranslationService } from "../../services/translation.service";
import { TranslateBlueprintResponse } from "../../../../../../lib/index";
import { ContentLocaleService } from "../../services/content-locale.service";
import { exactDate, relativeDate } from "../../utils/relative-date";

/** The action a visitor's eye should land on first in the "Build it" panel. */
export type LeadAction = "copy" | "editor";

const BACK_TO_DISCOVER = $localize`:blueprintDetails.backToDiscover:Back to Discover`;
const BACK_TO_PROFILE = $localize`:blueprintDetails.backToProfile:Back to Profile`;

@Component({
  selector: "app-blueprint-details-page",
  templateUrl: "./blueprint-details-page.component.html",
  styleUrls: ["./blueprint-details-page.component.css"],
  standalone: false,
})
export class BlueprintDetailsPageComponent implements OnInit {
  @ViewChild("versionHistoryDialog")
  versionHistoryDialog!: VersionHistoryDialogComponent;

  /**
   * Which action leads for a visitor. One line to change: the template lays
   * the panel out from it, and the other becomes a secondary button.
   */
  static readonly VISITOR_LEAD_ACTION: LeadAction = "copy";

  /**
   * The author came back to work on it, so the editor leads for them whatever
   * leads for a visitor.
   */
  get leadAction(): LeadAction {
    return this.details?.ownedByMe
      ? "editor"
      : BlueprintDetailsPageComponent.VISITOR_LEAD_ACTION;
  }

  /** "yesterday", "3 months ago"; the date itself is the tooltip. */
  get dateLabel(): string {
    return relativeDate(this.details?.createdAt, this.locale);
  }

  get dateTitle(): string {
    return exactDate(this.details?.createdAt);
  }

  /** Where the login page sends a visitor back to: this blueprint. */
  get returnToPath(): string {
    return this.details == null ? "/discover" : `/blueprint/${this.details.id}`;
  }

  // ---- "You might also like": a row that scrolls, with buttons ----
  @ViewChild("relatedRow") relatedRow?: ElementRef<HTMLElement>;
  relatedOverflows = false;
  relatedAtStart = true;
  relatedAtEnd = false;

  /** Reads the row's scroll position into the three flags the buttons bind. */
  @HostListener("window:resize")
  measureRelated(): void {
    const row = this.relatedRow?.nativeElement;
    if (row == null) return;
    const max = row.scrollWidth - row.clientWidth;
    this.relatedOverflows = max > 1;
    this.relatedAtStart = row.scrollLeft <= 1;
    this.relatedAtEnd = row.scrollLeft >= max - 1;
  }

  /** One screenful of cards back (-1) or on (1), less a sliver so the eye keeps its place. */
  scrollRelated(direction: -1 | 1): void {
    const row = this.relatedRow?.nativeElement;
    if (row == null) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollBy({
      left: direction * row.clientWidth * 0.85,
      behavior: reduced ? "auto" : "smooth",
    });
  }

  details: BlueprintDetailsResponse | null = null;
  blueprintId: string | null = null;
  loading = true;
  notFound = false;
  loadError = false;
  relatedBlueprints: BlueprintListItem[] = [];

  // The spec sheet: null until it arrives, and it may never arrive (it is a
  // second request, and a failure leaves the page without the section rather
  // than with an error — the preview and the actions are the page).
  summary: BlueprintSummaryResponse | null = null;
  summaryExpanded = false;
  readonly formatMass = formatMassKg;

  // Enough rows to characterise the build at a glance; the rest unfold. Most
  // blueprints list 10–30 distinct buildings, the long tail is wire and tile.
  static readonly SUMMARY_PREVIEW_ROWS = 10;

  get visibleSummaryBuildings() {
    const buildings = this.summary?.buildings ?? [];
    return this.summaryExpanded
      ? buildings
      : buildings.slice(0, BlueprintDetailsPageComponent.SUMMARY_PREVIEW_ROWS);
  }

  get hiddenSummaryBuildingCount(): number {
    return Math.max(
      0,
      (this.summary?.buildings.length ?? 0) -
        BlueprintDetailsPageComponent.SUMMARY_PREVIEW_ROWS,
    );
  }

  get hasSummary(): boolean {
    return (this.summary?.buildingCount ?? 0) > 0;
  }

  backLink: any[] = ["/discover"];
  backLabel = BACK_TO_DISCOVER;

  readonly categoryTooltip = categoryTooltip;
  readonly subcategoryTooltip = subcategoryTooltip;
  readonly categoryLabel = categoryLabel;
  readonly subcategoryLabel = subcategoryLabel;
  readonly dlcTooltip = dlcTooltip;
  readonly baseGameTooltip = baseGameTooltip;
  readonly dlcLabel = dlcLabel;
  readonly moddedTooltip = moddedTooltip;
  readonly modChipTooltip = modChipTooltip;
  readonly roomTooltip = roomTooltip;
  readonly roomTypeLabel = roomTypeLabel;

  // [] is a fact ("needs no DLC"); absent is not — blueprints saved before
  // requirements were derived must not claim to be base game.
  get isBaseGame(): boolean {
    return this.details?.requiredDlcs?.length === 0;
  }

  private pendingFragment: string | null = null;
  private readonly modTitles = new Map<string, string>();

  constructor(
    private route: ActivatedRoute,
    private location: Location,
    private router: Router,
    private blueprintService: BlueprintService,
    private messageService: MessageService,
    private modsService: ModsService,
    private translationService: TranslationService,
    public authService: AuthenticationService,
    private contentLocaleService: ContentLocaleService,
    private titleService: Title,
    @Inject(LOCALE_ID) private locale: string,
  ) {}

  // Only shown when logged in (the translate endpoint requires auth — an
  // anonymous click would just fail) and when the description's detected
  // language is known and differs from the viewer's own — nearly all traffic
  // (English viewer, English description) never sees the button.
  get showTranslateButton(): boolean {
    const sourceLang = this.details?.sourceLang;
    return (
      this.loggedIn &&
      this.details?.translationEnabled === true &&
      sourceLang != null &&
      !this.translationService.matchesViewerLang(sourceLang)
    );
  }

  /**
   * The heading. `details.name` stays the authored title and is what the
   * download filename, the delete confirmation and the publish toasts use —
   * those are about the author's own blueprint, not about what this reader is
   * shown.
   */
  get displayTitle(): string {
    return this.details?.displayName ?? this.details?.name ?? "";
  }

  /**
   * The language the title was written in ("Portuguese"), or "" when detection
   * was never confident — which of the template's two complete disclosure
   * sentences to render.
   */
  get translatedFromLabel(): string {
    return this.contentLocaleService.labelFor(this.details?.nameSourceLang);
  }

  /**
   * The ambient entry point (§2.7): a reader who is looking at a machine
   * translation is exactly the reader who wants to know where that setting
   * lives. Opens the picker mounted in the site nav.
   */
  openLanguagePicker(): void {
    this.contentLocaleService.openPicker();
  }

  translating = false;
  translation: TranslateBlueprintResponse | null = null;
  showingTranslation = false;

  translateDescription() {
    if (this.details == null || this.translating) return;
    if (this.translation != null) {
      this.showingTranslation = true;
      return;
    }
    // Captured so a late response can't land on a blueprint the viewer has
    // since navigated away from (switchMap cancels the details fetch, not
    // this subscription).
    const blueprintId = this.details.id;
    this.translating = true;
    this.translationService.translateBlueprint(blueprintId).subscribe({
      next: (response) => {
        if (this.details?.id !== blueprintId) return;
        this.translating = false;
        this.translation = response;
        this.showingTranslation = true;
      },
      error: () => {
        if (this.details?.id !== blueprintId) return;
        this.translating = false;
        this.messageService.add({
          severity: "error",
          summary: $localize`:translateError:Could not translate description`,
        });
      },
    });
  }

  showOriginalDescription() {
    this.showingTranslation = false;
  }

  // Complete singular/plural messages (not a conditional suffix) so
  // translators control each form
  get nbForksString() {
    return (this.details?.nbForks ?? 0) === 1
      ? $localize`:forkSingular:fork`
      : $localize`:forkPlural:forks`;
  }

  get nbViewsString() {
    return (this.details?.nbViews ?? 0) === 1
      ? $localize`:viewSingular:view`
      : $localize`:viewPlural:views`;
  }

  get nbDownloadsString() {
    return (this.details?.nbDownloads ?? 0) === 1
      ? $localize`:downloadSingular:download`
      : $localize`:downloadPlural:downloads`;
  }

  ngOnInit() {
    this.modsService.getMods().subscribe({
      next: (mods) => {
        for (const mod of mods) this.modTitles.set(mod.id, mod.title);
      },
      error: () => undefined,
    });

    this.route.paramMap
      .pipe(
        tap(() => this.updateBackLink()),
        switchMap((params) => this.load(params.get("id"))),
      )
      .subscribe((details) => {
        if (details == null) return;
        this.details = details;
        this.blueprintId = details.id;
        this.loading = false;
        // The tab, history and a bookmark name the blueprint, not the site.
        this.titleService.setTitle(
          `${this.displayTitle} · Blueprint Not Included`,
        );
        this.loadRelatedBlueprints(details.id);
        this.loadSummary(details.id);
      });

    this.route.fragment.subscribe((fragment) => {
      this.pendingFragment = fragment;
    });
  }

  modTitle(id: string): string {
    return this.modTitles.get(id) ?? id;
  }

  scrollToFragment() {
    if (this.pendingFragment == null) return;
    const target = document.getElementById(this.pendingFragment);
    if (target != null) target.scrollIntoView({ block: "center" });
    this.pendingFragment = null;
  }

  private updateBackLink() {
    const state = this.location.getState() as { fromProfile?: string } | null;
    if (state?.fromProfile) {
      this.backLink = ["/profile", state.fromProfile];
      this.backLabel = BACK_TO_PROFILE;
    } else {
      this.backLink = ["/discover"];
      this.backLabel = BACK_TO_DISCOVER;
    }
  }

  private load(id: string | null): Observable<BlueprintDetailsResponse | null> {
    this.details = null;
    this.blueprintId = null;
    this.notFound = false;
    this.loadError = false;
    this.previewFailed = false;
    this.publishWorking = false;
    this.deleteWorking = false;
    this.relatedBlueprints = [];
    this.relatedOverflows = false;
    this.relatedAtStart = true;
    this.relatedAtEnd = false;
    this.summary = null;
    this.summaryExpanded = false;
    this.translating = false;
    this.translation = null;
    this.showingTranslation = false;

    if (id == null) {
      this.loading = false;
      return EMPTY;
    }

    this.loading = true;
    return this.blueprintService.getBlueprintDetails(id).pipe(
      catchError((err) => {
        // 400 is an id that can never exist (an old or mangled link): to the
        // reader that is the same as a removed blueprint, not a retry.
        if (err?.status === 404 || err?.status === 400) this.notFound = true;
        else this.loadError = true;
        this.loading = false;
        return EMPTY;
      }),
    );
  }

  private loadSummary(id: string) {
    this.blueprintService.getBlueprintSummary(id).subscribe({
      next: (summary) => {
        // A late response for a blueprint the reader has since left.
        if (this.details?.id !== id) return;
        this.summary = summary;
      },
      error: (err) => console.warn("Failed to load blueprint summary", err),
    });
  }

  // Decoration on the page — a failure here must never surface an error to
  // the user, the shelf just stays empty.
  private loadRelatedBlueprints(id: string) {
    this.blueprintService.getRelatedBlueprints(id).subscribe({
      next: (response) => {
        this.relatedBlueprints = response.blueprints;
        // After the cards are in the row, so it has its real width.
        setTimeout(() => this.measureRelated());
      },
      error: (err) => console.warn("Failed to load related blueprints", err),
    });
  }

  get loggedIn() {
    return this.authService.isLoggedIn();
  }

  // Fresh aggregate from the rate endpoint — keep hero stars in sync
  onRated(response: BlueprintRateResponse) {
    if (this.details == null) return;
    this.details.rating = response.rating;
    this.details.nbRatings = response.nbRatings;
    this.details.myRating = response.myRating;
  }

  hasRealThumbnail(): boolean {
    return (
      this.details != null &&
      this.details.thumbnail !== "svg" &&
      this.details.thumbnail !== "svg_nothing"
    );
  }

  /** Falls back to the legacy inline thumbnail when the server render 404s/errors. */
  previewFailed = false;

  heroPreviewUrl(): string {
    return previewImageUrl(
      this.details?.id,
      "hero.webp",
      this.details?.modifiedAt,
    );
  }

  /** The card and the hero are one render at two sizes (preview-image-service). */
  heroSrcset(): string {
    const card = previewImageUrl(
      this.details?.id,
      "card.webp",
      this.details?.modifiedAt,
    );
    return `${card} 480w, ${this.heroPreviewUrl()} 1200w`;
  }

  openVersionHistory() {
    if (this.details == null) return;
    this.versionHistoryDialog.showDialog(
      this.details.id,
      this.details.ownedByMe,
    );
  }

  get shareTitle(): string {
    return this.details?.isPublished === false
      ? $localize`:shareDraftHint:Publish to share`
      : "";
  }

  // Same URL the in-game mod fetches by id (records its own download counter
  // server-side) — exposed as the button's href so curl/scripts can hit it
  // directly. Anonymous requests 404 on drafts, same as the details page
  // itself, so this only ever works where it's safe to.
  get downloadUrl(): string {
    return this.details == null
      ? ""
      : `/api/getblueprintmod/${this.details.id}`;
  }

  get downloadFileName(): string {
    return this.details == null
      ? ""
      : sanitize(this.details.name) + ".blueprint";
  }

  downloadWorking = false;

  // Intercepted so the browser click still goes through the authenticated
  // client-side export (needed for an owner viewing their own draft, which
  // the plain href above can't reach) — see downloadUrl.
  downloadBlueprint(event: Event) {
    event.preventDefault();
    if (this.details == null || this.downloadWorking) return;
    this.downloadWorking = true;
    this.blueprintService
      .downloadBlueprintFile(this.details.id, this.details.name)
      .pipe(finalize(() => (this.downloadWorking = false)))
      .subscribe({
        error: () => {
          this.messageService.add({
            severity: "error",
            summary: $localize`:downloadError:Could not download blueprint`,
          });
        },
      });
  }

  copyWorking = false;

  // The mod's share-string, straight to the clipboard: Ctrl+V in game places it.
  copyShareString() {
    if (this.details == null || this.copyWorking) return;
    this.copyWorking = true;
    this.blueprintService
      .copySavedBlueprintShareString(this.details.id)
      .then(() => {
        this.messageService.add({
          severity: "success",
          summary: $localize`:shareStringCopied:Blueprint copied`,
          detail: $localize`:shareStringCopiedDetail:Paste it into the game with the Blueprints mod (Ctrl+V)`,
        });
      })
      .catch((error: unknown) => {
        // The copy fetches the blueprint before it writes the clipboard, so a
        // failure is not always the browser's doing. Blaming clipboard
        // permissions for a 404 would send the reader to fix the wrong thing.
        this.messageService.add({
          severity: "error",
          summary: $localize`:shareStringCopyError:Could not copy blueprint`,
          detail:
            error instanceof HttpErrorResponse
              ? $localize`:shareStringCopyFetchErrorDetail:The blueprint could not be loaded. Try again in a moment.`
              : $localize`:shareStringCopyErrorDetail:Your browser did not allow writing to the clipboard`,
        });
      })
      .finally(() => (this.copyWorking = false));
  }

  publishWorking = false;

  togglePublish(publish: boolean) {
    if (this.details == null || this.publishWorking) return;
    const details = this.details;
    this.publishWorking = true;
    this.blueprintService
      .setPublished(details.id, publish)
      .pipe(finalize(() => (this.publishWorking = false)))
      .subscribe({
        next: (response) => {
          details.isPublished = response.isPublished;
          this.messageService.add({
            severity: "success",
            summary: publish
              ? $localize`:publishToast:${details.name} published! It's now visible to everyone`
              : $localize`:unpublishToast:${details.name} moved back to drafts`,
          });
        },
        error: () => {
          this.messageService.add({
            severity: "error",
            summary: publish
              ? $localize`:publishError:Could not publish blueprint`
              : $localize`:unpublishError:Could not unpublish blueprint`,
          });
        },
      });
  }

  deleteWorking = false;

  // Soft-delete server-side, but there's no undo path exposed to users, so
  // this is presented (confirm copy, redirect away) as permanent.
  deleteBlueprint() {
    if (this.details == null || this.deleteWorking) return;
    const confirmed = window.confirm(
      $localize`:deleteConfirm:Delete "${this.details.name}"? This cannot be undone.`,
    );
    if (!confirmed) return;

    const details = this.details;
    const returnLink = this.backLink;
    this.deleteWorking = true;
    this.blueprintService
      .deleteBlueprint(details.id)
      .pipe(finalize(() => (this.deleteWorking = false)))
      .subscribe({
        next: () => {
          this.messageService.add({
            severity: "success",
            summary: $localize`:deleteToast:${details.name} deleted`,
          });
          this.router.navigate(returnLink);
        },
        error: () => {
          this.messageService.add({
            severity: "error",
            summary: $localize`:deleteError:Could not delete blueprint`,
          });
        },
      });
  }
}
