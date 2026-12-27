import { Component } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MessageService } from "primeng/api";
import { BlueprintService } from "../../services/blueprint-service";

// Moves the rocket drawn behind the blueprint, one cell at a time, for when
// the automatic placement guessed wrong. Opened from the Rocket interior menu,
// or by itself, with a notice, when that placement was one of several.
// Only the hull moves: the buildings stay where they are.
@Component({
  selector: "app-rocket-position-panel",
  templateUrl: "./rocket-position-panel.component.html",
  styleUrls: ["./rocket-position-panel.component.css"],
  standalone: false,
})
export class RocketPositionPanelComponent {
  constructor(
    private blueprintService: BlueprintService,
    messageService: MessageService,
  ) {
    blueprintService.rocketPositionUncertain$
      .pipe(takeUntilDestroyed())
      .subscribe(() =>
        messageService.add({
          severity: "info",
          summary: $localize`Rocket position uncertain`,
          detail: $localize`Your buildings could fit in several places. You can adjust the rocket's position with the panel on the right.`,
          life: 8000,
        }),
      );
  }

  get visible(): boolean {
    return (
      this.blueprintService.rocketPositionOpen &&
      this.blueprintService.metadata.rocketInterior != null
    );
  }

  // Cells, y up.
  move(x: number, y: number) {
    this.blueprintService.moveRocketInterior(x, y);
  }

  automatic() {
    const module = this.blueprintService.metadata.rocketInterior;
    if (module != null) this.blueprintService.setRocketInterior(module);
  }

  close() {
    this.blueprintService.rocketPositionOpen = false;
  }
}
