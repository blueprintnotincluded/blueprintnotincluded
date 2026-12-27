import { ComponentFixture, TestBed } from "@angular/core/testing";
import { HttpErrorResponse } from "@angular/common/http";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { By } from "@angular/platform-browser";
import { Location } from "@angular/common";
import { ActivatedRoute, Router, convertToParamMap } from "@angular/router";
import { of, throwError, Subject } from "rxjs";

import { MessageService } from "primeng/api";

import { BlueprintDetailsPageComponent } from "./blueprint-details-page.component";
import { BlueprintService } from "../../services/blueprint-service";
import { AuthenticationService } from "../../services/authentification-service";
import { ModsService } from "../../services/mods-service";
import { TranslationService } from "../../services/translation.service";
import { ContentLocaleService } from "../../services/content-locale.service";
import { PREVIEW_RENDER_VERSION } from "../../../../../../lib/index";

function makeDetails(overrides: any = {}) {
  return {
    id: "bp1",
    name: "Super Coal Generator Setup",
    ownerId: "owner-1",
    ownerName: "alice",
    createdAt: new Date("2026-07-01").toISOString(),
    modifiedAt: new Date("2026-07-01").toISOString(),
    thumbnail: "data:image/png;base64,xyz",
    nbRatings: 2,
    rating: 4.5,
    myRating: null,
    ownedByMe: false,
    commentCount: 3,
    requiredDlcs: ["EXPANSION1_ID"],
    category: "power",
    subcategory: null,
    description: "A tidy coal setup",
    sourceLang: null,
    translationEnabled: true,
    researchTier: null,
    modded: false,
    isPublished: true,
    nbForks: 0,
    nbViews: 0,
    nbDownloads: 0,
    forkedFrom: null,
    ...overrides,
  };
}

function makeSummary(overrides: any = {}) {
  const buildings = Array.from({ length: 12 }, (_, i) => ({
    id: `Building${i}`,
    name: `Building ${i}`,
    count: 12 - i,
    icon: i === 0 ? null : `assets/ui_thumb/building${i}.webp`,
  }));
  return {
    width: 21,
    height: 14,
    buildingCount: 78,
    buildings,
    materials: [
      {
        id: "IronOre",
        name: "Iron Ore",
        mass: 6200,
        icon: "assets/ui_thumb/iron.webp",
      },
      { id: "SandStone", name: "Sandstone", mass: 800, icon: null },
    ],
    ...overrides,
  };
}

describe("BlueprintDetailsPageComponent", () => {
  let component: BlueprintDetailsPageComponent;
  let fixture: ComponentFixture<BlueprintDetailsPageComponent>;
  let blueprintService: any;
  let authService: any;
  let messageService: any;
  let router: any;
  let modsService: any;
  let translationService: any;
  let contentLocaleService: any;

  beforeEach(async () => {
    blueprintService = {
      getBlueprintDetails: vi.fn().mockReturnValue(of(makeDetails())),
      getRelatedBlueprints: vi.fn().mockReturnValue(of({ blueprints: [] })),
      getBlueprintSummary: vi.fn().mockReturnValue(of(makeSummary())),
      downloadBlueprintFile: vi.fn().mockReturnValue(of(undefined)),
      copySavedBlueprintShareString: vi.fn().mockResolvedValue(undefined),
      setPublished: vi.fn().mockReturnValue(of({ isPublished: true })),
      deleteBlueprint: vi.fn().mockReturnValue(of({ deleteBlueprint: "OK" })),
    };
    authService = { isLoggedIn: vi.fn().mockReturnValue(true) };
    messageService = { add: vi.fn() };
    router = { navigate: vi.fn() };
    contentLocaleService = {
      labelFor: (code: string | null) => code ?? "",
      openPicker: vi.fn(),
    };
    modsService = {
      getMods: vi.fn().mockReturnValue(
        of([
          {
            id: "1887986467",
            title: "Smart Pumps",
            buildings: ["FilteredGasPump"],
          },
        ]),
      ),
    };
    translationService = {
      matchesViewerLang: vi.fn().mockReturnValue(true),
      translateBlueprint: vi
        .fn()
        .mockReturnValue(
          of({ description: "translated", sourceLang: "fr", cached: false }),
        ),
    };

    await TestBed.configureTestingModule({
      declarations: [BlueprintDetailsPageComponent],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        { provide: BlueprintService, useValue: blueprintService },
        { provide: AuthenticationService, useValue: authService },
        { provide: MessageService, useValue: messageService },
        { provide: ModsService, useValue: modsService },
        { provide: TranslationService, useValue: translationService },
        { provide: ContentLocaleService, useValue: contentLocaleService },
        { provide: Router, useValue: router },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({ id: "bp1" })),
            fragment: of(null),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
    component = fixture.componentInstance;
  });

  it("names the blueprint in the document title", () => {
    fixture.detectChanges();
    expect(document.title).toBe(
      "Super Coal Generator Setup · Blueprint Not Included",
    );
  });

  it("loads details for the routed blueprint id", () => {
    fixture.detectChanges();

    expect(blueprintService.getBlueprintDetails).toHaveBeenCalledWith("bp1");
    expect(component.details?.name).toBe("Super Coal Generator Setup");
    expect(component.blueprintId).toBe("bp1");
    expect(component.loading).toBe(false);
    expect(component.notFound).toBe(false);
  });

  it("shows not-found when the blueprint does not exist", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      throwError(() => ({ status: 404 })),
    );
    fixture.detectChanges();

    expect(component.notFound).toBe(true);
    expect(component.details).toBe(null);
    expect(component.loading).toBe(false);
  });

  it("shows not-found, not a load error, for a malformed id (400)", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      throwError(() => ({ status: 400 })),
    );
    fixture.detectChanges();

    expect(component.notFound).toBe(true);
    expect(component.loadError).toBe(false);
  });

  it("detects placeholder thumbnails", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ thumbnail: "svg" })),
    );
    fixture.detectChanges();

    expect(component.hasRealThumbnail()).toBe(false);
  });

  it("uses the server-rendered hero preview, falling back to the inline thumbnail on error", () => {
    fixture.detectChanges();

    const img = fixture.debugElement.query(By.css(".details-thumbnail img"));
    expect(img.nativeElement.getAttribute("src")).toBe(
      `/api/blueprints/bp1/preview/hero.webp?v=${new Date(
        "2026-07-01",
      ).getTime()}.${PREVIEW_RENDER_VERSION}`,
    );

    img.triggerEventHandler("error", {});
    fixture.detectChanges();
    expect(img.nativeElement.getAttribute("src")).toBe(
      "data:image/png;base64,xyz",
    );
  });

  it("clears a previous preview failure when switching to a different blueprint", () => {
    const route = TestBed.inject(ActivatedRoute) as any;
    const paramMap$ = new Subject<ReturnType<typeof convertToParamMap>>();
    route.paramMap = paramMap$;

    fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    paramMap$.next(convertToParamMap({ id: "bp1" }));
    fixture.detectChanges();

    let img = fixture.debugElement.query(By.css(".details-thumbnail img"));
    img.triggerEventHandler("error", {});
    fixture.detectChanges();
    expect(component.previewFailed).toBe(true);

    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ id: "bp2", name: "Other Setup" })),
    );
    paramMap$.next(convertToParamMap({ id: "bp2" }));
    fixture.detectChanges();

    expect(component.previewFailed).toBe(false);
    img = fixture.debugElement.query(By.css(".details-thumbnail img"));
    expect(img.nativeElement.getAttribute("src")).toBe(
      `/api/blueprints/bp2/preview/hero.webp?v=${new Date(
        "2026-07-01",
      ).getTime()}.${PREVIEW_RENDER_VERSION}`,
    );
  });

  describe("related blueprints", () => {
    const relatedItem = {
      id: "bp2",
      name: "Related Setup",
      ownerId: "owner-2",
      ownerName: "bob",
      createdAt: new Date("2026-06-01").toISOString(),
      modifiedAt: new Date("2026-06-01").toISOString(),
      thumbnail: "data:image/png;base64,xyz",
      nbRatings: 0,
      rating: 0,
      myRating: null,
      ownedByMe: false,
      commentCount: 0,
      isPublished: true,
      nbForks: 0,
      nbViews: 0,
      nbDownloads: 0,
    };

    it("fetches and renders related blueprints once details load", () => {
      blueprintService.getRelatedBlueprints.mockReturnValue(
        of({ blueprints: [relatedItem] }),
      );
      fixture.detectChanges();

      expect(blueprintService.getRelatedBlueprints).toHaveBeenCalledWith("bp1");
      expect(component.relatedBlueprints).toEqual([relatedItem]);
      const cards = fixture.debugElement.queryAll(
        By.css(".details-related app-blueprint-card"),
      );
      expect(cards.length).toBe(1);
    });

    it("hides the section when there are no related blueprints", () => {
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.css(".details-related"))).toBeNull();
    });

    it("does not blow up the page when the related fetch fails", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      blueprintService.getRelatedBlueprints.mockReturnValue(
        throwError(() => new Error("boom")),
      );

      expect(() => fixture.detectChanges()).not.toThrow();
      expect(component.relatedBlueprints).toEqual([]);
      expect(component.details?.name).toBe("Super Coal Generator Setup");
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  it("renders the details and passes the blueprint id to the comment section", () => {
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.querySelector("h1")?.textContent).toContain(
      "Super Coal Generator Setup",
    );
    expect(el.querySelector("app-comment-section")).toBeTruthy();
    expect(el.textContent).toContain("A tidy coal setup");
  });

  it("renders the forked-from link when forkedFrom is set", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(
        makeDetails({
          forkedFrom: {
            blueprintId: "parent-1",
            blueprintName: "Original Setup",
          },
        }),
      ),
    );
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.textContent).toContain("Forked from");
    expect(el.textContent).toContain("Original Setup");
  });

  it("renders the removed-parent placeholder when the fork's parent is soft-deleted", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(
        makeDetails({
          forkedFrom: { blueprintId: "parent-1", blueprintName: null },
        }),
      ),
    );
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.textContent).toContain("[original removed by author]");
  });

  it("links the category, subcategory, DLC, and modded chips to filtered discover pages", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ subcategory: "generator", modded: true })),
    );
    fixture.detectChanges();

    const category = fixture.debugElement.query(By.css(".bni-chip--cat"));
    expect(category.properties["routerLink"]).toEqual(["/discover"]);
    expect(category.properties["queryParams"]).toEqual({ category: "power" });

    const subcategory = fixture.debugElement.queryAll(
      By.css(".bni-chip--cat"),
    )[1];
    expect(subcategory.properties["routerLink"]).toEqual(["/discover"]);
    expect(subcategory.properties["queryParams"]).toEqual({
      category: "power",
      subcategory: "generator",
    });

    const dlc = fixture.debugElement.query(By.css("a.bni-chip--dlc"));
    expect(dlc.properties["queryParams"]).toEqual({ dlc: "EXPANSION1_ID" });
    expect(dlc.nativeElement.textContent.trim()).toBe("Spaced Out!");

    const modded = fixture.debugElement.query(By.css(".bni-chip--modded"));
    expect(modded.properties["queryParams"]).toEqual({ modded: "true" });
  });

  // Labels come from lib's DLC_LABELS, never from the raw id.
  it("renders one labelled chip per required DLC", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ requiredDlcs: ["DLC2_ID", "DLC3_ID"] })),
    );
    fixture.detectChanges();

    const chips = fixture.debugElement.queryAll(By.css("a.bni-chip--dlc"));
    expect(chips.map((chip) => chip.nativeElement.textContent.trim())).toEqual([
      "The Frosty Planet Pack",
      "The Bionic Booster Pack",
    ]);
    expect(fixture.nativeElement.textContent).not.toContain("DLC2_ID");
  });

  it("renders an empty requirement set as a base game chip", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ requiredDlcs: [] })),
    );
    fixture.detectChanges();

    expect(
      fixture.debugElement.queryAll(By.css("a.bni-chip--dlc")).length,
    ).toBe(0);
    expect(fixture.nativeElement.textContent).toContain("Base game");
  });

  // Absent is not the same fact as empty: a blueprint saved before DLC
  // derivation existed must not claim to be buildable without any DLC.
  it("says nothing when requirements were never derived", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ requiredDlcs: undefined })),
    );
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("Base game");
  });

  it("renders a linked chip per detected room and none when rooms is absent", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ rooms: ["greatHall", "powerPlant"] })),
    );
    fixture.detectChanges();

    const chips = fixture.debugElement.queryAll(By.css(".bni-chip--room"));
    expect(chips.length).toBe(2);
    expect(chips[0].nativeElement.textContent.trim()).toBe("Great Hall");
    expect(chips[0].properties["routerLink"]).toEqual(["/discover"]);
    expect(chips[0].properties["queryParams"]).toEqual({ rooms: "greatHall" });
    expect(chips[1].nativeElement.textContent.trim()).toBe("Power Plant");

    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ rooms: null })),
    );
    component.ngOnInit();
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css(".bni-chip--room"))).toBeNull();
  });

  it("renders a workshop chip per mod with an id fallback and links to the mods page", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ mods: ["1887986467", "removed-mod"] })),
    );
    fixture.detectChanges();

    const chips = fixture.debugElement.queryAll(By.css(".bni-chip--mod"));
    expect(chips.length).toBe(2);
    expect(chips[0].nativeElement.textContent.trim()).toBe("Smart Pumps");
    expect(chips[0].properties["href"]).toBe(
      "https://steamcommunity.com/sharedfiles/filedetails/?id=1887986467",
    );
    expect(chips[1].nativeElement.textContent.trim()).toBe("removed-mod");

    const allMods = fixture.debugElement.query(By.css(".bni-chip--ghost"));
    expect(allMods.properties["routerLink"]).toEqual(["/mods"]);
  });

  it("links the fork count to a discover page filtered by forkedFrom", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ nbForks: 5 })),
    );
    fixture.detectChanges();

    const forkCount = fixture.debugElement.query(By.css(".details-fork-count"));
    expect(forkCount.properties["routerLink"]).toEqual(["/discover"]);
    expect(forkCount.properties["queryParams"]).toEqual({ forkedFrom: "bp1" });
    expect(forkCount.nativeElement.textContent).toContain("5");
  });

  it("shows a fork count of zero as text, not as a link to an empty list", () => {
    fixture.detectChanges();

    const forkCount = fixture.debugElement.query(By.css(".details-fork-count"));
    expect(forkCount.name).toBe("span");
    expect(forkCount.nativeElement.textContent).toContain("0");
    expect(forkCount.nativeElement.textContent).toContain("forks");
  });

  it("shows the view and download counts with pluralized labels", () => {
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ nbViews: 41, nbDownloads: 1 })),
    );
    fixture.detectChanges();

    const views = fixture.debugElement.query(By.css(".details-views"));
    expect(views.nativeElement.textContent).toContain("41");
    expect(views.nativeElement.textContent).toContain("views");

    const downloads = fixture.debugElement.query(By.css(".details-downloads"));
    expect(downloads.nativeElement.textContent).toContain("1");
    expect(downloads.nativeElement.textContent).toContain("download");
    expect(downloads.nativeElement.textContent).not.toContain("downloads");
  });

  describe("machine-translated title", () => {
    it("renders the authored name when the response carries no resolution", () => {
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css("h1")).nativeElement.textContent,
      ).toContain("Super Coal Generator Setup");
      expect(
        fixture.debugElement.query(By.css(".details-title-translated")),
      ).toBeNull();
    });

    it("renders the resolved title with the original alongside it", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(
          makeDetails({
            name: "Cozinha estrategia em choque",
            displayName: "Strategic cooking in conflict",
            nameTranslated: true,
            nameSourceLang: "pt",
          }),
        ),
      );
      fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      expect(
        fixture.debugElement.query(By.css("h1")).nativeElement.textContent,
      ).toContain("Strategic cooking in conflict");

      const disclosure = fixture.debugElement.query(
        By.css(".details-title-translated"),
      );
      expect(disclosure).not.toBeNull();
      expect(disclosure.nativeElement.textContent).toContain(
        "Cozinha estrategia em choque",
      );
    });

    // The ambient entry point: a reader looking at a machine translation is
    // exactly the reader who wants to find the setting behind it.
    it("opens the language picker from the disclosure", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(
          makeDetails({
            displayName: "Translated",
            nameTranslated: true,
            nameSourceLang: "pt",
          }),
        ),
      );
      fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      fixture.debugElement
        .query(By.css(".details-title-lang"))
        .nativeElement.click();
      expect(contentLocaleService.openPicker).toHaveBeenCalled();
    });

    // The download filename, the delete confirmation and the publish toasts
    // are about the author's own blueprint, not about what this reader sees.
    it("downloads under the authored name, not the translated one", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(
          makeDetails({
            name: "Cozinha estrategia em choque",
            displayName: "Strategic cooking in conflict",
            nameTranslated: true,
            nameSourceLang: "pt",
          }),
        ),
      );
      fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      component.downloadBlueprint(new Event("click"));
      expect(blueprintService.downloadBlueprintFile).toHaveBeenCalledWith(
        "bp1",
        "Cozinha estrategia em choque",
      );
    });
  });

  describe("copy for game", () => {
    // Past the .then/.catch/.finally chain, which whenStable() does not wait for.
    const settled = () => new Promise((resolve) => setTimeout(resolve));

    beforeEach(() => {
      fixture.detectChanges();
    });

    it("copies the share string and confirms", async () => {
      component.copyShareString();
      expect(component.copyWorking).toBe(true);
      await settled();

      expect(
        blueprintService.copySavedBlueprintShareString,
      ).toHaveBeenCalledWith(component.details!.id);
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "success" }),
      );
      expect(component.copyWorking).toBe(false);
    });

    it("reports a clipboard failure instead of failing silently", async () => {
      blueprintService.copySavedBlueprintShareString.mockRejectedValue(
        new Error("denied"),
      );

      component.copyShareString();
      await settled();

      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "error" }),
      );
      expect(component.copyWorking).toBe(false);
    });

    it("does not blame the clipboard when the blueprint itself could not be fetched", async () => {
      blueprintService.copySavedBlueprintShareString.mockRejectedValue(
        new HttpErrorResponse({ status: 404 }),
      );

      component.copyShareString();
      await settled();

      const toast = messageService.add.mock.calls.at(-1)![0];
      expect(toast.severity).toBe("error");
      expect(toast.detail).toContain("could not be loaded");
      expect(toast.detail).not.toContain("clipboard");
    });

    it("says it was the clipboard when it was the clipboard", async () => {
      blueprintService.copySavedBlueprintShareString.mockRejectedValue(
        new DOMException("denied", "NotAllowedError"),
      );

      component.copyShareString();
      await settled();

      expect(messageService.add.mock.calls.at(-1)![0].detail).toContain(
        "clipboard",
      );
    });

    it("ignores a second click while the first copy is in flight", () => {
      component.copyShareString();
      component.copyShareString();

      expect(
        blueprintService.copySavedBlueprintShareString,
      ).toHaveBeenCalledTimes(1);
    });

    it("offers the button beside Download", () => {
      expect(
        fixture.nativeElement.querySelector(".details-copy-share-string"),
      ).not.toBeNull();
    });
  });

  describe("translate description", () => {
    it("shows no button for an anonymous viewer, even with a foreign sourceLang", () => {
      authService.isLoggedIn.mockReturnValue(false);
      translationService.matchesViewerLang.mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr" })),
      );
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css(".details-translate")),
      ).toBeNull();
    });

    it("shows no button when sourceLang is absent", () => {
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css(".details-translate")),
      ).toBeNull();
    });

    it("shows no button when sourceLang already matches the viewer's language", () => {
      translationService.matchesViewerLang.mockReturnValue(true);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "en" })),
      );
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css(".details-translate")),
      ).toBeNull();
    });

    it("shows no button when the server has no translation provider", () => {
      translationService.matchesViewerLang.mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr", translationEnabled: false })),
      );
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css(".details-translate")),
      ).toBeNull();
    });

    it("shows the button when sourceLang differs from the viewer's language", () => {
      translationService.matchesViewerLang.mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr" })),
      );
      fixture.detectChanges();
      expect(
        fixture.debugElement.query(By.css(".details-translate")),
      ).not.toBeNull();
    });

    it("translates on click and toggles back to the original", () => {
      translationService.matchesViewerLang.mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr" })),
      );
      fixture.detectChanges();

      component.translateDescription();
      fixture.detectChanges();

      expect(translationService.translateBlueprint).toHaveBeenCalledWith("bp1");
      expect(fixture.nativeElement.textContent).toContain("translated");
      expect(fixture.nativeElement.textContent).toContain(
        "Translated by Google",
      );

      component.showOriginalDescription();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("A tidy coal setup");
    });

    it("does not re-fetch on a second translate click (in-memory cache)", () => {
      translationService.matchesViewerLang.mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr" })),
      );
      fixture.detectChanges();

      component.translateDescription();
      component.showOriginalDescription();
      component.translateDescription();

      expect(translationService.translateBlueprint).toHaveBeenCalledTimes(1);
    });

    it("shows a degraded note instead of an attribution when the translation is degraded", () => {
      translationService.matchesViewerLang.mockReturnValue(false);
      translationService.translateBlueprint.mockReturnValue(
        of({
          description: "A tidy coal setup",
          sourceLang: "fr",
          cached: false,
          degraded: true,
        }),
      );
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ sourceLang: "fr" })),
      );
      fixture.detectChanges();

      component.translateDescription();
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).toContain(
        "Translation unavailable",
      );
      expect(fixture.nativeElement.textContent).not.toContain(
        "Translated by Google",
      );
    });
  });

  describe("scrollToFragment", () => {
    it("scrolls to the fragment element once and clears the pending fragment", () => {
      const route = TestBed.inject(ActivatedRoute) as any;
      route.fragment = of("comments");

      // re-create so ngOnInit subscribes to the updated fragment observable
      fixture = TestBed.createComponent(BlueprintDetailsPageComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      const target = document.createElement("div");
      target.id = "comments";
      // jsdom does not implement scrollIntoView
      const scrollSpy = vi.fn();
      (target as any).scrollIntoView = scrollSpy;
      document.body.appendChild(target);

      component.scrollToFragment();
      expect(scrollSpy).toHaveBeenCalled();

      scrollSpy.mockClear();
      component.scrollToFragment();
      expect(scrollSpy).not.toHaveBeenCalled();

      document.body.removeChild(target);
    });

    it("does nothing when there is no fragment", () => {
      fixture.detectChanges();
      expect(() => component.scrollToFragment()).not.toThrow();
    });
  });

  it("opens the version history dialog with ownership passed through", () => {
    fixture.detectChanges();
    component.versionHistoryDialog = { showDialog: vi.fn() } as any;

    component.openVersionHistory();

    expect(component.versionHistoryDialog.showDialog).toHaveBeenCalledWith(
      "bp1",
      false,
    );
  });

  it("passes the blueprint id and name to the share dialog", () => {
    fixture.detectChanges();
    const shareDialog = fixture.debugElement.query(
      By.css("app-dialog-share-url"),
    );
    expect(shareDialog.properties["blueprintId"]).toBe("bp1");
    expect(shareDialog.properties["blueprintName"]).toBe(
      "Super Coal Generator Setup",
    );
  });

  describe("back-link", () => {
    it("defaults to Discover when there is no navigation state", () => {
      fixture.detectChanges();
      expect(component.backLink).toEqual(["/discover"]);
      expect(component.backLabel).toContain("Discover");
    });

    it("routes back to the profile when navigation arrived from one", () => {
      const location = TestBed.inject(Location);
      vi.spyOn(location, "getState").mockReturnValue({
        fromProfile: "alice",
      });

      fixture.detectChanges();

      expect(component.backLink).toEqual(["/profile", "alice"]);
      expect(component.backLabel).toContain("Profile");
    });

    it("still routes back to the profile when the blueprint 404s", () => {
      const location = TestBed.inject(Location);
      vi.spyOn(location, "getState").mockReturnValue({
        fromProfile: "alice",
      });
      blueprintService.getBlueprintDetails.mockReturnValue(
        throwError(() => ({ status: 404 })),
      );

      fixture.detectChanges();

      expect(component.notFound).toBe(true);
      expect(component.backLink).toEqual(["/profile", "alice"]);
      expect(component.backLabel).toContain("Profile");
    });
  });

  describe("publish / unpublish", () => {
    it("shows the Draft chip and Publish button on an owned draft", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: false })),
      );
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.css(".bni-chip--draft"))).not.toBe(
        null,
      );
      expect(fixture.debugElement.query(By.css(".details-publish"))).not.toBe(
        null,
      );
      expect(fixture.debugElement.query(By.css(".details-unpublish"))).toBe(
        null,
      );
    });

    it("shows neither chip nor publish controls on someone else's draft-free blueprint", () => {
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.css(".bni-chip--draft"))).toBe(null);
      expect(fixture.debugElement.query(By.css(".details-publish"))).toBe(null);
      expect(fixture.debugElement.query(By.css(".details-unpublish"))).toBe(
        null,
      );
    });

    it("shows Unpublish (but no chip) on an owned published blueprint", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: true })),
      );
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.css(".bni-chip--draft"))).toBe(null);
      expect(fixture.debugElement.query(By.css(".details-publish"))).toBe(null);
      expect(fixture.debugElement.query(By.css(".details-unpublish"))).not.toBe(
        null,
      );
    });

    it("publishes: calls the service, flips state, and toasts success", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: false })),
      );
      fixture.detectChanges();

      component.togglePublish(true);

      expect(blueprintService.setPublished).toHaveBeenCalledWith("bp1", true);
      expect(component.details?.isPublished).toBe(true);
      expect(component.publishWorking).toBe(false);
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "success" }),
      );
    });

    it("unpublishes and toasts", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: true })),
      );
      blueprintService.setPublished.mockReturnValue(of({ isPublished: false }));
      fixture.detectChanges();

      component.togglePublish(false);

      expect(blueprintService.setPublished).toHaveBeenCalledWith("bp1", false);
      expect(component.details?.isPublished).toBe(false);
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: "success",
          summary: expect.stringContaining("moved back to drafts"),
        }),
      );
    });

    it("keeps state and toasts an error when the call fails", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: false })),
      );
      blueprintService.setPublished.mockReturnValue(
        throwError(() => new Error("boom")),
      );
      fixture.detectChanges();

      component.togglePublish(true);

      expect(component.details?.isPublished).toBe(false);
      expect(component.publishWorking).toBe(false);
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "error" }),
      );
    });

    it("disables Share on a draft with a publish hint", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true, isPublished: false })),
      );
      fixture.detectChanges();

      const shareButton = fixture.debugElement.query(By.css(".details-share"));
      expect(shareButton.nativeElement.disabled).toBe(true);
      expect(component.shareTitle).toContain("Publish");
    });
  });

  describe("delete", () => {
    afterEach(() => vi.restoreAllMocks());

    it("hides Delete for a blueprint owned by someone else", () => {
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.css(".details-delete"))).toBe(null);
    });

    it("shows Delete for the owner", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.css(".details-delete"))).not.toBe(
        null,
      );
    });

    it("does nothing when the confirm is dismissed", () => {
      vi.spyOn(window, "confirm").mockReturnValue(false);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();

      component.deleteBlueprint();

      expect(blueprintService.deleteBlueprint).not.toHaveBeenCalled();
    });

    it("deletes, toasts success, and navigates back on confirm", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();

      component.deleteBlueprint();

      expect(blueprintService.deleteBlueprint).toHaveBeenCalledWith("bp1");
      expect(component.deleteWorking).toBe(false);
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "success" }),
      );
      expect(router.navigate).toHaveBeenCalledWith(component.backLink);
    });

    it("keeps the user on the page and toasts an error on failure", () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      blueprintService.deleteBlueprint.mockReturnValue(
        throwError(() => new Error("boom")),
      );
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();

      component.deleteBlueprint();

      expect(component.deleteWorking).toBe(false);
      expect(router.navigate).not.toHaveBeenCalled();
      expect(messageService.add).toHaveBeenCalledWith(
        expect.objectContaining({ severity: "error" }),
      );
    });
  });

  describe("spec sheet (What's inside)", () => {
    it("renders the footprint, counts and materials from the summary endpoint", () => {
      fixture.detectChanges();

      expect(blueprintService.getBlueprintSummary).toHaveBeenCalledWith("bp1");
      const section = fixture.debugElement.query(By.css(".details-spec"));
      expect(section).not.toBeNull();
      const stats = section.nativeElement.querySelector(
        ".details-spec-stats",
      ).textContent;
      expect(stats).toContain("21×14");
      expect(stats).toContain("78");
      const rows = section.nativeElement.querySelectorAll(
        ".details-spec-col:first-child .details-spec-row",
      );
      // Ten rows preview, the other two fold behind "Show 2 more".
      expect(rows.length).toBe(10);
      expect(rows[0].textContent).toContain("Building 0");
      expect(rows[0].textContent).toContain("×12");
      expect(
        section.nativeElement.querySelector(".details-spec-more").textContent,
      ).toContain("2 more");
      const materials = section.nativeElement.querySelectorAll(
        ".details-spec-col:last-child .details-spec-row",
      );
      expect(materials[0].textContent).toContain("Iron Ore");
      expect(materials[0].textContent).toContain("6.2 t");
      expect(materials[1].textContent).toContain("800 kg");
    });

    it("unfolds the full building list on request", () => {
      fixture.detectChanges();
      const more = fixture.debugElement.query(By.css(".details-spec-more"));
      more.nativeElement.click();
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelectorAll(
          ".details-spec-col:first-child .details-spec-row",
        ).length,
      ).toBe(12);
      expect(
        fixture.nativeElement.querySelector(".details-spec-more").textContent,
      ).toContain("fewer");
    });

    it("renders no section for an empty blueprint or when the summary fails", () => {
      blueprintService.getBlueprintSummary.mockReturnValue(
        of(makeSummary({ buildingCount: 0, buildings: [], materials: [] })),
      );
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.css(".details-spec"))).toBeNull();

      blueprintService.getBlueprintSummary.mockReturnValue(
        throwError(() => ({ status: 500 })),
      );
      component.ngOnInit();
      fixture.detectChanges();
      expect(component.summary).toBeNull();
      expect(fixture.debugElement.query(By.css(".details-spec"))).toBeNull();
      expect(component.loading).toBe(false);
    });
  });
  describe("the order of the actions", () => {
    const text = (selector: string) =>
      fixture.nativeElement.querySelector(selector) as HTMLElement | null;

    it("leads a visitor with the configured action and demotes the other", () => {
      fixture.detectChanges();
      const lead = BlueprintDetailsPageComponent.VISITOR_LEAD_ACTION;
      expect(component.leadAction).toBe(lead);
      const leading =
        lead === "copy" ? ".details-copy-share-string" : ".details-open-editor";
      const other =
        lead === "copy" ? ".details-open-editor" : ".details-copy-share-string";
      expect(text(leading)!.classList.contains("details-lead")).toBe(true);
      expect(text(other)!.classList.contains("details-lead")).toBe(false);
      expect(text(other)!.classList.contains("p-button-outlined")).toBe(true);
      // exactly one leader, and the download is never it
      expect(
        fixture.nativeElement.querySelectorAll(".details-lead").length,
      ).toBe(1);
      expect(text(".details-download")).not.toBeNull();
    });

    it("leads the author with the editor", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();
      expect(component.leadAction).toBe("editor");
      expect(
        text(".details-open-editor")!.classList.contains("details-lead"),
      ).toBe(true);
    });

    it("tells a logged-out visitor why rate, save and fork are off, with a way in", () => {
      authService.isLoggedIn.mockReturnValue(false);
      fixture.detectChanges();
      const note = text(".details-member-note")!;
      expect(note.textContent).toContain("to rate, save or fork");
      const login = fixture.debugElement.query(By.css(".details-login"));
      expect(login.attributes["routerLink"]).toBe("/login");
      // and brings them back here afterwards
      expect(login.properties["queryParams"]).toEqual({
        returnTo: "/blueprint/bp1",
      });
    });

    it("says nothing of logging in to a member", () => {
      fixture.detectChanges();
      expect(text(".details-member-note")).toBeNull();
    });

    it("tells the author why they cannot rate", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ ownedByMe: true })),
      );
      fixture.detectChanges();
      expect(text(".details-member-note")!.textContent).toContain(
        "your blueprint",
      );
      expect(text(".details-login")).toBeNull();
    });

    it("says so when nobody has rated it yet", () => {
      blueprintService.getBlueprintDetails.mockReturnValue(
        of(makeDetails({ nbRatings: 0, rating: 0 })),
      );
      fixture.detectChanges();
      expect(text(".details-unrated")).not.toBeNull();
    });
  });

  it("shows how long ago it was posted, with the date itself on hover", () => {
    // The calendar day before, at local midday: not 24 hours ago, which is
    // the same day or two days back across a daylight-saving change.
    const yesterday = new Date();
    yesterday.setHours(12, 0, 0, 0);
    yesterday.setDate(yesterday.getDate() - 1);
    blueprintService.getBlueprintDetails.mockReturnValue(
      of(makeDetails({ createdAt: yesterday })),
    );
    fixture.detectChanges();
    const date = fixture.nativeElement.querySelector(".details-date");
    expect(date.textContent.trim()).toBe("yesterday");
    expect(date.getAttribute("title")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("opens the lightbox from the preview", () => {
    fixture.detectChanges();
    const lightbox = fixture.nativeElement.querySelector(
      "app-preview-lightbox",
    );
    lightbox.open = vi.fn();
    fixture.nativeElement.querySelector(".details-thumbnail__open").click();
    expect(lightbox.open).toHaveBeenCalled();
  });

  describe("the related row's buttons", () => {
    function row(scrollLeft: number, scrollWidth = 1000, clientWidth = 400) {
      const element = {
        scrollLeft,
        scrollWidth,
        clientWidth,
        scrollBy: vi.fn(),
      };
      component.relatedRow = { nativeElement: element } as any;
      return element;
    }

    it("are not offered when every card fits", () => {
      row(0, 400, 400);
      component.measureRelated();
      expect(component.relatedOverflows).toBe(false);
    });

    it("know which end the row is at", () => {
      row(0);
      component.measureRelated();
      expect(component.relatedOverflows).toBe(true);
      expect(component.relatedAtStart).toBe(true);
      expect(component.relatedAtEnd).toBe(false);
      row(600);
      component.measureRelated();
      expect(component.relatedAtStart).toBe(false);
      expect(component.relatedAtEnd).toBe(true);
    });

    it("move the row most of a screenful", () => {
      const element = row(0);
      component.scrollRelated(1);
      expect(element.scrollBy).toHaveBeenCalledWith(
        expect.objectContaining({ left: 340 }),
      );
      component.scrollRelated(-1);
      expect(element.scrollBy).toHaveBeenCalledWith(
        expect.objectContaining({ left: -340 }),
      );
    });
  });
});
