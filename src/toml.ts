export type TomlValue =
  | null
  | boolean
  | number
  | string
  | TomlValue[]
  | { [key: string]: TomlValue };

export interface TomlMergeResult {
  changed: boolean;
  value: TomlValue;
}

export function mergeMissingTomlValues(existing: TomlValue, incoming: TomlValue): TomlMergeResult {
  if (!isPlainObject(existing) || !isPlainObject(incoming)) {
    throw new Error("expected TOML table while merging migrated config values");
  }

  const result = cloneTomlValue(existing) as { [key: string]: TomlValue };
  const changed = mergeMissingTomlTable(result, incoming);
  return { changed, value: result };
}

function mergeMissingTomlTable(
  existing: { [key: string]: TomlValue },
  incoming: { [key: string]: TomlValue },
): boolean {
  let changed = false;
  for (const [key, incomingValue] of Object.entries(incoming)) {
    const existingValue = existing[key];
    if (existingValue === undefined) {
      existing[key] = cloneTomlValue(incomingValue);
      changed = true;
      continue;
    }
    if (isPlainObject(existingValue) && isPlainObject(incomingValue)) {
      changed = mergeMissingTomlTable(existingValue, incomingValue) || changed;
    }
  }
  return changed;
}

function cloneTomlValue(value: TomlValue): TomlValue {
  if (Array.isArray(value)) {
    return value.map(cloneTomlValue);
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, cloneTomlValue(child)]),
    );
  }
  return value;
}

function isPlainObject(value: TomlValue): value is { [key: string]: TomlValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
