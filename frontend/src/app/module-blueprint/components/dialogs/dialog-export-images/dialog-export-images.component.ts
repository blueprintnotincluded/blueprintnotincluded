import { Component, OnInit, Output, EventEmitter } from "@angular/core";
import {
  BlueprintService,
  ExportImageOptions,
} from "src/app/module-blueprint/services/blueprint-service";
import { SelectItem } from "primeng/api";
import { DrawHelpers, Vector2, Overlay } from "../../../../../../../lib/index";

@Component({
  selector: "app-dialog-export-images",
  templateUrl: "./dialog-export-images.component.html",
  styleUrls: ["./dialog-export-images.component.css"],
  standalone: false,
})
export class DialogExportImagesComponent implements OnInit {
  blueprintSize!: Vector2;

  visible: boolean = false;

  pixelPerTile!: SelectItem[];
  overlayOptions!: SelectItem[];

  exportOptions: ExportImageOptions;

  hideEmptyOverlays: boolean = false;
  private emptyOverlays: Overlay[] = [];

  get shownOverlays(): SelectItem[] {
    return this.overlayOptions.filter((option) => this.isShown(option.value));
  }

  // What goes in the zip. The hidden overlays stay checked in exportOptions, so
  // they come back as they were when the box is unchecked.
  get overlaysToExport(): Overlay[] {
    return this.exportOptions.selectedOverlays.filter((overlay) =>
      this.isShown(overlay),
    );
  }

  private isShown(overlay: Overlay): boolean {
    return !this.hideEmptyOverlays || !this.emptyOverlays.includes(overlay);
  }

  get disabled() {
    return !(this.overlaysToExport.length > 0);
  }

  @Output() saveImages = new EventEmitter<ExportImageOptions>();
  // One overlay, whether or not it is checked for the zip.
  @Output() saveImage = new EventEmitter<ExportImageOptions>();
  @Output() copyImage = new EventEmitter<ExportImageOptions>();

  get finalSize(): string {
    return this.blueprintSize == null
      ? ""
      : this.blueprintSize.x * this.exportOptions.pixelsPerTile +
          "x" +
          this.blueprintSize.y * this.exportOptions.pixelsPerTile;
  }
  // One image, like the size in pixels above it, whatever goes in the zip.
  get finalSizeMb(): number {
    return this.blueprintSize == null
      ? 0
      : this.blueprintSize.x *
          this.exportOptions.pixelsPerTile *
          this.blueprintSize.y *
          this.exportOptions.pixelsPerTile *
          6.812002144607843e-7;
  }

  constructor(private blueprintService: BlueprintService) {
    this.pixelPerTile = [16, 24, 32, 48, 64, 96, 128].map((px) => ({
      label: $localize`${px} pixels per tile`,
      value: px,
    }));

    this.exportOptions = {
      //selectedOverlays: [Overlay.Base],
      selectedOverlays: [
        Overlay.Base,
        Overlay.Power,
        Overlay.Liquid,
        Overlay.Gas,
        Overlay.Automation,
        Overlay.Conveyor,
      ],
      pixelsPerTile: this.pixelPerTile[2].value,
      gridLines: false,
      blueprintBackground: false,
    };
  }

  ngOnInit() {
    // The texts of the overlay menu, so they share its translations. The file
    // names keep the English ones of DrawHelpers.overlayString.
    this.overlayOptions = [
      {
        value: Overlay.Base,
        label: $localize`:overlay switch on the menu:Buildings`,
      },
      {
        value: Overlay.Power,
        label: $localize`:overlay switch on the menu:Power`,
      },
      {
        value: Overlay.Liquid,
        label: $localize`:overlay switch on the menu:Plumbing`,
      },
      {
        value: Overlay.Gas,
        label: $localize`:overlay switch on the menu:Ventilation`,
      },
      {
        value: Overlay.Automation,
        label: $localize`:overlay switch on the menu:Automation`,
      },
      {
        value: Overlay.Conveyor,
        label: $localize`:overlay switch on the menu:Shipment`,
      },
    ];
  }

  getOverlayUrl(overlay: Overlay) {
    return DrawHelpers.getOverlayUrl(overlay);
  }

  onlyOverlay(overlay: Overlay): ExportImageOptions {
    return { ...this.exportOptions, selectedOverlays: [overlay] };
  }

  downloadImages() {
    this.saveImages.emit({
      ...this.exportOptions,
      selectedOverlays: this.overlaysToExport,
    });
    this.hideDialog();
  }

  hideDialog() {
    this.visible = false;
  }

  showDialog() {
    this.visible = true;

    // Buildings is the blueprint itself, not a network: always offered.
    this.emptyOverlays = this.overlayOptions
      .map((option) => option.value)
      .filter(
        (overlay) =>
          overlay != Overlay.Base &&
          this.blueprintService.blueprint.isOverlayEmpty(overlay),
      );

    const boundingBox = this.blueprintService.blueprint.getBoundingBox();
    const topLeft = boundingBox[0];
    const bottomRight = boundingBox[1];
    this.blueprintSize = new Vector2(
      bottomRight.x - topLeft.x + 3,
      bottomRight.y - topLeft.y + 3,
    );
  }
}
