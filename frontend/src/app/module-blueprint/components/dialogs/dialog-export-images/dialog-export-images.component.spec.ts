import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import {
  provideHttpClient,
  withInterceptorsFromDi,
} from "@angular/common/http";
import { By } from "@angular/platform-browser";
import { RouterTestingModule } from "@angular/router/testing";

import { DialogExportImagesComponent } from "./dialog-export-images.component";
import { Overlay } from "../../../../../../../lib/index";
import { BlueprintService } from "src/app/module-blueprint/services/blueprint-service";
import { AuthenticationService } from "src/app/module-blueprint/services/authentification-service";

describe("DialogExportImagesComponent", () => {
  let component: DialogExportImagesComponent;
  let fixture: ComponentFixture<DialogExportImagesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [DialogExportImagesComponent],
      schemas: [NO_ERRORS_SCHEMA],
      imports: [RouterTestingModule.withRoutes([])],
      providers: [
        AuthenticationService,
        provideHttpClient(withInterceptorsFromDi()),
      ],
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(DialogExportImagesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  // PrimeNG's checkbox has no `label` input: the text needs its own element.
  it("names the grid lines checkbox", () => {
    const label = fixture.nativeElement.querySelector(
      "label[for=exportGridLines]",
    );
    expect(label?.textContent.trim()).toBe("Export with grid lines");
  });

  it("offers the blueprint background, off by default", () => {
    const label = fixture.nativeElement.querySelector(
      "label[for=exportBlueprintBackground]",
    );
    expect(label?.textContent.trim()).toBe("Blueprint background");
    expect(component.exportOptions.blueprintBackground).toBe(false);
  });

  it("gives every overlay a checkbox and its own copy and download", () => {
    const copied = vi.fn();
    const saved = vi.fn();
    component.copyImage.subscribe(copied);
    component.saveImage.subscribe(saved);
    component.exportOptions.gridLines = true;
    component.exportOptions.selectedOverlays = [Overlay.Base];

    const rows = fixture.debugElement.queryAll(By.css(".overlay-row"));
    expect(rows.map((row) => row.nativeElement.textContent.trim())).toEqual([
      "Buildings",
      "Power",
      "Plumbing",
      "Ventilation",
      "Automation",
      "Shipment",
    ]);
    const power = rows[1];
    expect(power.query(By.css("p-checkbox"))).not.toBeNull();
    const [copy, download] = power.queryAll(By.css("p-button"));
    copy.triggerEventHandler("onClick");
    download.triggerEventHandler("onClick");

    // Only the overlay of the row, with the options of the dialog, and
    // without touching what is checked for the zip.
    const expected = {
      ...component.exportOptions,
      selectedOverlays: [Overlay.Power],
    };
    expect(copied).toHaveBeenCalledExactlyOnceWith(expected);
    expect(saved).toHaveBeenCalledExactlyOnceWith(expected);
    expect(component.exportOptions.selectedOverlays).toEqual([Overlay.Base]);
  });

  it("leaves the empty overlays out of the list and the zip on demand", () => {
    const saved = vi.fn();
    component.saveImages.subscribe(saved);
    // Buildings says empty too: it must be offered all the same.
    vi.spyOn(
      TestBed.inject(BlueprintService).blueprint,
      "isOverlayEmpty",
    ).mockImplementation((overlay) => overlay != Overlay.Power);
    const all = [...component.exportOptions.selectedOverlays];
    const shown = () => component.shownOverlays.map((option) => option.value);

    component.showDialog();
    expect(shown()).toEqual(all);
    const imageSize = component.finalSizeMb;
    expect(imageSize).toBeGreaterThan(0);

    component.hideEmptyOverlays = true;
    expect(shown()).toEqual([Overlay.Base, Overlay.Power]);
    // The size of one image: it does not follow what goes in the zip.
    expect(component.finalSizeMb).toBe(imageSize);
    component.downloadImages();
    expect(saved.mock.calls[0][0].selectedOverlays).toEqual([
      Overlay.Base,
      Overlay.Power,
    ]);

    // Unchecking the box brings everything back, still checked.
    component.hideEmptyOverlays = false;
    expect(shown()).toEqual(all);
    expect(component.overlaysToExport).toEqual(all);
  });
});
