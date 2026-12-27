import {
  Component,
  OnInit,
  OnDestroy,
  HostListener,
  ViewChild,
} from "@angular/core";
import { Title } from "@angular/platform-browser";
import {
  BlueprintListItem,
  BlueprintListResponse,
  BlueprintFacetsResponse,
  CATEGORIES,
  SUBCATEGORIES,
  ROOM_TYPE_IDS,
  DLC_LABELS,
  dlcLabel,
} from "../../../../../../lib/index";
import { ROOM_TYPE_LABELS, roomTypeLabel } from "../../utils/room-labels";
import { categoryLabel, subcategoryLabel } from "../../utils/category-labels";
import {
  BlueprintService,
  BlueprintSort,
} from "src/app/module-blueprint/services/blueprint-service";
import { AuthenticationService } from "src/app/module-blueprint/services/authentification-service";
import { UserService } from "src/app/module-blueprint/services/user-service";
import { ActivatedRoute, ParamMap, Router } from "@angular/router";
import { Subject, Subscription } from "rxjs";
import { debounceTime } from "rxjs/operators";
import { DialogAboutComponent } from "../dialogs/dialog-about/dialog-about.component";
import { OpenBlueprintBoxComponent } from "../open-blueprint-box/open-blueprint-box.component";
import { resolveSearchPaste } from "../open-blueprint-box/open-blueprint-target";
import { PendingImportService } from "../../services/pending-import.service";
import { FeedbackDialogComponent } from "../dialogs/feedback-dialog/feedback-dialog.component";

const LOADING_STR = $localize`Loading...`;
const NO_RESULTS_STR = $localize`:browse.noResults:No Results`;
// Shown instead of NO_RESULTS_STR when the empty page is filter-driven,
// distinct from "no blueprints have ever been uploaded" (see activeFilterChips
// bar below — the sidebar can be scrolled out of view, so this and the chip
// bar are the only clue a filter combination is too narrow).
// Bounds the auto-fill loop (see fillViewport). 10 pages is far more than any
// viewport needs; hitting it means something else is wrong.
const MAX_AUTO_FILLS = 10;

const NO_RESULTS_FILTERED_STR = $localize`:browse.noResultsFiltered:No blueprints match these filters`;

interface ActiveFilterChip {
  key: string;
  label: string;
  ariaLabel: string;
  remove: () => void;
  /** Styles the chip as an exclusion ("hide this") rather than a restriction
   * ("show only this") so the two read as visually distinct in the bar. */
  exclude?: boolean;
}

/** Grid fade-out duration when the list context changes (ms); must match the
 * .blueprint-grid transition in the component CSS. */
const LIST_FADE_OUT_MS = 160;
/** Once loading placeholders are visible, keep them at least this long so a
 * fast response can't flash them for a single frame. */
const MIN_PLACEHOLDER_MS = 300;

/** Default Discover sort — "new but also good". Omitted from the URL (a bare
 * /discover shows trending) and used as the fallback when the sort param is
 * absent or invalid. */
const DEFAULT_SORT: BlueprintSort = "trending";

/** The tabs above the list: the sorts, and the archive, which is one account's
 * blueprints rather than an order. It shares the sort's place in the URL. */
type BrowseTab = BlueprintSort | "archive";

/** The account that owns what was imported from the original site
 * (app/api/legacy-archive.ts; the id is fixed). */
const ARCHIVE_USER_ID = "5dbc1e400000000000000001";

@Component({
  selector: "app-browse-page",
  templateUrl: "./browse-page.component.html",
  styleUrls: ["./browse-page.component.css"],
  standalone: false,
})
export class BrowsePageComponent implements OnInit, OnDestroy {
  @ViewChild("aboutDialog") aboutDialog!: DialogAboutComponent;
  // Absent in a spec that does not declare the box; every use allows for it.
  @ViewChild("openBox") openBox?: OpenBlueprintBoxComponent;

  /** The "Open a blueprint" box is folded away until asked for. */
  openBoxShown = false;

  toggleOpenBox(): void {
    this.openBoxShown = !this.openBoxShown;
    // After the panel is unhidden, so the field can take the focus.
    if (this.openBoxShown) setTimeout(() => this.openBox?.focus());
  }

  /**
   * A dropped file was refused. The reason is printed in the box, which is
   * folded away and, for a reader who has scrolled, off the top of the
   * screen: unfold it and bring it into view.
   */
  showOpenBoxError(): void {
    this.openBoxShown = true;
    // After the panel is unhidden and the message rendered.
    setTimeout(() =>
      this.openBox?.host.nativeElement.scrollIntoView?.({
        block: "center",
        behavior: "smooth",
      }),
    );
  }

  // ---- a file dropped anywhere on the page ----
  // The box used to be the only drop target, and it is now folded away. The
  // window listens instead, so "drag the file onto the site" works wherever
  // it lands. Only drags that carry files are claimed: dragging a link or a
  // selection across the page is none of this page's business.
  fileDragging = false;
  // dragenter and dragleave fire for every element crossed; the veil goes
  // when the count of entered-and-not-left elements returns to zero.
  private dragDepth = 0;

  private static carriesFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }

  @HostListener("window:dragenter", ["$event"])
  onWindowDragEnter(event: DragEvent): void {
    if (!BrowsePageComponent.carriesFiles(event)) return;
    this.dragDepth++;
    this.fileDragging = true;
  }

  @HostListener("window:dragover", ["$event"])
  onWindowDragOver(event: DragEvent): void {
    if (!BrowsePageComponent.carriesFiles(event)) return;
    // Without this the browser navigates to the dropped file.
    event.preventDefault();
  }

  @HostListener("window:dragleave", ["$event"])
  onWindowDragLeave(event: DragEvent): void {
    if (!BrowsePageComponent.carriesFiles(event)) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) this.fileDragging = false;
  }

  @HostListener("window:drop", ["$event"])
  onWindowDrop(event: DragEvent): void {
    this.dragDepth = 0;
    this.fileDragging = false;
    if (!BrowsePageComponent.carriesFiles(event)) return;
    event.preventDefault();
    this.openBox?.openFiles(event.dataTransfer?.files ?? null);
  }

  /**
   * A link or a share string pasted into the search field is somebody trying
   * to open that blueprint, not to search for its address. Ordinary words fall
   * through to the search untouched.
   */
  onSearchPaste(event: ClipboardEvent): void {
    const pasted = event.clipboardData?.getData("text") ?? "";
    const target = resolveSearchPaste(pasted);
    if (target == null) return;
    event.preventDefault();
    if (target.kind === "saved") {
      this.router.navigate(["/blueprint", target.id]);
      return;
    }
    this.pendingImport.set(target.text);
    this.router.navigate(["/editor"]);
  }

  @ViewChild("feedbackDialog") feedbackDialog!: FeedbackDialogComponent;

  blueprintListItems: BlueprintListItem[] = [];
  working = true;
  noMoreBlueprints = false;
  loadError = false;
  // null = first page ("older than now" server-side). A concrete Date.now()
  // here would make every page-1 URL unique and defeat the CDN cache.
  oldestDate: Date | null = null;
  filterName = "";
  /** Selected DLC ids; empty = no DLC restriction. Multi-select: the server
   * matches blueprints requiring ANY of them ($in). */
  filterDlcs: string[] = [];
  /** DLC ids to hide; empty = no exclusion. Multi-select: the server excludes
   * blueprints requiring ANY of them ($nin). Persisted server-side as an
   * account preference once the user actually toggles one — never applied
   * until then, and never for a logged-out visitor. */
  excludeDlcs: string[] = [];
  /** True once the current URL has been read and it carried an explicit
   * excludeDlc param (even an empty one) — an explicit param always wins over
   * the stored account preference, so this gates whether ngOnInit applies it. */
  private excludeDlcParamPresent = false;
  /** Group identical copies in search results (§2.5). On by default: the
   * corpus is ~47% exact duplicates, so an uncollapsed query for a popular
   * build is a wall of the same thing. Only meaningful while searching. */
  collapseDuplicates = true;
  filterCategory: string | null = null;
  filterSubcategory: string | null = null;
  filterModded: boolean | null = null;
  filterForkedFrom: string | null = null;
  filterRooms: string | null = null;
  remaining = 0;
  sort: BrowseTab = DEFAULT_SORT;
  skipCount = 0;
  /** Consecutive auto-fills since the last reset. Bounds the "keep loading
   * until the viewport overflows" loop so a page that somehow never grows
   * cannot walk the whole corpus one request at a time. */
  private autoFillCount = 0;
  private requestId = 0;
  /** Advisory sidebar counts; null when not yet loaded or the request
   * failed — the sidebar renders unfiltered/enabled either way. */
  facetCounts: BlueprintFacetsResponse | null = null;
  private facetRequestId = 0;
  // The filters the last facets request was made for (null: none, or it
  // failed). See fetchFacetCounts.
  private facetRequestKey: string | null = null;

  viewMode: "discover" | "feed" = "discover";
  followingCount = 0;
  /** mobile-only: whether the facet sidebar disclosure is open */
  filtersOpen = false;

  /** true while the grid fades out during a list-context switch */
  listSwitching = false;
  private switchTimer: ReturnType<typeof setTimeout> | null = null;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pending deferred auto-fill check; at most one is ever queued. */
  private autoFillTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingResponse: BlueprintListResponse | null = null;
  private pendingError = false;
  private awaitingFade = false;
  private placeholdersShownAt = 0;

  readonly sortOptions: { label: string; value: BrowseTab }[] = [
    // Trending is the default (DEFAULT_SORT) — listed first.
    { label: $localize`:browse.sortTrending:Trending`, value: "trending" },
    { label: $localize`:browse.sortNewest:Newest`, value: "recent" },
    { label: $localize`:browse.sortTopRated:Top rated`, value: "popular" },
    {
      label: $localize`:browse.sortMostForked:Most forked`,
      value: "mostForked",
    },
    {
      label: $localize`:browse.sortMostViewed:Most viewed`,
      value: "mostViewed",
    },
    {
      label: $localize`:browse.sortMostDownloaded:Most downloaded`,
      value: "mostDownloaded",
    },
    { label: $localize`:browse.archive:From the archive`, value: "archive" },
  ];

  // Labels come from lib (checked against the game's own strings), never from
  // pack names written out here. Ordered by label so the sidebar reads
  // alphabetically rather than by Klei's id numbering.
  readonly dlcOptions: { label: string; value: string }[] = Object.keys(
    DLC_LABELS,
  )
    .map((id) => ({ label: dlcLabel(id), value: id }))
    .sort((a, b) => a.label.localeCompare(b.label));
  readonly categoryOptions = [
    { label: $localize`:browse.allCategories:All categories`, value: null },
    ...CATEGORIES.map((c) => ({ label: categoryLabel(c), value: c })),
  ];
  readonly roomOptions: { label: string; value: string | null }[] = [
    { label: $localize`:browse.allRooms:All rooms`, value: null },
    ...ROOM_TYPE_IDS.map((id) => ({
      label: ROOM_TYPE_LABELS[id],
      value: id as string,
    })).sort((a, b) => a.label.localeCompare(b.label)),
  ];

  // Cards stagger in by position within each page of 12, 25ms apart, and the
  // stagger stops growing after the first row or so: past ~150ms it stops
  // reading as one arrival and starts reading as waiting.
  enterDelay(index: number): string {
    return `${Math.min(index % 12, 6) * 25}ms`;
  }

  get subcategoryOptions(): { label: string; value: string | null }[] {
    if (!this.filterCategory) return [];
    const subs =
      SUBCATEGORIES[this.filterCategory as keyof typeof SUBCATEGORIES] ?? [];
    return [
      { label: $localize`:browse.allSubcategories:All`, value: null },
      ...(subs as readonly string[]).map((s) => ({
        label: subcategoryLabel(s),
        value: s,
      })),
    ];
  }

  filterNameSubject = new Subject<string>();
  filterFacetSubject = new Subject<void>();
  private filterSubs = new Subscription();

  loadingBlueprintItem: BlueprintListItem;
  nothingBlueprintItem: BlueprintListItem;

  constructor(
    private blueprintService: BlueprintService,
    private authService: AuthenticationService,
    private userService: UserService,
    private route: ActivatedRoute,
    private router: Router,
    private titleService: Title,
    private pendingImport: PendingImportService,
  ) {
    const tempDate = new Date();
    this.loadingBlueprintItem = {
      id: null as any,
      name: LOADING_STR,
      ownerId: "",
      ownerName: LOADING_STR,
      createdAt: tempDate,
      modifiedAt: tempDate,
      thumbnail: "svg",
      isPublished: true,
      nbRatings: 0,
      rating: 0,
      commentCount: 0,
      nbForks: 0,
      nbViews: 0,
      nbDownloads: 0,
    };

    this.nothingBlueprintItem = {
      id: null as any,
      name: NO_RESULTS_STR,
      ownerId: "",
      ownerName: "",
      createdAt: tempDate,
      modifiedAt: tempDate,
      thumbnail: "svg_nothing",
      isPublished: true,
      nbRatings: 0,
      rating: 0,
      commentCount: 0,
      nbForks: 0,
      nbViews: 0,
      nbDownloads: 0,
    };

    this.filterSubs.add(
      this.filterNameSubject.pipe(debounceTime(600)).subscribe(() => {
        this.applyFiltersToUrl();
        this.transitionList();
      }),
    );

    this.filterSubs.add(
      this.filterFacetSubject.pipe(debounceTime(0)).subscribe(() => {
        this.applyFiltersToUrl();
        this.transitionList();
      }),
    );
  }

  private initialized = false;
  private paramsSub?: Subscription;

  ngOnInit() {
    this.titleService.setTitle(
      $localize`:browse.documentTitle:Browse blueprints · Blueprint Not Included`,
    );
    // Subscribe (not snapshot): badge links on cards navigate to /discover
    // with new params while this component is already active, so the same
    // instance must react. Our own applyFiltersToUrl writes come back
    // through here too — readFiltersFromParams reports them as unchanged,
    // which prevents a duplicate fetch.
    this.paramsSub = this.route.queryParamMap.subscribe((params) => {
      const changed = this.readFiltersFromParams(params);
      if (!this.initialized) {
        this.initialized = true;
        this.appendLoading();
        this.getBlueprints();
        this.fetchFacetCounts();
      } else if (changed) {
        this.transitionList();
      }
    });

    if (this.loggedIn) {
      const me = this.authService.getUserDetails()?.username;
      if (me) {
        this.userService.getProfile(me).subscribe({
          next: (profile) => (this.followingCount = profile.followingCount),
          error: () => {},
        });
      }

      // An explicit URL param always beats the stored preference — only
      // fetch it when the URL didn't already decide. Never fetched at all
      // for a logged-out visitor.
      if (!this.excludeDlcParamPresent) {
        this.userService.getDlcPreferences().subscribe({
          next: (prefs) => {
            if (this.excludeDlcParamPresent || prefs.excludedDlcs.length === 0)
              return;
            this.excludeDlcs = prefs.excludedDlcs.filter(
              (id) => !this.filterDlcs.includes(id),
            );
            if (this.excludeDlcs.length > 0) this.transitionList();
          },
          error: () => {},
        });
      }
    }
  }

  setViewMode(mode: "discover" | "feed") {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.transitionList();
  }

  ngOnDestroy() {
    this.paramsSub?.unsubscribe();
    // Unsubscribe, not complete(): debounceTime emits a pending value on
    // completion, which would apply a filter change after the page is gone
    this.filterSubs.unsubscribe();
    if (this.switchTimer) clearTimeout(this.switchTimer);
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
    if (this.autoFillTimer) clearTimeout(this.autoFillTimer);
  }

  /**
   * Swap the list to a new context (sort/tab/filter change) without an
   * instantaneous redraw: the grid fades out while the request runs in
   * parallel. If the response beats the fade it is applied at fade-end (no
   * placeholder flash); otherwise placeholders show and stay for a minimum
   * dwell. Reduced-motion users get the old immediate swap.
   */
  private transitionList() {
    this.resetPaging();
    this.fetchFacetCounts();
    if (this.prefersReducedMotion()) {
      this.blueprintListItems = [];
      this.appendLoading();
      this.getBlueprints();
      return;
    }
    this.listSwitching = true;
    this.awaitingFade = true;
    this.pendingResponse = null;
    this.pendingError = false;
    if (this.dwellTimer) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }
    this.getBlueprints();
    if (this.switchTimer) clearTimeout(this.switchTimer);
    this.switchTimer = setTimeout(() => this.finishFadeOut(), LIST_FADE_OUT_MS);
  }

  private finishFadeOut() {
    this.switchTimer = null;
    this.awaitingFade = false;
    this.listSwitching = false;
    this.blueprintListItems = [];
    if (this.pendingResponse) {
      const response = this.pendingResponse;
      this.pendingResponse = null;
      this.handleGetBlueprints(response);
    } else if (this.pendingError) {
      this.pendingError = false;
      this.handleError();
    } else {
      this.appendLoading();
    }
  }

  private resetPaging() {
    // null = first page; a concrete Date.now() would make every page-1 URL
    // unique and defeat the CDN cache (see the field comment)
    this.oldestDate = null;
    this.skipCount = 0;
    this.autoFillCount = 0;
    this.noMoreBlueprints = false;
    this.working = true;
    this.remaining = 0;
    this.loadError = false;
  }

  private prefersReducedMotion(): boolean {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /** Sync filter state from URL params; true if anything changed. */
  private readFiltersFromParams(params: ParamMap): boolean {
    const name = params.get("name") ?? "";
    const category = params.get("category");
    const subcategory = params.get("subcategory");
    const rawModded = params.get("modded");
    const modded =
      rawModded === "true" ? true : rawModded === "false" ? false : null;
    const forkedFrom = params.get("forkedFrom");
    // Kept as the raw param (the API accepts a comma list); the select simply
    // shows no selection for a multi-value URL, but the filter still applies.
    const rooms = params.get("rooms");
    // Accepts both ?dlc=A&dlc=B and ?dlc=A,B — we write the CSV form, but a
    // hand-built or shared link may use either.
    const dlcs = params
      .getAll("dlc")
      .flatMap((value) => value.split(","))
      .map((dlcId) => dlcId.trim())
      .filter((dlcId) => dlcId.length > 0);
    const excludeDlcParamPresent = params.has("excludeDlc");
    const excludeDlcs = params
      .getAll("excludeDlc")
      .flatMap((value) => value.split(","))
      .map((dlcId) => dlcId.trim())
      .filter((dlcId) => dlcId.length > 0);
    // Only the opt-out is ever in the URL, so a missing param means "on".
    const collapse = params.get("collapse") !== "false";
    const rawSort = params.get("sort");
    const sort: BrowseTab = this.sortOptions.some(
      (option) => option.value === rawSort,
    )
      ? (rawSort as BrowseTab)
      : DEFAULT_SORT;

    const changed =
      name !== this.filterName ||
      category !== this.filterCategory ||
      subcategory !== this.filterSubcategory ||
      modded !== this.filterModded ||
      forkedFrom !== this.filterForkedFrom ||
      rooms !== this.filterRooms ||
      dlcs.join(",") !== this.filterDlcs.join(",") ||
      excludeDlcs.join(",") !== this.excludeDlcs.join(",") ||
      collapse !== this.collapseDuplicates ||
      sort !== this.sort;

    this.filterName = name;
    this.filterCategory = category;
    this.filterSubcategory = subcategory;
    this.filterModded = modded;
    this.filterForkedFrom = forkedFrom;
    this.filterRooms = rooms;
    this.collapseDuplicates = collapse;
    this.filterDlcs = dlcs;
    this.excludeDlcParamPresent = excludeDlcParamPresent;
    // An explicit param always wins: only overwrite the (possibly
    // preference-loaded) state when the URL actually carried one.
    if (excludeDlcParamPresent) this.excludeDlcs = excludeDlcs;
    this.sort = sort;
    return changed;
  }

  onFacetChange() {
    this.filterSubcategory = null;
    this.filterFacetSubject.next();
  }

  /* sidebar facet clicks — no-ops when the value is already active, then
   * funnel into the same handlers the old dropdowns used */
  selectCategory(value: string | null) {
    if (this.filterCategory === value) return;
    this.filterCategory = value;
    this.onFacetChange();
  }

  isDlcSelected(dlcId: string): boolean {
    return this.filterDlcs.includes(dlcId);
  }

  /** Multi-select: packs are independent, so picking a second one widens the
   * result set ("needs any of these") instead of replacing the first. */
  toggleDlc(dlcId: string) {
    const wasSelected = this.isDlcSelected(dlcId);
    this.filterDlcs = wasSelected
      ? this.filterDlcs.filter((id) => id !== dlcId)
      : [...this.filterDlcs, dlcId];
    // A pack can't be both "show only" and "hide" at once — selecting it here
    // wins and drops it from the exclusion side, persisting that change.
    if (!wasSelected && this.isDlcExcluded(dlcId)) {
      this.excludeDlcs = this.excludeDlcs.filter((id) => id !== dlcId);
      this.persistDlcExclusionPreference();
    }
    // not onFacetChange(): subcategory is scoped to category, not DLC
    this.filterFacetSubject.next();
  }

  clearDlcFilter() {
    if (this.filterDlcs.length === 0) return;
    this.filterDlcs = [];
    this.filterFacetSubject.next();
  }

  readonly dlcLabel = dlcLabel;

  isDlcExcluded(dlcId: string): boolean {
    return this.excludeDlcs.includes(dlcId);
  }

  /** Multi-select, symmetric to toggleDlc. Every call is a real interaction
   * with the exclusion filter, so every call persists the resulting list as
   * the user's account preference (a no-op for a logged-out visitor). */
  toggleExcludeDlc(dlcId: string) {
    const wasExcluded = this.isDlcExcluded(dlcId);
    this.excludeDlcs = wasExcluded
      ? this.excludeDlcs.filter((id) => id !== dlcId)
      : [...this.excludeDlcs, dlcId];
    if (!wasExcluded && this.isDlcSelected(dlcId)) {
      this.filterDlcs = this.filterDlcs.filter((id) => id !== dlcId);
    }
    this.persistDlcExclusionPreference();
    this.filterFacetSubject.next();
  }

  clearExcludeDlcFilter() {
    if (this.excludeDlcs.length === 0) return;
    this.excludeDlcs = [];
    this.persistDlcExclusionPreference();
    this.filterFacetSubject.next();
  }

  /** The two ticks share a row, so each needs a label naming its own intent —
   * the row's pack name alone would read identically on both. */
  dlcIncludeAriaLabel(label: string): string {
    return $localize`:browse.dlcInclude:Show only ${label}`;
  }

  dlcExcludeAriaLabel(label: string): string {
    return $localize`:browse.dlcExclude:Hide ${label}`;
  }
  // The tooltips say the whole sentence the one-word buttons stand for.
  dlcIncludeTitle(label: string): string {
    return $localize`:browse.dlcIncludeTitle:Show only blueprints that need ${label}`;
  }
  dlcExcludeTitle(label: string): string {
    return $localize`:browse.dlcExcludeTitle:Hide blueprints that need ${label}`;
  }

  /** The two DLC filters are one control group in the UI (each pack row carries
   * its own include/exclude tick), so "All" has to reset both sides in a single
   * interaction rather than firing two separate facet changes. */
  get hasAnyDlcFilter(): boolean {
    return this.filterDlcs.length > 0 || this.excludeDlcs.length > 0;
  }

  clearAllDlcFilters() {
    if (!this.hasAnyDlcFilter) return;
    const hadExclusions = this.excludeDlcs.length > 0;
    this.filterDlcs = [];
    this.excludeDlcs = [];
    if (hadExclusions) this.persistDlcExclusionPreference();
    this.filterFacetSubject.next();
  }

  private persistDlcExclusionPreference() {
    if (!this.loggedIn) return;
    this.userService.updateDlcPreferences(this.excludeDlcs).subscribe({
      error: () => {},
    });
  }

  selectSubcategory(value: string | null) {
    if (this.filterSubcategory === value) return;
    this.filterSubcategory = value;
    this.onSubcategoryChange();
  }

  selectRoom(value: string | null) {
    if (this.filterRooms === value) return;
    this.filterRooms = value;
    this.onRoomsChange();
  }

  selectSort(value: BrowseTab) {
    if (this.sort === value) return;
    this.sort = value;
    this.onSortChange();
  }

  clearNameFilter() {
    if (!this.filterName) return;
    this.filterName = "";
    this.filterFacetSubject.next();
  }

  clearModdedFilter() {
    if (this.filterModded == null) return;
    this.filterModded = null;
    this.filterFacetSubject.next();
  }

  get activeFilterCount(): number {
    return (
      [
        this.filterName,
        this.filterCategory,
        this.filterSubcategory,
        this.filterRooms,
        this.filterForkedFrom,
        this.filterModded !== null || null,
      ].filter(Boolean).length +
      this.filterDlcs.length +
      this.excludeDlcs.length
    );
  }

  get hasActiveFilters(): boolean {
    return this.activeFilterCount > 0;
  }

  private removeChipAriaLabel(label: string): string {
    return $localize`:browse remove filter chip aria-label:Remove filter: ${label}`;
  }

  private chip(
    key: string,
    label: string,
    remove: () => void,
    exclude?: boolean,
  ): ActiveFilterChip {
    return {
      key,
      label,
      ariaLabel: this.removeChipAriaLabel(label),
      remove,
      exclude,
    };
  }

  // Pinned above the grid (not the sidebar) so an active filter combination
  // is visible even when the sidebar is scrolled out of view — the sidebar
  // alone left users unable to tell why a narrow combination (e.g. a room
  // that category's buildings never form) returned nothing.
  trackChip(_index: number, chip: ActiveFilterChip): string {
    return chip.key;
  }

  get activeFilterChips(): ActiveFilterChip[] {
    const chips: ActiveFilterChip[] = [];

    if (this.filterName)
      chips.push(
        this.chip(
          "name",
          $localize`:browse filter chip:Search: "${this.filterName}"`,
          () => this.clearNameFilter(),
        ),
      );
    if (this.filterCategory)
      chips.push(
        this.chip("category", categoryLabel(this.filterCategory), () =>
          this.selectCategory(null),
        ),
      );
    if (this.filterSubcategory)
      chips.push(
        this.chip("subcategory", subcategoryLabel(this.filterSubcategory), () =>
          this.selectSubcategory(null),
        ),
      );
    // One chip per pack, each removable on its own — unlike rooms, the sidebar
    // control here really is multi-select, so removing one must not clear the rest.
    for (const dlcId of this.filterDlcs)
      chips.push(
        this.chip(`dlc-${dlcId}`, dlcLabel(dlcId), () => this.toggleDlc(dlcId)),
      );
    // Same one-chip-per-pack shape as the "show only" chips above, styled
    // distinctly (exclude: true) so the two read as opposite intents.
    for (const dlcId of this.excludeDlcs)
      chips.push(
        this.chip(
          `exclude-dlc-${dlcId}`,
          $localize`:browse filter chip:No ${dlcLabel(dlcId)}`,
          () => this.toggleExcludeDlc(dlcId),
          true,
        ),
      );
    if (this.filterModded != null)
      chips.push(
        this.chip(
          "modded",
          this.filterModded
            ? $localize`:browse filter chip:Modded`
            : $localize`:browse filter chip:Base game`,
          () => this.clearModdedFilter(),
        ),
      );
    if (this.filterRooms)
      for (const roomId of this.filterRooms.split(","))
        chips.push(
          this.chip(`room-${roomId}`, roomTypeLabel(roomId), () =>
            // rooms is effectively single-select from the UI (selectRoom
            // replaces, never appends), so removing any one room chip clears
            // the whole rooms filter — matches the only removal semantics
            // the sidebar itself supports.
            this.selectRoom(null),
          ),
        );

    return chips;
  }

  onSubcategoryChange() {
    this.applyFiltersToUrl();
    this.transitionList();
  }

  onRoomsChange() {
    this.applyFiltersToUrl();
    this.transitionList();
  }

  onSortChange() {
    this.applyFiltersToUrl();
    this.transitionList();
  }

  /** Collapse only applies to search results, so the control only appears
   * when there is a query to collapse. */
  get showCollapseToggle(): boolean {
    return this.filterName.trim().length > 0;
  }

  onCollapseChange() {
    // Expanding is a different result set, not a deeper page of this one.
    this.skipCount = 0;
    this.applyFiltersToUrl();
    this.transitionList();
  }

  get loggedIn(): boolean {
    return this.authService.isLoggedIn();
  }

  private applyFiltersToUrl() {
    const queryParams: Record<string, string | null> = {};
    if (this.filterName) queryParams["name"] = this.filterName;
    if (this.filterCategory) queryParams["category"] = this.filterCategory;
    if (this.filterSubcategory)
      queryParams["subcategory"] = this.filterSubcategory;
    if (this.filterModded != null)
      queryParams["modded"] = String(this.filterModded);
    if (this.filterForkedFrom)
      queryParams["forkedFrom"] = this.filterForkedFrom;
    if (this.filterRooms) queryParams["rooms"] = this.filterRooms;
    if (this.filterDlcs.length > 0)
      queryParams["dlc"] = this.filterDlcs.join(",");
    if (this.excludeDlcs.length > 0)
      queryParams["excludeDlc"] = this.excludeDlcs.join(",");
    if (!this.collapseDuplicates) queryParams["collapse"] = "false";
    if (this.sort !== DEFAULT_SORT) queryParams["sort"] = this.sort;
    this.router.navigate([], { queryParams, replaceUrl: true });
  }

  clearFilters() {
    this.filterName = "";
    this.filterCategory = null;
    this.filterSubcategory = null;
    this.filterModded = null;
    this.filterForkedFrom = null;
    this.filterRooms = null;
    this.collapseDuplicates = true;
    this.filterDlcs = [];
    const hadExclusions = this.excludeDlcs.length > 0;
    this.excludeDlcs = [];
    if (hadExclusions) this.persistDlcExclusionPreference();
    this.applyFiltersToUrl();
    this.transitionList();
  }

  @HostListener("window:scroll")
  onWindowScroll() {
    this.maybeLoadMore();
  }

  // A taller window can uncover the bottom of the list without ever firing a
  // scroll event.
  @HostListener("window:resize")
  onWindowResize() {
    this.fillViewport();
  }

  private maybeLoadMore() {
    if (this.noMoreBlueprints || this.working) return;
    const scrolled = window.scrollY + window.innerHeight;
    const total = document.documentElement.scrollHeight;
    if (scrolled > total - 300) this.loadMore();
  }

  /**
   * Scroll events alone cannot start pagination: when a page does not overflow
   * the viewport there is nothing to scroll, so no event ever fires and the
   * list stays stuck on page one. A page is BROWSE_INCREMENT (10) cards in a
   * width-capped 3-column grid, so the document is ~1844px tall — any viewport
   * taller than that (a 4K at 100% scaling, a portrait monitor, a zoomed-out
   * window) reproduces it, as does collapsing duplicates down to fewer rows.
   *
   * Deferred a task so the just-appended cards have been rendered and
   * scrollHeight reflects them; otherwise this measures the previous layout
   * and loads a page too many.
   */
  private fillViewport() {
    if (this.noMoreBlueprints || this.working) return;
    if (this.autoFillCount >= MAX_AUTO_FILLS) return;
    // Coalesced: a burst of resize events must not queue a callback each, or
    // every one of them loads a page. Cleared in ngOnDestroy so a check
    // outliving the component cannot request for it.
    if (this.autoFillTimer) return;
    this.autoFillTimer = setTimeout(() => {
      this.autoFillTimer = null;
      if (this.noMoreBlueprints || this.working) return;
      if (document.documentElement.scrollHeight > window.innerHeight) return;
      this.autoFillCount++;
      this.loadMore();
    });
  }

  isReal(thumbnail: string): boolean {
    return thumbnail !== "svg" && thumbnail !== "svg_nothing";
  }

  /** Whose blueprints to list: everybody's, except on the archive tab. */
  private get ownerFilter(): string | null {
    return this.sort === "archive" ? ARCHIVE_USER_ID : null;
  }

  getBlueprints() {
    this.loadError = false;
    const requestId = ++this.requestId;

    const request$ =
      this.viewMode === "feed"
        ? // feed is always authed (no-store), so a concrete cursor costs nothing
          this.userService.getFeed(this.oldestDate ?? new Date())
        : this.blueprintService.getBlueprints(
            this.oldestDate,
            this.ownerFilter,
            this.filterName.trim() || null,
            this.filterCategory,
            this.filterSubcategory,
            // Best rated first, so what visitors like rises; newest until then.
            this.sort === "archive" ? "popular" : this.sort,
            // Count sorts and name searches both paginate by offset
            this.sort !== "recent" || this.filterName.trim()
              ? this.skipCount
              : undefined,
            this.filterModded,
            this.filterForkedFrom,
            null,
            this.filterRooms,
            this.filterDlcs.length > 0 ? this.filterDlcs.join(",") : null,
            this.excludeDlcs.length > 0 ? this.excludeDlcs.join(",") : null,
            this.collapseDuplicates,
          );

    request$.subscribe({
      next: (r: any) => {
        if (requestId === this.requestId) this.receiveListResponse(r);
      },
      error: () => {
        if (requestId === this.requestId) this.receiveListError();
      },
    });
  }

  /** Sidebar counts, fired in parallel with getBlueprints() (never chained —
   * the list must not wait on counts). Advisory: a failure or a still-in-
   * flight request just leaves facetCounts as-is, so the sidebar renders
   * unfiltered/enabled rather than erroring. Not fetched for the feed tab,
   * which has no sidebar. */
  private fetchFacetCounts() {
    if (this.viewMode === "feed") return;
    const filters = {
      filterUserId: this.ownerFilter,
      filterName: this.filterName.trim() || null,
      filterCategory: this.filterCategory,
      filterSubcategory: this.filterSubcategory,
      filterModded: this.filterModded,
      filterForkedFrom: this.filterForkedFrom,
      filterRooms: this.filterRooms,
      filterDlcs: this.filterDlcs.length > 0 ? this.filterDlcs.join(",") : null,
      filterExcludeDlcs:
        this.excludeDlcs.length > 0 ? this.excludeDlcs.join(",") : null,
    };
    // Counts depend on the filters (and the archive tab, which is one) alone. A change of sort, of the
    // identical-copies toggle or back from the feed tab runs through
    // transitionList too, and would only ask for the answer already on
    // screen (or already on its way).
    const key = JSON.stringify(filters);
    if (key === this.facetRequestKey) return;
    this.facetRequestKey = key;
    const requestId = ++this.facetRequestId;
    this.blueprintService.getBlueprintFacets(filters).subscribe({
      next: (counts) => {
        if (requestId === this.facetRequestId) this.facetCounts = counts;
      },
      error: () => {
        if (requestId !== this.facetRequestId) return;
        // Ask again at the next transition. Until then no counts, which leaves
        // every filter enabled: the old ones answer other filters, or the
        // archive tab, and would disable filters that do have results.
        this.facetRequestKey = null;
        this.facetCounts = null;
      },
    });
  }

  /** null = counts not loaded yet (or the request failed) — every facet
   * button then renders unfiltered/enabled. `value == null` covers the
   * un-scoped "All"/"None" reset rows, which never show a per-item count. */
  facetCount(
    group: "category" | "subcategory" | "rooms" | "dlc",
    value: string | null,
  ): number | null {
    if (value == null || this.facetCounts == null) return null;
    const map =
      group === "category"
        ? this.facetCounts.category
        : group === "subcategory"
          ? this.facetCounts.subcategory
          : group === "rooms"
            ? this.facetCounts.rooms
            : this.facetCounts.requiredDlcs;
    return map[value] ?? 0;
  }

  /** Zero renders dimmed + disabled — except when already selected, so a
   * dead-end filter combination can always be cleared. */
  isFacetEmpty(
    group: "category" | "subcategory" | "rooms" | "dlc",
    value: string | null,
    selected: boolean,
  ): boolean {
    if (selected) return false;
    return this.facetCount(group, value) === 0;
  }

  /** Wraps the count into the button's accessible name ("Spaced Out!, 492
   * blueprints") instead of leaving the bare number in it — the visible
   * `.bni-facet-count` span stays aria-hidden. */
  facetAriaLabel(
    label: string,
    group: "category" | "subcategory" | "rooms" | "dlc",
    value: string | null,
  ): string {
    return this.countAriaLabel(label, this.facetCount(group, value));
  }

  /** The DLC "show only" group's "All" reset row shows `total` — the only
   * un-scoped row with a count, since clearing the DLC filter genuinely
   * means "everything matching the rest of the sidebar". The "hide" group's
   * "None" row deliberately shows nothing (see dlcAllCount vs no equivalent
   * for exclusion). */
  get dlcAllCount(): number | null {
    return this.facetCounts?.total ?? null;
  }

  dlcAllAriaLabel(label: string): string {
    return this.countAriaLabel(label, this.dlcAllCount);
  }

  /** Read-only summary count under DLC — show only: how many blueprints need
   * no pack at all. Not a clickable filter — there is no `dlc=` sentinel for
   * "requires nothing" to toggle on. */
  get baseGameCount(): number | null {
    return this.facetCounts?.baseGame ?? null;
  }

  get baseGameAriaLabel(): string {
    return this.countAriaLabel(
      $localize`:browse.baseGame:Base game`,
      this.baseGameCount,
    );
  }

  private countAriaLabel(label: string, count: number | null): string {
    if (count == null) return label;
    return count === 1
      ? $localize`:browse.facetAriaLabelOne:${label}, 1 blueprint`
      : $localize`:browse.facetAriaLabel:${label}, ${count} blueprints`;
  }

  /** Gate responses through the transition: hold them until the fade-out
   * ends, and give visible placeholders their minimum dwell. */
  private receiveListResponse(response: BlueprintListResponse) {
    if (this.awaitingFade) {
      this.pendingResponse = response;
      return;
    }
    const placeholdersVisible = this.blueprintListItems.includes(
      this.loadingBlueprintItem,
    );
    const dwellLeft = placeholdersVisible
      ? MIN_PLACEHOLDER_MS - (Date.now() - this.placeholdersShownAt)
      : 0;
    if (dwellLeft > 0 && !this.prefersReducedMotion()) {
      const requestId = this.requestId;
      this.dwellTimer = setTimeout(() => {
        this.dwellTimer = null;
        if (requestId === this.requestId) this.handleGetBlueprints(response);
      }, dwellLeft);
      return;
    }
    this.handleGetBlueprints(response);
  }

  private receiveListError() {
    if (this.awaitingFade) {
      this.pendingError = true;
      return;
    }
    this.handleError();
  }

  handleError() {
    this.working = false;
    this.loadError = true;
    this.blueprintListItems = this.blueprintListItems.filter(
      (i) => i !== this.loadingBlueprintItem,
    );
  }

  handleGetBlueprints(response: BlueprintListResponse) {
    this.working = false;
    this.loadError = false;
    // An empty page must not touch the cursor: the server dates `oldest` as
    // "now" when it has nothing, and adopting that would restart pagination
    // from the top and re-append the first page forever.
    if (response.blueprints.length > 0)
      this.oldestDate = new Date(response.oldest);
    // non-"recent" sorts (popular, mostForked) paginate by offset — advance past what we just received
    this.skipCount += response.blueprints.length;
    this.remaining = response.remaining ?? 0;
    if (this.remaining === 0 || response.blueprints.length === 0)
      this.noMoreBlueprints = true;

    this.blueprintListItems = this.blueprintListItems.filter(
      (i) => i !== this.loadingBlueprintItem,
    );
    response.blueprints.forEach((item) => this.blueprintListItems.push(item));

    if (this.blueprintListItems.length === 0) {
      this.nothingBlueprintItem.name = this.hasActiveFilters
        ? NO_RESULTS_FILTERED_STR
        : NO_RESULTS_STR;
      this.blueprintListItems.push(this.nothingBlueprintItem);
    }

    // The page that just landed may still not reach the bottom of the window.
    this.fillViewport();
  }

  loadMore() {
    this.working = true;
    this.appendLoading();
    this.getBlueprints();
  }

  appendLoading() {
    this.placeholdersShownAt = Date.now();
    for (let i = 0; i < 6; i++)
      this.blueprintListItems.push(this.loadingBlueprintItem);
  }
}
