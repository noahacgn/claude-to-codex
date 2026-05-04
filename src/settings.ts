export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export function mergeJsonSettings(existing: JsonValue, incoming: JsonValue): JsonValue {
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const merged: { [key: string]: JsonValue } = {};
    for (const [key, value] of Object.entries(existing)) {
      merged[key] = cloneJsonValue(value);
    }
    for (const [key, incomingValue] of Object.entries(incoming)) {
      const existingValue = merged[key];
      merged[key] =
        existingValue === undefined
          ? cloneJsonValue(incomingValue)
          : mergeJsonSettings(existingValue, incomingValue);
    }
    return merged;
  }

  return cloneJsonValue(incoming);
}

function cloneJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue);
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, cloneJsonValue(child)]),
    );
  }
  return value;
}

function isPlainObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
