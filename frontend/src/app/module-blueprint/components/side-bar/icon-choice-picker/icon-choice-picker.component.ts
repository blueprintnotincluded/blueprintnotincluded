import { Component, EventEmitter, Input, Output } from "@angular/core";

// One thing the picker offers: a seed for a farm tile, a skin for a bed.
export interface IconChoice {
  // What is stored when it is picked. `null` is the choice that stores
  // nothing ("Nothing", "Default"), and is always listed first.
  id: string | null;
  label: string;
  // Menu-sized image; absent shows the label alone.
  thumbUrl?: string;
}

// A short list of named things with pictures, one of which is in force: what a
// receptacle holds, which skin a building wears. The element picker's layout
// without its phase filters, for catalogues that are not elements.
@Component({
  selector: "app-icon-choice-picker",
  templateUrl: "./icon-choice-picker.component.html",
  styleUrls: ["./icon-choice-picker.component.css"],
  standalone: false,
})
export class IconChoicePickerComponent {
  @Input() choices: IconChoice[] = [];
  @Input() selectedId: string | null = null;
  @Output() choose = new EventEmitter<IconChoice>();

  filterText = "";

  // A handful needs no search box; a pedestal's list does.
  static readonly searchThreshold = 9;
  get showSearch(): boolean {
    return this.choices.length > IconChoicePickerComponent.searchThreshold;
  }

  get visibleChoices(): IconChoice[] {
    const needle = this.filterText.trim().toUpperCase();
    if (needle === "" || !this.showSearch) return this.choices;
    return this.choices.filter(
      (choice) => choice.label.toUpperCase().indexOf(needle) != -1,
    );
  }

  // An image that fails to load (an item the export shipped no icon for) is
  // dropped rather than left as the browser's broken-image glyph.
  private failedThumbs = new Set<string>();
  thumbOf(choice: IconChoice): string | undefined {
    return choice.thumbUrl != null && !this.failedThumbs.has(choice.thumbUrl)
      ? choice.thumbUrl
      : undefined;
  }
  onThumbError(choice: IconChoice) {
    if (choice.thumbUrl != null) this.failedThumbs.add(choice.thumbUrl);
  }

  trackByChoice(_index: number, choice: IconChoice): string {
    return choice.id ?? "";
  }
}
