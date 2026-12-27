import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MessageService } from "primeng/api";
import { Subject } from "rxjs";
import { BlueprintService } from "../../services/blueprint-service";
import { RocketPositionPanelComponent } from "./rocket-position-panel.component";

describe("RocketPositionPanelComponent", () => {
  let fixture: ComponentFixture<RocketPositionPanelComponent>;
  let service: any;
  let messages: { add: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    messages = { add: vi.fn() };
    service = {
      rocketPositionUncertain$: new Subject<string>(),
      rocketPositionOpen: true,
      metadata: { rocketInterior: "small" },
      moveRocketInterior: vi.fn(),
      resetRocketPosition: vi.fn(),
    };
    await TestBed.configureTestingModule({
      declarations: [RocketPositionPanelComponent],
      providers: [
        { provide: BlueprintService, useValue: service },
        { provide: MessageService, useValue: messages },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RocketPositionPanelComponent);
    fixture.detectChanges();
  });

  const find = (selector: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(selector);

  it("moves the rocket one cell the way each arrow points", () => {
    for (const [name, x, y] of [
      ["up", 0, 1],
      ["left", -1, 0],
      ["right", 1, 0],
      ["down", 0, -1],
    ] as const) {
      find(`.rocket-panel-${name}`)!.click();
      expect(service.moveRocketInterior).toHaveBeenLastCalledWith(x, y);
    }
  });

  it("goes back to the automatic position", () => {
    find(".rocket-panel-auto")!.click();
    expect(service.resetRocketPosition).toHaveBeenCalledTimes(1);
  });

  it("tells the author when the position is a guess", () => {
    expect(messages.add).not.toHaveBeenCalled();
    service.rocketPositionUncertain$.next("ambiguous");
    expect(messages.add.mock.lastCall![0].detail).toContain("several places");
    service.rocketPositionUncertain$.next("overflows");
    expect(messages.add.mock.lastCall![0].detail).toContain("do not fit");

    fixture.destroy();
    service.rocketPositionUncertain$.next("ambiguous");
    expect(messages.add).toHaveBeenCalledTimes(2);
  });

  it("shows only while open, on a blueprint with a rocket", () => {
    const shown = () => {
      fixture.detectChanges();
      return find(".rocket-panel") != null;
    };
    expect(shown()).toBe(true);
    service.metadata = {};
    expect(shown()).toBe(false);
    service.metadata = { rocketInterior: "medium" };
    expect(shown()).toBe(true);
    find(".rocket-panel-close")!.click();
    expect(shown()).toBe(false);
  });
});
