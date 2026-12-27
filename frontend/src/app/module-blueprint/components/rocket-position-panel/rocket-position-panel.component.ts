import { Component } from "@angular/core";
import { BlueprintService } from "../../services/blueprint-service";

// Moves the rocket drawn behind the blueprint, one cell at a time, for when
// the automatic placement guessed wrong. Opened from the Rocket interior menu.
// Only the hull moves: the buildings stay where they are.
@Component({
  selector: "app-rocket-position-panel",
  templateUrl: "./rocket-position-panel.component.html",
  styleUrls: ["./rocket-position-panel.component.css"],
  standalone: false,
})
export class RocketPositionPanelComponent {
  constructor(private blueprintService: BlueprintService) {}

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
