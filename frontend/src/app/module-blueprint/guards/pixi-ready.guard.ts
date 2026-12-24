import { CanActivateFn } from "@angular/router";
import { loadPixi } from "../drawing/pixi-loader";

// The editor's components use the global `PIXI` from their first lifecycle
// hook on, so an editor route is entered only once it exists.
export const pixiReadyGuard: CanActivateFn = () => loadPixi().then(() => true);
