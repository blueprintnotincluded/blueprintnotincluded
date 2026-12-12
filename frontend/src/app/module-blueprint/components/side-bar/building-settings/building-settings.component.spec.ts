import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { CommonModule } from "@angular/common";

import { BlueprintService } from "src/app/module-blueprint/services/blueprint-service";
import {
  BlueprintItem,
  BuildableElement,
  BuildingSettingsInfo,
  BuildingSkin,
  GameItem,
  ImageSource,
  OniItem,
  SKIN_STORAGE,
  getCreatableSettingDefaults,
  redundantEchoField,
} from "../../../../../../../lib/index";
import { BuildingSettingsComponent } from "./building-settings.component";

describe("BuildingSettingsComponent", () => {
  let component: BuildingSettingsComponent;
  let fixture: ComponentFixture<BuildingSettingsComponent>;
  let emitBlueprintChanged: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    emitBlueprintChanged = vi.fn();

    await TestBed.configureTestingModule({
      declarations: [BuildingSettingsComponent],
      imports: [CommonModule],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        {
          provide: BlueprintService,
          useValue: { blueprint: { emitBlueprintChanged } },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BuildingSettingsComponent);
    component = fixture.componentInstance;
  });

  // What the game export says about the buildings a case is about. The panel
  // reads it through OniItem, which no spec here loads, so a case that needs it
  // puts just those buildings in place.
  let savedOniItems: typeof OniItem.oniItemsMap;
  function withExportSettings(settings: Record<string, BuildingSettingsInfo>) {
    OniItem.oniItemsMap = new Map(
      Object.entries(settings).map(([id, info]) => [
        id,
        { id, settings: info } as unknown as OniItem,
      ]),
    );
  }

  beforeEach(() => {
    savedOniItems = OniItem.oniItemsMap;
    ImageSource.init();
    GameItem.init();
    BuildingSkin.init();
  });

  afterEach(() => {
    OniItem.oniItemsMap = savedOniItems;
    GameItem.init();
    BuildingSkin.init();
    vi.restoreAllMocks();
  });

  function makeItem(id: string, buildingData: BlueprintItem["buildingData"]) {
    return {
      id,
      buildingData,
      oniItem: { thumbUrl: `assets/ui_thumb/${id}.webp` },
      // The real BlueprintItem's skin accessors, on this stand-in's data.
      storedSkinId: function (this: any, kind: "facade" | "artwork") {
        const { key, field } = SKIN_STORAGE[kind];
        const stored = this.buildingData?.find((e: any) => e.Key == key)
          ?.Value?.[field];
        return typeof stored == "string" && stored !== "" ? stored : undefined;
      },
      setSkin: vi.fn(function (
        this: any,
        kind: "facade" | "artwork",
        skinId: string | null,
      ) {
        const { key, field } = SKIN_STORAGE[kind];
        const others = (this.buildingData ?? []).filter(
          (e: any) => e.Key != key,
        );
        const before = this.storedSkinId(kind) ?? null;
        if (before === skinId) return false;
        this.buildingData =
          skinId == null
            ? others
            : [...others, { Key: key, Value: { [field]: skinId } }];
        return true;
      }),
      setBuildingSetting: vi.fn(function (
        this: any,
        key: string,
        field: string,
        value: unknown,
      ) {
        const entry = this.buildingData.find((e: any) => e.Key == key);
        entry.Value[field] = value;
        // Mirror the real BlueprintItem: an edit to a Key that has a redundant
        // echo (the critter sensor's IThresholdSwitch) updates an existing echo.
        const echo = redundantEchoField(this.id, key, field);
        if (echo != null) {
          const echoEntry = this.buildingData.find(
            (e: any) => e.Key == echo.key,
          );
          if (echoEntry?.Value != null && typeof echoEntry.Value === "object")
            echoEntry.Value[echo.field] = value;
        }
      }),
      // Uses the real catalogue defaults, so a test that clicks the add
      // button sees the object the editor would actually write.
      addBuildingSetting: vi.fn(function (this: any, key: string) {
        const defaults = getCreatableSettingDefaults(this.id, key);
        if (defaults == null) return false;
        this.buildingData = [
          ...(this.buildingData ?? []),
          { Key: key, Value: { ...defaults } },
        ];
        return true;
      }),
      removeBuildingSetting: vi.fn(function (this: any, key: string) {
        const before = this.buildingData?.length ?? 0;
        this.buildingData = (this.buildingData ?? []).filter(
          (e: any) => e.Key != key,
        );
        return this.buildingData.length != before;
      }),
    } as unknown as BlueprintItem;
  }

  function setItem(id: string, buildingData: BlueprintItem["buildingData"]) {
    component.blueprintItem = makeItem(id, buildingData);
    fixture.detectChanges();
  }

  it("renders nothing for a building with no settings and no creatable keys", () => {
    setItem("TestBuilding", undefined);
    expect(fixture.nativeElement.querySelector("fieldset")).toBeNull();
  });

  it("renders editable rows for known keys, matching the Time Sensors fixture shape", () => {
    setItem("LogicTimerSensor", [
      { Key: "Switch", Value: { switchedOn: true } },
      {
        Key: "LogicTimerSensor",
        Value: {
          onDuration: 5.0,
          offDuration: 5.0,
          timeElapsedInCurrentState: 3.099925,
          displayCyclesMode: false,
        },
      },
    ]);

    const numberInputs = fixture.nativeElement.querySelectorAll(
      "input[type=number]",
    ) as NodeListOf<HTMLInputElement>;
    const values = Array.from(numberInputs).map((i) => i.value);
    expect(values).toContain("5");

    const checkbox = fixture.nativeElement.querySelector(
      "input[type=checkbox]",
    ) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    // The hidden runtime field never reaches the DOM as an input or label.
    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain("3.0999");
    expect(text).not.toContain("Time elapsed");
  });

  it("renders a preserved-count line for a key outside the curated catalogue", () => {
    setItem("PixelPack", [{ Key: "PixelPack", Value: { colorSettings: [] } }]);

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("1 other stored setting");
    expect(text).not.toContain("colorSettings");
  });

  it("mixes known rows and an other-settings count in the same panel", () => {
    setItem("SomeBuilding", [
      { Key: "BuildingEnabledButton", Value: { IsEnabled: true } },
      { Key: "PixelPack", Value: { colorSettings: "{}" } },
      { Key: "AccessControl", Value: { defaultPermissionByTag: "{}" } },
    ]);

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Enabled");
    expect(text).toContain("2 other stored settings");
  });

  it("commits a number field on blur: setBuildingSetting then emitBlueprintChanged", () => {
    setItem("LogicTimerSensor", [
      {
        Key: "LogicTimerSensor",
        Value: {
          onDuration: 5.0,
          offDuration: 5.0,
          timeElapsedInCurrentState: 0,
          displayCyclesMode: false,
        },
      },
    ]);

    const numberInput = fixture.nativeElement.querySelector(
      "input[type=number]",
    ) as HTMLInputElement;
    numberInput.value = "42";
    numberInput.dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "LogicTimerSensor",
      "onDuration",
      42,
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();
  });

  it("keeps a typed value across a change-detection cycle mid-edit (trackBy regression)", () => {
    // Reported bug: the editor's global zone.js hooks re-run change
    // detection on every keystroke (the (keydown.enter) binding registers a
    // real keydown listener). Without a stable trackBy, *ngFor's identity
    // diffing tore down and rebuilt the <input> DOM node on every such
    // cycle, discarding whatever had just been typed but not yet committed.
    setItem("LogicTimerSensor", [
      {
        Key: "LogicTimerSensor",
        Value: {
          onDuration: 5.0,
          offDuration: 5.0,
          timeElapsedInCurrentState: 0,
          displayCyclesMode: false,
        },
      },
    ]);

    let numberInput = fixture.nativeElement.querySelector(
      "input[type=number]",
    ) as HTMLInputElement;
    numberInput.value = "42";
    // Simulate an incidental app-wide change-detection tick firing while the
    // field still holds an uncommitted keystroke.
    fixture.detectChanges();
    // Re-query rather than reuse the captured reference: a torn-down/rebuilt
    // node would leave `numberInput` pointing at a detached element, masking
    // the bug from a naive assertion on the stale reference.
    numberInput = fixture.nativeElement.querySelector(
      "input[type=number]",
    ) as HTMLInputElement;
    expect(numberInput.value).toBe("42");
  });

  it("clamps a number field to the catalogue's soft bounds on commit", () => {
    setItem("LogicRibbonReader", [
      { Key: "LogicRibbonReader", Value: { selectedBit: 1 } },
    ]);

    const numberInput = fixture.nativeElement.querySelector(
      "input[type=number]",
    ) as HTMLInputElement;
    numberInput.value = "99";
    numberInput.dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "LogicRibbonReader",
      "selectedBit",
      3,
    );
  });

  it("commits a checkbox field immediately on change", () => {
    setItem("LogicTimerSensor", [
      { Key: "Switch", Value: { switchedOn: true } },
    ]);

    const checkbox = fixture.nativeElement.querySelector(
      "input[type=checkbox]",
    ) as HTMLInputElement;
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "Switch",
      "switchedOn",
      false,
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();
  });

  it("offers to add automation settings on a building with no data yet, and commits on click", () => {
    setItem("LogicTimerSensor", undefined);

    const addButton = fixture.nativeElement.querySelector(
      ".building-setting-add",
    ) as HTMLButtonElement;
    expect(addButton).not.toBeNull();

    addButton.click();

    expect(component.blueprintItem.addBuildingSetting).toHaveBeenCalledWith(
      "LogicTimerSensor",
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();
  });

  it("does not offer to add settings for a building with no creatable keys", () => {
    setItem("Door", [{ Key: "Door", Value: { requestedState: 1 } }]);
    expect(
      fixture.nativeElement.querySelector(".building-setting-add"),
    ).toBeNull();
  });

  it("renders no editable row for a null Value, without crashing (CodeRabbit #212)", () => {
    // A hand-edited file or a mod version we don't know about could leave a
    // known Key with a null/malformed Value. rows() must skip it rather than
    // render a blank editable control backed by nothing.
    setItem("SomeBuilding", [{ Key: "Switch", Value: null as any }]);

    expect(() => fixture.detectChanges()).not.toThrow();
    expect(fixture.nativeElement.querySelector("fieldset")).toBeNull();
    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
  });

  it("caps a string field at the catalogue's max length, in the template and the handler", () => {
    setItem("LogicAlarm", [
      {
        Key: "LogicAlarm",
        Value: {
          notificationName: "short",
          notificationTooltip: "t",
          notificationType: 0,
          pauseOnNotify: false,
          zoomOnNotify: false,
          cooldown: 1,
        },
      },
    ]);

    const nameInput = fixture.nativeElement.querySelector(
      "input[type=text]",
    ) as HTMLInputElement;
    // notificationName's catalogue max is 200.
    expect(nameInput.maxLength).toBe(200);

    // A programmatic value (e.g. a paste) can still exceed maxlength; the
    // handler must clamp it before it reaches setBuildingSetting.
    nameInput.value = "x".repeat(250);
    nameInput.dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "LogicAlarm",
      "notificationName",
      "x".repeat(200),
    );
  });

  // --- Threshold sensors -------------------------------------------------
  // IThresholdSwitch stores the raw sim value; the panel has to show what the
  // game's own side screen showed the player, and convert back on edit.

  function numberInput(): HTMLInputElement {
    return fixture.nativeElement.querySelector(
      ".building-setting-number",
    ) as HTMLInputElement;
  }

  it("shows an Atmo Sensor threshold in grams, not stored kilograms", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    expect(numberInput().value).toBe("500");
    expect(
      fixture.nativeElement.querySelector(".building-setting-unit").textContent,
    ).toBe("g");
    // Direction row comes first, so the threshold label is the second one.
    expect(
      Array.from(
        fixture.nativeElement.querySelectorAll(".building-setting-label"),
      ).map((e: any) => e.textContent.trim()),
    ).toEqual(["Active", "Pressure"]);
  });

  it("stores an edited gas pressure back in kilograms", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    input.value = "1500";
    input.dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
      "Threshold",
      1.5,
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();
  });

  it("shows a Thermo Sensor threshold in Celsius and stores Kelvin", () => {
    setItem("LogicTemperatureSensor", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 293.15, ActivateAboveThreshold: false },
      },
    ]);

    expect(numberInput().value).toBe("20");
    expect(
      fixture.nativeElement.querySelector(".building-setting-unit").textContent,
    ).toBe("°C");

    const input = numberInput();
    input.value = "-10";
    input.dispatchEvent(new Event("blur"));

    const call = (component.blueprintItem.setBuildingSetting as any).mock
      .calls[0];
    expect(call[0]).toBe("IThresholdSwitch");
    expect(call[1]).toBe("Threshold");
    expect(call[2]).toBeCloseTo(263.15, 9);
  });

  it("does not write when an input is blurred without being edited", () => {
    // The displayed value is rounded, so re-deriving a stored value from it
    // would nudge 293.153 K to 293.15 and detach rawSource for nothing.
    setItem("LogicTemperatureSensor", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 293.153, ActivateAboveThreshold: true },
      },
    ]);

    numberInput().dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    expect(emitBlueprintChanged).not.toHaveBeenCalled();
  });

  it("hides the stowaway Switch key a copied sensor carries", () => {
    // Sensors extend Switch, so the mod's Switch handler stores the sensor's
    // sampled output. It round-trips, but it is not a setting.
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
      { Key: "Switch", Value: { switchedOn: true } },
    ]);

    // No checkbox at all: ActivateAboveThreshold renders as an above/below
    // toggle, and switchedOn is not rendered.
    expect(
      fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
    ).toBe(0);
    expect(component.rows.map((r: any) => `${r.key}.${r.field}`)).toEqual([
      "IThresholdSwitch.ActivateAboveThreshold",
      "IThresholdSwitch.Threshold",
    ]);
    // ...and it is not reported as an unrecognized preserved setting either.
    expect(
      fixture.nativeElement.querySelector(".building-setting-other"),
    ).toBeNull();
  });

  it("shows an unset threshold as Not set, with a control to set it", () => {
    setItem("LogicPressureSensorGas", undefined);

    expect(
      fixture.nativeElement
        .querySelector(".building-setting-label")
        .textContent.replace(/\s+/g, " ")
        .trim(),
    ).toBe("Pressure (Not set)");
    expect(
      fixture.nativeElement.querySelector(".building-setting-unset")
        .textContent,
    ).toBe("(Not set)");
    // No number input and no direction toggle until it is set.
    expect(
      fixture.nativeElement.querySelector(".building-setting-number"),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(".building-setting-toggle"),
    ).toBeNull();
    // ...and no second, redundant "add" button offering the same thing.
    expect(
      fixture.nativeElement.querySelector(".building-setting-add"),
    ).toBeNull();
  });

  it("writes the key when the unset threshold is set", () => {
    setItem("LogicPressureSensorGas", undefined);

    (
      fixture.nativeElement.querySelector(
        ".building-setting-set",
      ) as HTMLButtonElement
    ).click();

    expect(component.blueprintItem.addBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
    );
    expect(component.blueprintItem.buildingData).toEqual([
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 1, ActivateAboveThreshold: true },
      },
    ]);
    expect(emitBlueprintChanged).toHaveBeenCalled();

    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(".building-setting-unset"),
    ).toBeNull();
    expect(numberInput().value).toBe("1000");
  });

  it("clears a stored threshold back to not set", () => {
    setItem("LogicPressureSensorGas", [
      { Key: "Switch", Value: { switchedOn: true } },
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 1.5, ActivateAboveThreshold: true },
      },
    ]);
    expect(component.canClearPrimary).toBe(true);

    const clear = fixture.nativeElement.querySelector(
      ".building-setting-clear",
    ) as HTMLButtonElement;
    // The button names what it clears, matching the "Pressure — (Not set)"
    // row it replaces.
    expect(clear.textContent.trim()).toBe("Clear Pressure");
    clear.click();

    expect(component.blueprintItem.removeBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
    );
    // The unrelated stowaway key is untouched.
    expect(component.blueprintItem.buildingData).toEqual([
      { Key: "Switch", Value: { switchedOn: true } },
    ]);
    expect(emitBlueprintChanged).toHaveBeenCalled();

    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(".building-setting-unset")
        .textContent,
    ).toBe("(Not set)");
  });

  it("offers no clear on a building that is not a threshold sensor", () => {
    setItem("LogicTimerSensor", [
      {
        Key: "LogicTimerSensor",
        Value: {
          onDuration: 5.0,
          offDuration: 5.0,
          timeElapsedInCurrentState: 0,
          displayCyclesMode: false,
        },
      },
    ]);

    expect(component.canClearPrimary).toBe(false);
    expect(component.primaryUnsetLabel).toBeNull();
    expect(
      fixture.nativeElement.querySelector(".building-setting-clear"),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(".building-setting-set"),
    ).toBeNull();
  });

  it("shows the critter sensor one clean group: no stowaway Switch, no duplicate threshold", () => {
    // A copied in-game sensor carries three keys. Only the own key's four
    // fields are shown; Switch (sampled output) and the redundant
    // IThresholdSwitch echo are suppressed.
    setItem("LogicCritterCountSensor", [
      { Key: "Switch", Value: { switchedOn: true } },
      {
        Key: "LogicCritterCountSensor",
        Value: {
          countThreshold: 7,
          activateOnGreaterThan: false,
          countCritters: true,
          countEggs: false,
        },
      },
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 7, ActivateAboveThreshold: false },
      },
    ]);

    expect(component.rows.map((r: any) => `${r.key}.${r.field}`)).toEqual([
      "LogicCritterCountSensor.countThreshold",
      "LogicCritterCountSensor.activateOnGreaterThan",
      "LogicCritterCountSensor.countCritters",
      "LogicCritterCountSensor.countEggs",
    ]);
    // countCritters + countEggs only — no "On" checkbox for the stowaway Switch.
    expect(
      fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
    ).toBe(2);
    expect(component.primaryUnsetLabel).toBeNull();
    expect(component.canClearPrimary).toBe(true);
  });

  it("mirrors a critter-sensor threshold edit onto the redundant echo", () => {
    setItem("LogicCritterCountSensor", [
      {
        Key: "LogicCritterCountSensor",
        Value: {
          countThreshold: 7,
          activateOnGreaterThan: false,
          countCritters: true,
          countEggs: false,
        },
      },
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 7, ActivateAboveThreshold: false },
      },
    ]);

    const input = numberInput();
    input.value = "12";
    input.dispatchEvent(new Event("blur"));

    const bd = component.blueprintItem.buildingData!;
    expect(
      bd.find((e) => e.Key == "LogicCritterCountSensor")!.Value.countThreshold,
    ).toBe(12);
    expect(bd.find((e) => e.Key == "IThresholdSwitch")!.Value.Threshold).toBe(
      12,
    );
  });

  it("sets and clears the critter sensor's canonical key", () => {
    setItem("LogicCritterCountSensor", [
      { Key: "Switch", Value: { switchedOn: true } },
    ]);
    expect(component.primaryUnsetLabel).toBe("Critter count");

    (
      fixture.nativeElement.querySelector(
        ".building-setting-set",
      ) as HTMLButtonElement
    ).click();
    expect(component.blueprintItem.addBuildingSetting).toHaveBeenCalledWith(
      "LogicCritterCountSensor",
    );
    expect(
      component.blueprintItem.buildingData!.find(
        (e) => e.Key == "LogicCritterCountSensor",
      )!.Value,
    ).toEqual({
      countThreshold: 0,
      activateOnGreaterThan: true,
      countCritters: true,
      countEggs: true,
    });

    // Now clear: drops both the own key and the redundant echo, keeps Switch.
    setItem("LogicCritterCountSensor", [
      { Key: "Switch", Value: { switchedOn: true } },
      {
        Key: "LogicCritterCountSensor",
        Value: {
          countThreshold: 7,
          activateOnGreaterThan: false,
          countCritters: true,
          countEggs: false,
        },
      },
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 7, ActivateAboveThreshold: false },
      },
    ]);
    fixture.detectChanges();
    const clear = fixture.nativeElement.querySelector(
      ".building-setting-clear",
    ) as HTMLButtonElement;
    expect(clear.textContent.trim()).toBe("Clear Critter count");
    clear.click();
    expect(component.blueprintItem.buildingData).toEqual([
      { Key: "Switch", Value: { switchedOn: true } },
    ]);
  });

  it("shows an element sensor one Element row, no stowaway Switch", () => {
    setItem("LogicElementSensorGas", [
      { Key: "Switch", Value: { switchedOn: true } },
      { Key: "Filterable", Value: { SelectedTag: "Oxygen" } },
    ]);

    expect(component.rows.map((r: any) => `${r.key}.${r.field}`)).toEqual([
      "Filterable.SelectedTag",
    ]);
    expect(component.rows[0].type).toBe("element");
    expect(component.rows[0].elementForceTag).toBe("Gas");
    expect(
      fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
    ).toBe(0);
    expect(
      fixture.nativeElement.querySelector(".building-setting-element"),
    ).not.toBeNull();
    expect(component.canClearPrimary).toBe(true);
  });

  it("commits a picked element as Filterable.SelectedTag; None maps to Void", () => {
    setItem("LogicElementSensorGas", [
      { Key: "Filterable", Value: { SelectedTag: "Oxygen" } },
    ]);
    component.elementPickerRow = component.rows[0];

    component.onElementPicked({ id: "Hydrogen" } as any);
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "Filterable",
      "SelectedTag",
      "Hydrogen",
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();

    component.elementPickerRow = component.rows[0];
    component.onElementPicked({ id: "None" } as any);
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "Filterable",
      "SelectedTag",
      "Void",
    );
  });

  it("labels a Void selection 'None' even though 'Void' is a real element id", () => {
    // The game ships an element whose id is "Void"; elementLabel must treat the
    // NONE_TAG sentinel as "nothing selected" before it resolves an element.
    vi.spyOn(BuildableElement, "getElementById").mockReturnValue({
      name: '<link="VOID">Void</link>',
    } as any);
    setItem("GasFilter", [
      { Key: "Filterable", Value: { SelectedTag: "Void" } },
    ]);

    expect(component.rows[0].element).toBeUndefined();
    expect(component.elementLabel(component.rows[0])).toBe("None");
  });

  it("renders an accepted-materials filter as one chip per tag", () => {
    // Cuprite resolves to an element (Copper Ore); HatchEgg does not -- the
    // site has no model for critter/seed tags, and a storage filter carries
    // them routinely, so the raw name must still be shown.
    setItem("SolidConduitInbox", [
      {
        Key: "TreeFilterable",
        Value: {
          acceptedTagSet:
            '[{"Name":"Cuprite","IsValid":true},{"Name":"HatchEgg","IsValid":true}]',
          onlyFetchMarkedItems: false,
        },
      },
    ]);

    const row = component.rows.find((r: any) => r.type === "tagSet")!;
    expect(row.tags!.map((t: any) => t.name)).toEqual(["Cuprite", "HatchEgg"]);
    expect(component.tagLabel(row.tags![1])).toBe("HatchEgg");
    expect(
      fixture.nativeElement.querySelectorAll(".building-setting-tag").length,
    ).toBe(2);
  });

  // `rows` rebuilds its ResolvedTag objects on every change-detection pass, so
  // without a trackBy Angular tears down each chip and its remove button even
  // when the filter has not changed -- and a remove button holding focus loses
  // it mid-keyboard-navigation. Same failure as the trackByRow regression above.
  it("keeps chip nodes across a change-detection cycle (trackBy regression)", () => {
    setItem("SolidConduitInbox", [
      {
        Key: "TreeFilterable",
        Value: {
          acceptedTagSet:
            '[{"Name":"Cuprite","IsValid":true},{"Name":"HatchEgg","IsValid":true}]',
          onlyFetchMarkedItems: false,
        },
      },
    ]);

    const before = fixture.nativeElement.querySelector(
      ".building-setting-tag-remove",
    ) as HTMLButtonElement;
    before.focus();
    // An incidental app-wide tick, of the kind a keystroke elsewhere produces.
    fixture.detectChanges();
    // Re-query: a rebuilt node leaves `before` detached, which would mask the
    // bug from an assertion on the stale reference.
    const after = fixture.nativeElement.querySelector(
      ".building-setting-tag-remove",
    ) as HTMLButtonElement;

    expect(after).toBe(before);
    expect(fixture.nativeElement.contains(document.activeElement)).toBe(true);
  });

  it("adds a picked material, writing the whole set back as a string", () => {
    setItem("SolidConduitInbox", [
      {
        Key: "TreeFilterable",
        Value: {
          acceptedTagSet: '[{"Name":"Cuprite","IsValid":true}]',
          onlyFetchMarkedItems: false,
        },
      },
    ]);
    component.elementPickerRow = component.rows.find(
      (r: any) => r.type === "tagSet",
    );

    component.onTagPicked({ id: "Ice" } as any);
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "TreeFilterable",
      "acceptedTagSet",
      '[{"Name":"Cuprite","IsValid":true},{"Name":"Ice","IsValid":true}]',
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();
  });

  it("ignores a duplicate pick and the None pseudo-element", () => {
    setItem("SolidConduitInbox", [
      {
        Key: "TreeFilterable",
        Value: {
          acceptedTagSet: '[{"Name":"Cuprite","IsValid":true}]',
          onlyFetchMarkedItems: false,
        },
      },
    ]);
    component.elementPickerRow = component.rows.find(
      (r: any) => r.type === "tagSet",
    );

    component.onTagPicked({ id: "Cuprite" } as any);
    component.onTagPicked({ id: "None" } as any);
    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
  });

  it("removes a tag through its chip button, including an unresolvable one", () => {
    setItem("SolidConduitInbox", [
      {
        Key: "TreeFilterable",
        Value: {
          acceptedTagSet:
            '[{"Name":"Cuprite","IsValid":true},{"Name":"HatchEgg","IsValid":true}]',
          onlyFetchMarkedItems: false,
        },
      },
    ]);

    const buttons = fixture.nativeElement.querySelectorAll(
      ".building-setting-tag-remove",
    );
    (buttons[1] as HTMLButtonElement).click();
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "TreeFilterable",
      "acceptedTagSet",
      '[{"Name":"Cuprite","IsValid":true}]',
    );
  });

  it("renders an empty filter without error, and offers no Set button", () => {
    setItem("StorageLockerSmart", [
      {
        Key: "TreeFilterable",
        Value: { acceptedTagSet: "[]", onlyFetchMarkedItems: false },
      },
    ]);

    const row = component.rows.find((r: any) => r.type === "tagSet")!;
    expect(row.tags).toEqual([]);
    expect(
      fixture.nativeElement.querySelector(".building-setting-tag-empty"),
    ).not.toBeNull();
    expect(component.canClearPrimary).toBe(true);
  });

  it("offers Set on a placed loader that has no filter yet", () => {
    setItem("SolidConduitInbox", [
      { Key: "BuildingEnabledButton", Value: { IsEnabled: true } },
    ]);
    expect(component.primaryUnsetLabel).toBe("Filter");

    (
      fixture.nativeElement.querySelector(
        ".building-setting-set",
      ) as HTMLButtonElement
    ).click();
    expect(component.blueprintItem.addBuildingSetting).toHaveBeenCalledWith(
      "TreeFilterable",
    );
    // The empty default the game itself writes on a fresh build.
    expect(
      component.blueprintItem.buildingData!.find(
        (e) => e.Key == "TreeFilterable",
      )!.Value,
    ).toEqual({ acceptedTagSet: "[]", onlyFetchMarkedItems: false });
  });

  // The checkbox is the game's "Allow Manual Use", which is ticked when the
  // stored automationOnly is false. Both directions are asserted because an
  // inversion applied on display but not on commit looks right until you click.
  it("shows Allow Manual Use inverted, and writes the negation back", () => {
    setItem("SolidConduitInbox", [
      { Key: "Automatable", Value: { automationOnly: true } },
    ]);

    const row = component.rows.find((r: any) => r.key === "Automatable")!;
    expect(row.label).toBe("Allow Manual Use");
    expect(row.displayValue).toBe(false);

    component.onFieldInput(row, true);
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "Automatable",
      "automationOnly",
      false,
    );
  });

  it("sets and clears an element sensor's Filterable key", () => {
    setItem("LogicElementSensorGas", [
      { Key: "Switch", Value: { switchedOn: true } },
    ]);
    expect(component.primaryUnsetLabel).toBe("Element");

    (
      fixture.nativeElement.querySelector(
        ".building-setting-set",
      ) as HTMLButtonElement
    ).click();
    expect(component.blueprintItem.addBuildingSetting).toHaveBeenCalledWith(
      "Filterable",
    );
    expect(
      component.blueprintItem.buildingData!.find((e) => e.Key == "Filterable")!
        .Value,
    ).toEqual({ SelectedTag: "Void" });

    setItem("LogicElementSensorGas", [
      { Key: "Switch", Value: { switchedOn: true } },
      { Key: "Filterable", Value: { SelectedTag: "Oxygen" } },
    ]);
    (
      fixture.nativeElement.querySelector(
        ".building-setting-clear",
      ) as HTMLButtonElement
    ).click();
    expect(component.blueprintItem.buildingData).toEqual([
      { Key: "Switch", Value: { switchedOn: true } },
    ]);
  });

  it("shows the clamped value back in the input, not what was typed", () => {
    // Stored is already at the 20kg RangeMax, so clamping 999999 lands on the
    // value the row already displays. The commit guard correctly skips the
    // write — but the input must not be left showing 999999 while the model
    // holds 20000.
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 20, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    expect(input.value).toBe("20000");

    input.value = "999999";
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();

    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    expect(numberInput().value).toBe("20000");
  });

  it("does not rewrite a stored value already outside the range on an untouched blur", () => {
    // An imported blueprint's stored Threshold can already sit outside the
    // sensor's soft display bounds. That value must be displayed and
    // preserved untouched — a blur with no edit must not clamp it onto the
    // boundary. This is the exact hole a clamp-before-no-op-check ordering
    // opens: 25 kg (25000 g display) is above the 20000 g RangeMax.
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 25, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    expect(input.value).toBe("25000");

    // No edit — the value round-trips through blur exactly as typed.
    input.value = "25000";
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();

    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    expect(numberInput().value).toBe("25000");
  });

  it("clamps a typed value to the sensor's own soft bounds and shows the clamped value", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    input.value = "999999";
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();

    // 20000 g is the 20 kg RangeMax, converted back to stored units.
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
      "Threshold",
      20,
    );
    expect(numberInput().value).toBe("20000");
  });

  it("relaxes step to 'any' when min isn't a step multiple (Thermo Sensor)", () => {
    // displayMin is -273.15 (0 K) with step 1 — a native number input
    // validates (value - min) as a step multiple, so a whole-degree value
    // like 20 would otherwise be marked :invalid and the spinner arrows
    // would walk fractional degrees instead of whole ones.
    setItem("LogicTemperatureSensor", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 293.15, ActivateAboveThreshold: true },
      },
    ]);

    expect(numberInput().getAttribute("step")).toBe("any");
  });

  it("keeps a numeric step when min is already step-aligned (Atmo Sensor)", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 1, ActivateAboveThreshold: true },
      },
    ]);

    expect(numberInput().getAttribute("step")).toBe("1");
  });

  it("clamps a value below the minimum up to the bound", () => {
    setItem("LogicTemperatureSensor", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 293.15, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    input.value = "-500";
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();

    // 0 K is the RangeMin, which is -273.15 °C.
    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
      "Threshold",
      0,
    );
    expect(numberInput().value).toBe("-273.15");
  });

  // --- Above/Below direction toggle ---------------------------------------

  function toggleOptions(): HTMLButtonElement[] {
    return Array.from(
      fixture.nativeElement.querySelectorAll(".building-setting-toggle-option"),
    );
  }

  it("renders the above/below direction as two options, not a checkbox", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    const options = toggleOptions();
    expect(options.map((b) => b.textContent.trim())).toEqual([
      "Above",
      "Below",
    ]);
    expect(options[0].classList.contains("selected")).toBe(true);
    expect(options[1].classList.contains("selected")).toBe(false);
    expect(
      fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
    ).toBe(0);

    const labels = Array.from(
      fixture.nativeElement.querySelectorAll(".building-setting-label"),
    ).map((e: any) => e.textContent.trim());
    expect(labels).toContain("Active");
  });

  it("marks Below as selected when the stored direction is false", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: false },
      },
    ]);

    const options = toggleOptions();
    expect(options[0].classList.contains("selected")).toBe(false);
    expect(options[1].classList.contains("selected")).toBe(true);
  });

  it("commits the direction when the other option is picked", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    toggleOptions()[1].click();

    expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
      "IThresholdSwitch",
      "ActivateAboveThreshold",
      false,
    );
    expect(emitBlueprintChanged).toHaveBeenCalled();

    fixture.detectChanges();
    expect(toggleOptions()[1].classList.contains("selected")).toBe(true);
  });

  it("does not push an undo step when the selected option is re-picked", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    toggleOptions()[0].click();

    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    expect(emitBlueprintChanged).not.toHaveBeenCalled();
  });

  it("gives the critter sensor the same above/below control", () => {
    setItem("LogicCritterCountSensor", [
      {
        Key: "LogicCritterCountSensor",
        Value: {
          countThreshold: 3,
          activateOnGreaterThan: false,
          countCritters: true,
          countEggs: false,
        },
      },
    ]);

    const options = toggleOptions();
    expect(options.map((b) => b.textContent.trim())).toEqual([
      "Above",
      "Below",
    ]);
    expect(options[1].classList.contains("selected")).toBe(true);
    // countCritters/countEggs stay ordinary on/off checkboxes.
    expect(
      fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
    ).toBe(2);
  });

  it("restores the stored value when a number field is emptied", () => {
    setItem("LogicPressureSensorGas", [
      {
        Key: "IThresholdSwitch",
        Value: { Threshold: 0.5, ActivateAboveThreshold: true },
      },
    ]);

    const input = numberInput();
    input.value = "";
    input.dispatchEvent(new Event("blur"));

    expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    expect(numberInput().value).toBe("500");
  });
  // Prioritizable, Door, Valve, capacity, name. No game database in this spec,
  // so the rows are the catalogue's unbounded fallback; the per-building ranges
  // are covered in the lib suite against the real database.
  describe("range-carrying settings", () => {
    const priority = (cls: number, value: number) =>
      JSON.stringify({ priority_class: cls, priority_value: value });

    it("shows a build priority as an editable 1-9 number", () => {
      setItem("StorageLocker", [
        {
          Key: "Prioritizable",
          Value: { masterPrioritySetting: priority(0, 9) },
        },
      ]);

      const input = fixture.nativeElement.querySelector(
        "input[type=number]",
      ) as HTMLInputElement;
      expect(fixture.nativeElement.textContent).toContain("Priority");
      expect(input.value).toBe("9");
      expect(input.getAttribute("min")).toBe("1");
      expect(input.getAttribute("max")).toBe("9");
    });

    it("writes an edited priority back into the serialized setting, class intact", () => {
      setItem("StorageLocker", [
        {
          Key: "Prioritizable",
          Value: { masterPrioritySetting: priority(0, 9) },
        },
      ]);
      const row = component.rows[0];

      component.onFieldInput(row, "3");

      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "Prioritizable",
        "masterPrioritySetting",
        '{"priority_class":0,"priority_value":3}',
      );
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(1);
    });

    it("pulls an out-of-range priority to the nearest bound", () => {
      setItem("StorageLocker", [
        {
          Key: "Prioritizable",
          Value: { masterPrioritySetting: priority(0, 5) },
        },
      ]);

      component.onFieldInput(component.rows[0], "42");

      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "Prioritizable",
        "masterPrioritySetting",
        '{"priority_class":0,"priority_value":9}',
      );
    });

    it("keeps a non-basic priority as a preserved setting rather than a misleading 1-9 row", () => {
      setItem("StorageLocker", [
        {
          Key: "Prioritizable",
          Value: { masterPrioritySetting: priority(3, 1) },
        },
      ]);

      expect(component.rows).toEqual([]);
      expect(component.otherKeys).toEqual(["Prioritizable"]);
      expect(fixture.nativeElement.textContent).toContain(
        "1 other stored setting",
      );
    });

    it("offers a door's states as a select showing the stored one", () => {
      setItem("PressureDoor", [{ Key: "Door", Value: { requestedState: 2 } }]);

      const select = fixture.nativeElement.querySelector(
        "select.building-setting-select",
      ) as HTMLSelectElement;
      const options = Array.from(select.options);
      expect(options.map((o) => o.textContent!.trim())).toEqual([
        "Auto",
        "Open",
        "Locked",
      ]);
      expect(options.find((o) => o.selected)!.textContent!.trim()).toBe(
        "Locked",
      );
    });

    it("commits a newly picked door state as a number, and nothing for the same state", () => {
      setItem("PressureDoor", [{ Key: "Door", Value: { requestedState: 0 } }]);

      component.onFieldInput(component.rows[0], "0");
      expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();

      component.onFieldInput(component.rows[0], "1");
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "Door",
        "requestedState",
        1,
      );
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(1);
    });

    it("still shows a stored door state it has no word for", () => {
      setItem("PressureDoor", [{ Key: "Door", Value: { requestedState: 7 } }]);

      const select = fixture.nativeElement.querySelector(
        "select.building-setting-select",
      ) as HTMLSelectElement;
      const selected = Array.from(select.options).find((o) => o.selected)!;
      expect(selected.textContent!.trim()).toBe("7");
    });

    it("edits a valve's flow in grams per second and stores kilograms", () => {
      setItem("LiquidValve", [{ Key: "Valve", Value: { DesiredFlow: 4.832 } }]);

      const input = fixture.nativeElement.querySelector(
        "input[type=number]",
      ) as HTMLInputElement;
      expect(input.value).toBe("4832");
      expect(fixture.nativeElement.textContent).toContain("g/s");

      component.onFieldInput(component.rows[0], "2500");
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "Valve",
        "DesiredFlow",
        2.5,
      );
    });

    it("does not write when an untouched capacity is blurred", () => {
      setItem("LiquidBottler", [
        { Key: "IUserControlledCapacity", Value: { UserMaxCapacity: 200 } },
      ]);

      component.onFieldInput(component.rows[0], "200");

      expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
    });

    it("leaves an untouched default name, markup and all, exactly as stored", () => {
      const savedName = '<link="STORAGELOCKER">Storage Bin</link>';
      setItem("StorageLocker", [{ Key: "UserNameable", Value: { savedName } }]);

      const input = fixture.nativeElement.querySelector(
        "input.building-setting-text",
      ) as HTMLInputElement;
      expect(input.value).toBe(savedName);
      expect(input.getAttribute("maxlength")).toBeNull();

      component.onFieldInput(component.rows[0], savedName, input);
      expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();

      component.onFieldInput(component.rows[0], "Seeds", input);
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "UserNameable",
        "savedName",
        "Seeds",
      );
    });
  });

  describe("read-only rows (SingleEntityReceptacle)", () => {
    it("renders the seed tag as text and only the toggle as a control", () => {
      setItem("PlanterBox", [
        {
          Key: "SingleEntityReceptacle",
          Value: {
            requestedEntityTag: "PrickleFlowerSeed",
            requestedEntityAdditionalFilterTag: "",
            autoReplaceEntity: true,
          },
        },
      ]);

      const readonly = Array.from(
        fixture.nativeElement.querySelectorAll(".building-setting-readonly"),
      ) as HTMLElement[];
      expect(readonly.map((e) => e.textContent?.trim())).toEqual([
        "PrickleFlowerSeed",
        "—",
      ]);
      expect(
        fixture.nativeElement.querySelector("input.building-setting-text"),
      ).toBeNull();
      expect(
        fixture.nativeElement.querySelectorAll('input[type="checkbox"]').length,
      ).toBe(1);

      component.onFieldInput(component.rows[2], false);
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "SingleEntityReceptacle",
        "autoReplaceEntity",
        false,
      );
    });
  });

  // Issues #254 and #268. Shapes from the mod source (DataTransferHelpers.cs);
  // bounds from the export are covered in the lib suite.
  describe("Storage Tile and radbolt thresholds", () => {
    const storageTile = (TargetTag: unknown, UserMaxCapacity = 734.5) =>
      setItem("StorageTile", [
        { Key: "StorageTile", Value: { TargetTag, UserMaxCapacity } },
      ]);

    it("shows a Storage Tile's item and capacity, and nothing as preserved", () => {
      vi.spyOn(BuildableElement, "getElementById").mockReturnValue({
        id: "Cuprite",
        name: "Copper Ore",
      } as any);
      storageTile("Cuprite");

      expect(component.rows.map((r: any) => `${r.label}:${r.type}`)).toEqual([
        "Filter:element",
        "Max capacity:float",
      ]);
      expect(component.rows[0].elementForceTag).toBe("Solid");
      expect(component.elementLabel(component.rows[0])).toBe("Copper Ore");
      const input = fixture.nativeElement.querySelector(
        "input[type=number]",
      ) as HTMLInputElement;
      expect(input.value).toBe("734.5");
      expect(component.otherKeys).toEqual([]);
      expect(fixture.nativeElement.textContent).not.toContain(
        "other stored setting",
      );
    });

    it("labels an unset tile None and a tag it cannot resolve by name", () => {
      storageTile("Void");
      expect(component.elementLabel(component.rows[0])).toBe("None");

      storageTile("BasicFabric");
      expect(component.rows[0].element).toBeUndefined();
      expect(component.elementLabel(component.rows[0])).toBe("BasicFabric");
    });

    it("commits a picked item to TargetTag, keeping the capacity beside it", () => {
      storageTile("Cuprite");
      component.elementPickerRow = component.rows[0];

      component.onElementPicked({ id: "Sandstone" } as any);

      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "StorageTile",
        "TargetTag",
        "Sandstone",
      );
      expect(component.blueprintItem.buildingData).toEqual([
        {
          Key: "StorageTile",
          Value: { TargetTag: "Sandstone", UserMaxCapacity: 734.5 },
        },
      ]);
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(1);
    });

    it("edits a Storage Tile's capacity", () => {
      storageTile("Cuprite");
      const capacity = component.rows.find(
        (r: any) => r.field === "UserMaxCapacity",
      )!;

      component.onFieldInput(capacity, "734.5");
      expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();

      component.onFieldInput(capacity, "512.25");
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "StorageTile",
        "UserMaxCapacity",
        512.25,
      );
    });

    it("edits a Radbolt Chamber's threshold in radbolts", () => {
      setItem("HEPBattery", [
        { Key: "HEPBattery", Value: { particleThreshold: 47 } },
      ]);

      const row = component.rows[0];
      expect([row.label, row.unitSuffix]).toEqual([
        "Radbolt threshold",
        "radbolts",
      ]);
      expect(fixture.nativeElement.textContent).toContain("radbolts");

      component.onFieldInput(row, "61");
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "HEPBattery",
        "particleThreshold",
        61,
      );
    });

    it("edits a Radbolt Generator's threshold and keeps Direction, which has its own row", () => {
      setItem("HighEnergyParticleSpawner", [
        {
          Key: "HighEnergyParticleSpawner",
          Value: { Direction: 2, particleThreshold: 83 },
        },
      ]);

      expect(component.rows.map((r: any) => r.field)).toEqual([
        "Direction",
        "particleThreshold",
      ]);
      // Offered clockwise, as a compass reads; the stored EightDirection runs
      // counter-clockwise from Up, so each label keeps its own integer.
      expect(component.rows[0].options?.map((o) => [o.label, o.value])).toEqual(
        [
          ["N", 0],
          ["NE", 7],
          ["E", 6],
          ["SE", 5],
          ["S", 4],
          ["SW", 3],
          ["W", 2],
          ["NW", 1],
        ],
      );
      component.onFieldInput(component.rows[1], "150");
      expect(component.blueprintItem.buildingData).toEqual([
        {
          Key: "HighEnergyParticleSpawner",
          Value: { Direction: 2, particleThreshold: 150 },
        },
      ]);
    });

    // Measured in game: built firing left stores Direction 2.
    it("writes the game's integer for the direction picked", () => {
      setItem("HighEnergyParticleRedirector", [
        { Key: "HighEnergyParticleRedirector", Value: { Direction: 2 } },
      ]);

      const row = component.rows[0];
      expect(row.displayValue).toBe(2);
      expect(row.options?.find((o) => o.value === 2)?.label).toBe("W");
      const east = row.options!.find((o) => o.label === "E")!;
      component.onFieldInput(row, String(east.value));
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "HighEnergyParticleRedirector",
        "Direction",
        6,
      );
    });

    it("pulls a negative threshold up to zero", () => {
      setItem("HEPBattery", [
        { Key: "HEPBattery", Value: { particleThreshold: 47 } },
      ]);

      component.onFieldInput(component.rows[0], "-5");
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "HEPBattery",
        "particleThreshold",
        0,
      );
    });

    // Both handlers write `{}` for a building whose state machine had not
    // started. There is nothing in it to call preserved.
    it("neither shows nor counts the empty Value a building that had not started exports", () => {
      setItem("HEPBattery", [{ Key: "HEPBattery", Value: {} }]);

      expect(component.rows).toEqual([]);
      expect(component.otherKeys).toEqual([]);
      expect(fixture.nativeElement.querySelector("fieldset")).toBeNull();
    });
  });

  // What a receptacle holds, picked from what the export says it accepts.
  describe("receptacle rows with the export's accepted entities", () => {
    const farmTile: BuildingSettingsInfo = {
      dataKeys: ["SingleEntityReceptacle"],
      receptacle: {
        type: "PlantablePlot",
        direction: "Top",
        rotatable: true,
        acceptedEntities: ["PrickleFlowerSeed", "BasicSingleHarvestPlantSeed"],
      },
    };
    const planted = (requestedEntityTag: string) => [
      {
        Key: "SingleEntityReceptacle",
        Value: {
          requestedEntityTag,
          requestedEntityAdditionalFilterTag: "",
          autoReplaceEntity: false,
        },
      },
    ];

    beforeEach(() => {
      withExportSettings({ FarmTile: farmTile });
      GameItem.load([
        { id: "PrickleFlowerSeed", name: "Blossom Seed", kind: "seed" },
        {
          id: "BasicSingleHarvestPlantSeed",
          name: "Mealwood Seed",
          kind: "seed",
        },
      ]);
    });

    it("offers an unset plot its own row, and sets it to an empty one", () => {
      setItem("FarmTile", undefined);
      expect(component.primaryUnsetLabel).toBe("Planted");

      component.setPrimary();
      expect(component.blueprintItem.buildingData).toEqual(planted(""));
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(1);
    });

    it("shows the seed by name with its picture, as a button that opens the picker", () => {
      setItem("FarmTile", planted("PrickleFlowerSeed"));

      const row = component.rows[0];
      expect([row.type, row.label, row.entityLabel]).toEqual([
        "entity",
        "Planted",
        "Blossom Seed",
      ]);
      expect(row.entityThumbUrl).toBe("assets/ui_thumb/PrickleFlowerSeed.webp");
      // Nothing first, then what the tile accepts by name.
      expect(row.entityChoices!.map((choice) => choice.label)).toEqual([
        "Nothing",
        "Blossom Seed",
        "Mealwood Seed",
      ]);

      const button = fixture.nativeElement.querySelector(
        "button.building-setting-element",
      ) as HTMLButtonElement;
      expect(button.textContent).toContain("Blossom Seed");
      expect(button.querySelector("img")!.getAttribute("src")).toBe(
        "assets/ui_thumb/PrickleFlowerSeed.webp",
      );
    });

    it("writes the picked seed, and an empty string for Nothing", () => {
      setItem("FarmTile", planted("PrickleFlowerSeed"));
      component.openEntityPicker(component.rows[0], new Event("click"));
      expect(component.choicePicker!.selectedId).toBe("PrickleFlowerSeed");

      component.onChoicePicked(component.choicePicker!.choices[2]);
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "SingleEntityReceptacle",
        "requestedEntityTag",
        "BasicSingleHarvestPlantSeed",
      );

      component.openEntityPicker(component.rows[0], new Event("click"));
      component.onChoicePicked(component.choicePicker!.choices[0]);
      expect(
        component.blueprintItem.setBuildingSetting,
      ).toHaveBeenLastCalledWith(
        "SingleEntityReceptacle",
        "requestedEntityTag",
        "",
      );
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(2);
    });

    it("does not write when the choice in force is picked again", () => {
      setItem("FarmTile", planted("PrickleFlowerSeed"));
      component.openEntityPicker(component.rows[0], new Event("click"));
      component.onChoicePicked(component.choicePicker!.choices[1]);
      expect(component.blueprintItem.setBuildingSetting).not.toHaveBeenCalled();
      expect(emitBlueprintChanged).not.toHaveBeenCalled();
    });

    it("keeps a stored seed the tile is not offered, by its id, in the list", () => {
      setItem("FarmTile", planted("Mod_StrangeSeed"));
      const row = component.rows[0];
      expect(row.entityLabel).toBe("Mod_StrangeSeed");
      expect(row.entityChoices!.map((choice) => choice.id)).toEqual([
        null,
        "PrickleFlowerSeed",
        "BasicSingleHarvestPlantSeed",
        "Mod_StrangeSeed",
      ]);
    });

    it("shows an empty plot as Nothing, with no picture", () => {
      setItem("FarmTile", planted(""));
      const row = component.rows[0];
      expect(row.entityLabel).toBe("Nothing");
      expect(row.entityThumbUrl).toBeUndefined();
      expect(
        fixture.nativeElement.querySelector(
          "button.building-setting-element img",
        ),
      ).toBeNull();
    });
  });

  // Skins and artworks: rows that exist without their Key, because the
  // building's own look is the Key being absent.
  describe("skin and artwork rows", () => {
    beforeEach(() => {
      BuildingSkin.load([
        {
          id: "Bed_canopy",
          prefabId: "Bed",
          name: "Canopy Cot",
          kind: "facade",
          imageRect: { x: 0, y: 0, w: 2, h: 2 },
        },
        { id: "Bed_plain", prefabId: "Bed", name: "Plain Cot", kind: "facade" },
        {
          id: "Canvas_Bad",
          prefabId: "Canvas",
          name: "Doodle",
          kind: "artwork",
          quality: "Bad",
          imageRect: { x: 0, y: 0, w: 2, h: 2 },
        },
      ]);
    });

    it("offers a building with skins its Skin row while nothing is stored", () => {
      setItem("Bed", undefined);

      expect(component.hasSettings).toBe(true);
      expect(component.skinRows.map((row) => [row.label, row.text])).toEqual([
        ["Skin", "Default"],
      ]);
      const [own, canopy, plain] = component.skinRows[0].choices;
      expect([own.id, own.thumbUrl]).toEqual([
        null,
        "assets/ui_thumb/Bed.webp",
      ]);
      expect([canopy.label, canopy.thumbUrl]).toEqual([
        "Canopy Cot",
        "assets/skin_thumb/Bed_canopy.webp",
      ]);
      // No render in the export: listed by name, with no picture to ask for.
      expect([plain.label, plain.thumbUrl]).toEqual(["Plain Cot", undefined]);

      const button = fixture.nativeElement.querySelector(
        "button.building-setting-skin",
      ) as HTMLButtonElement;
      expect(button.textContent).toContain("Default");
    });

    it("shows nothing for a building with no skins and none stored", () => {
      setItem("Wire", undefined);
      expect(component.skinRows).toEqual([]);
      expect(fixture.nativeElement.querySelector("fieldset")).toBeNull();
    });

    it("names the stored skin, and does not repeat it as a settings row or a preserved key", () => {
      setItem("Bed", [
        { Key: "BuildingFacade", Value: { CurrentFacade: "Bed_canopy" } },
      ]);
      expect(component.skinRows[0].text).toBe("Canopy Cot");
      expect(component.skinRows[0].thumbUrl).toBe(
        "assets/skin_thumb/Bed_canopy.webp",
      );
      expect(component.rows).toEqual([]);
      expect(component.otherKeys).toEqual([]);
    });

    it("sets the picked skin and goes back to the building's own look on Default", () => {
      setItem("Bed", undefined);
      component.openSkinPicker(component.skinRows[0], new Event("click"));
      expect(component.choicePicker!.selectedId).toBeNull();

      component.onChoicePicked(component.choicePicker!.choices[1]);
      expect(component.blueprintItem.setSkin).toHaveBeenCalledWith(
        "facade",
        "Bed_canopy",
      );
      expect(component.blueprintItem.buildingData).toEqual([
        { Key: "BuildingFacade", Value: { CurrentFacade: "Bed_canopy" } },
      ]);
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(1);

      fixture.detectChanges();
      component.openSkinPicker(component.skinRows[0], new Event("click"));
      component.onChoicePicked(component.choicePicker!.choices[0]);
      expect(component.blueprintItem.buildingData).toEqual([]);
      expect(emitBlueprintChanged).toHaveBeenCalledTimes(2);
    });

    it("does not commit when the look in force is picked again", () => {
      setItem("Bed", undefined);
      component.openSkinPicker(component.skinRows[0], new Event("click"));
      component.onChoicePicked(component.choicePicker!.choices[0]);
      expect(emitBlueprintChanged).not.toHaveBeenCalled();
    });

    it("keeps a stored skin the catalogue does not have, by id, and lets it be cleared", () => {
      setItem("Bed", [
        { Key: "BuildingFacade", Value: { CurrentFacade: "Mod_Bed_fancy" } },
      ]);
      const row = component.skinRows[0];
      expect(row.text).toBe("Mod_Bed_fancy");
      expect(row.choices.map((choice) => choice.id)).toEqual([
        null,
        "Bed_canopy",
        "Bed_plain",
        "Mod_Bed_fancy",
      ]);
    });

    it("shows a stored skin on a building the catalogue has none for", () => {
      setItem("Mod_Couch", [
        { Key: "BuildingFacade", Value: { CurrentFacade: "Mod_Couch_red" } },
      ]);
      expect(component.skinRows.map((row) => row.text)).toEqual([
        "Mod_Couch_red",
      ]);
    });

    it("offers a canvas its artworks under their own label", () => {
      setItem("Canvas", [
        { Key: "Artable", Value: { CurrentStage: "Canvas_Bad" } },
      ]);
      expect(
        component.skinRows.map((row) => [row.kind, row.label, row.text]),
      ).toEqual([["artwork", "Artwork", "Doodle"]]);
    });
  });

  describe("settings the export makes creatable", () => {
    it("names a second creatable Key on its button instead of calling it automation", () => {
      withExportSettings({
        Thing: {
          dataKeys: ["ITurboModeControl", "IActivationRangeTarget"],
          turboMode: { defaultOn: false, powerWatts: 1, turboPowerWatts: 2 },
          activationRange: {
            minValue: 0,
            maxValue: 100,
            wholeNumbers: true,
            defaultActivateValue: 100,
            defaultDeactivateValue: 0,
          },
        },
      });
      setItem("Thing", undefined);

      // Turbo mode is the primary Key, with its own (Not set) row.
      expect(component.primaryUnsetLabel).toBe("Turbo mode");
      expect(component.creatableSettings).toEqual([
        { key: "IActivationRangeTarget", label: "Set Activation range" },
      ]);
    });

    it("renders a suit dock's request as a two-way choice", () => {
      setItem("SuitLocker", [
        {
          Key: "SuitLocker",
          Value: { isConfigured: true, isWaitingForSuit: false },
        },
      ]);
      const options = Array.from(
        fixture.nativeElement.querySelectorAll(
          ".building-setting-toggle-option",
        ),
      ) as HTMLElement[];
      expect(options.map((o) => o.textContent?.trim())).toEqual([
        "Deliver Suit",
        "Leave Empty",
      ]);
      component.onFieldInput(component.rows[1], true);
      expect(component.blueprintItem.setBuildingSetting).toHaveBeenCalledWith(
        "SuitLocker",
        "isWaitingForSuit",
        true,
      );
    });
  });
});
