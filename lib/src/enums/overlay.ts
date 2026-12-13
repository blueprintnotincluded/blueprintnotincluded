export enum Overlay {
  None = -1,
  Base,
  Power,
  Liquid,
  Gas,
  Automation,
  Oxygen,
  Conveyor,
  Decor,
  Light,
  Temperature,
  Room,
  Unknown,
  // Appended, not inserted: the enum's numbers are stored (a building's viewMode in the
  // database) and must not move.
  Radiation,
  // The site's own: the game has no overlay for its Backwall object layer.
  Backwall,
}
