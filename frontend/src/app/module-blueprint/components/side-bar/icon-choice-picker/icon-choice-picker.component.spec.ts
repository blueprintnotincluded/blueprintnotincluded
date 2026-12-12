import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";

import {
  IconChoice,
  IconChoicePickerComponent,
} from "./icon-choice-picker.component";

describe("IconChoicePickerComponent", () => {
  let component: IconChoicePickerComponent;
  let fixture: ComponentFixture<IconChoicePickerComponent>;

  const few: IconChoice[] = [
    { id: null, label: "Nothing" },
    { id: "PrickleFlowerSeed", label: "Blossom Seed", thumbUrl: "a.webp" },
    { id: "HatchEgg", label: "Hatchling Egg", thumbUrl: "b.webp" },
  ];
  const many: IconChoice[] = [
    { id: null, label: "Default" },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `Skin_${i}`,
      label: i == 7 ? "Canopy Cot" : `Skin number ${i}`,
      thumbUrl: `skin_${i}.webp`,
    })),
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [IconChoicePickerComponent],
      imports: [CommonModule, FormsModule],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(IconChoicePickerComponent);
    component = fixture.componentInstance;
  });

  const options = () =>
    Array.from(
      fixture.nativeElement.querySelectorAll("button.icon-choice"),
    ) as HTMLButtonElement[];

  it("lists every choice with its picture and marks the one in force", () => {
    component.choices = few;
    component.selectedId = "HatchEgg";
    fixture.detectChanges();

    expect(options().map((o) => o.textContent?.trim())).toEqual([
      "Nothing",
      "Blossom Seed",
      "Hatchling Egg",
    ]);
    expect(options().map((o) => o.getAttribute("aria-selected"))).toEqual([
      "false",
      "false",
      "true",
    ]);
    // The choice that stores nothing has no picture, and asks for none.
    expect(options()[0].querySelector("img")).toBeNull();
    expect(options()[1].querySelector("img")!.getAttribute("src")).toBe(
      "a.webp",
    );
  });

  it("marks the choice that stores nothing when nothing is stored", () => {
    component.choices = few;
    component.selectedId = null;
    fixture.detectChanges();
    expect(options()[0].classList.contains("selected")).toBe(true);
  });

  it("emits the choice that was clicked", () => {
    component.choices = few;
    fixture.detectChanges();
    const chosen: IconChoice[] = [];
    component.choose.subscribe((choice) => chosen.push(choice));

    options()[1].click();
    expect(chosen).toEqual([few[1]]);
  });

  it("has no search box for a short list, and one for a long list", () => {
    component.choices = few;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("input")).toBeNull();

    component.choices = many;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("input")).not.toBeNull();
  });

  it("narrows a long list by name, whatever the case", () => {
    component.choices = many;
    component.filterText = "canopy";
    fixture.detectChanges();
    expect(options().map((o) => o.textContent?.trim())).toEqual(["Canopy Cot"]);

    component.filterText = "zzz";
    fixture.detectChanges();
    expect(options()).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain(
      "Nothing matches this search.",
    );
  });

  it("drops a picture that fails to load instead of showing it broken", () => {
    component.choices = few;
    fixture.detectChanges();
    options()[1].querySelector("img")!.dispatchEvent(new Event("error"));
    fixture.detectChanges();

    expect(options()[1].querySelector("img")).toBeNull();
    expect(options()[2].querySelector("img")).not.toBeNull();
  });
});
