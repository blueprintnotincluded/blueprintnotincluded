// TODO input output should be a boolean?
export enum ConnectionType {
  POWER_INPUT,
  POWER_OUTPUT,
  GAS_INPUT,
  GAS_OUTPUT,
  LIQUID_INPUT,
  LIQUID_OUTPUT,
  LOGIC_INPUT,
  LOGIC_OUTPUT,
  SOLID_INPUT,
  SOLID_OUTPUT,
  NONE,
  LOGIC_RESET_UPDATE,
  LOGIC_CONTROL_INPUT,
  LOGIC_RIBBON_INPUT,
  LOGIC_RIBBON_OUTPUT,
  // Radbolt ports (Spaced Out): the cell a radbolt enters a building at and the cell it is
  // fired from. Not a pipe or wire network, so they belong to no overlay yet.
  HIGH_ENERGY_PARTICLE_INPUT,
  HIGH_ENERGY_PARTICLE_OUTPUT,
}
