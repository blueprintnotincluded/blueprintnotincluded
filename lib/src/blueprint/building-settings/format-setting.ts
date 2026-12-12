import { BniBuildingData } from '../../io/bni/bni-building';
import {
  decodeTagSet,
  isKnownSettingsKey,
  NONE_TAG,
  readSettingField,
  resolveSettingDescriptors,
  SETTINGS_CATALOG,
  SettingFieldDescriptor,
  toDisplayValue,
} from './settings-catalog';
import { GameItem } from '../../b-export/b-game-item';
import { BuildingSkin } from '../../b-export/b-building-skin';

const CYCLE_SECONDS = 600;

export interface FormattedSettingRow {
  field: string;
  label: string;
  text: string;
}

// Trims a fixed-decimal string down to its meaningful digits: 5.00 -> "5",
// 5.10 -> "5.1". toFixed alone would print every trailing zero.
function formatNumber(value: number, decimals: number): string {
  const text = value.toFixed(decimals);
  // decimals === 0 never produces a decimal point, so every trailing zero is
  // a real digit (10 -> "10", not "1") — only trim when there's a fractional
  // part to strip.
  return decimals === 0 ? text : text.replace(/\.?0+$/, '') || '0';
}

function formatDuration(seconds: number, displayCyclesMode: boolean | undefined): string {
  const base = `${formatNumber(seconds, 2)} s`;
  if (displayCyclesMode || seconds >= CYCLE_SECONDS)
    return `${base} (~${formatNumber(seconds / CYCLE_SECONDS, 2)} cycles)`;
  return base;
}

function formatFieldValue(
  descriptor: SettingFieldDescriptor,
  raw: any,
  value: Record<string, any>
): string {
  switch (descriptor.type) {
    case 'bool':
      if (descriptor.booleanLabels != null)
        return raw ? descriptor.booleanLabels.whenTrue : descriptor.booleanLabels.whenFalse;
      return (descriptor.invert ? !raw : raw) ? 'On' : 'Off';
    case 'string':
      return raw == null || raw === '' ? '—' : String(raw);
    case 'entity':
      // The seed, egg or item by its game name when the catalogue has it (a
      // mod's, or a newer game's, shows as the id the blueprint stores). The
      // empty string is the mod's "nothing requested".
      if (raw == null || raw === '') return 'Nothing';
      return GameItem.get(String(raw))?.name ?? String(raw);
    case 'skin':
      return BuildingSkin.get(String(raw))?.name ?? String(raw);
    case 'tagSet': {
      // Raw tag names, like 'element' above: resolving an id to a display name
      // is the frontend's job, and most of these are not elements at all (a
      // storage bin filter carries critter and seed tags).
      const tags = decodeTagSet(raw);
      return tags.length === 0 ? 'None' : tags.map(tag => tag.Name).join(', ');
    }
    case 'element':
      // The raw element id ("Oxygen"). The frontend resolves the pretty
      // display name; lib keeps no BuildableElement dependency here.
      return raw == null || raw === '' || raw === NONE_TAG ? 'None' : String(raw);
    case 'enum':
      return descriptor.enumLabels?.[raw] ?? String(raw);
    case 'int':
    case 'float':
      if (typeof raw !== 'number' || Number.isNaN(raw)) return String(raw);
      // A descriptor carrying an explicit suffix owns its own conversion —
      // the per-building threshold units (grams, °C, lux, germs, rads). The
      // unit switch below stays for the symbolic units that predate it.
      if (descriptor.unitSuffix != null) {
        const display = formatNumber(toDisplayValue(descriptor, raw), descriptor.decimals ?? 2);
        if (descriptor.unitSuffix === '') return display;
        // Unit words get a space ('80 g', '20 °C'); '%' binds tight, matching
        // both the game's side screens and the `unit` cases below.
        const separator = descriptor.unitSuffix === '%' ? '' : ' ';
        return `${display}${separator}${descriptor.unitSuffix}`;
      }
      switch (descriptor.unit) {
        case 's':
          return formatDuration(raw, value.displayCyclesMode);
        case 'cycleFraction':
          return `${formatNumber(raw * 100, 2)}% of cycle`;
        case 'bit':
          return `Bit ${raw}`;
        case '%':
          return `${formatNumber(raw * 100, 2)}%`;
        default:
          return formatNumber(raw, descriptor.type === 'int' ? 0 : 2);
      }
  }
}

// Formats one buildingData entry's known fields for display. Returns null
// when the Key is not in the curated catalogue — the caller falls back to
// the "N other stored settings (preserved)" line for those, and for any
// entry whose shape this throws on (mods can register their own Keys through
// the ModAPI, and a game update can add fields we don't know about yet).
export function formatBuildingDataEntry(
  entry: BniBuildingData,
  prefabId?: string
): FormattedSettingRow[] | null {
  // Known-ness is a property of the Key alone; a resolved descriptor list can
  // legitimately be empty for a known key (a sensor's stowaway `Switch`), and
  // that must not read as "unrecognized" and land in the preserved-count line.
  if (!isKnownSettingsKey(entry.Key)) return null;
  const descriptors =
    prefabId != null ? resolveSettingDescriptors(prefabId, entry.Key) : SETTINGS_CATALOG[entry.Key];

  const value = entry.Value ?? {};
  const rows: FormattedSettingRow[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.hidden) continue;
    // undefined covers both a missing field and a serialized one this descriptor
    // has nothing to show for (malformed, or guarded out) -- see readSettingField.
    const raw = readSettingField(descriptor, value);
    if (raw === undefined) continue;
    try {
      rows.push({
        field: descriptor.field,
        label: descriptor.labelKey,
        text: formatFieldValue(descriptor, raw, value),
      });
    } catch {
      // Unrecognized shape for this field — skip it rather than fail the
      // whole panel.
    }
  }
  return rows;
}
