import type { ToolSpec } from '@castroi/llm-providers';

/**
 * What changed in a tool since the parent approved it: a tool server can change a tool's
 * description or arguments under the same name, and all of it goes to the model.
 */

/** One field that differs; absent on the side that doesn't have it. */
export interface FieldChange {
  /** Where it is: `description`, `parameters › properties › date › description`. */
  path: string;
  before?: string;
  now?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON with every object's keys in order, so a server that only lists them in another order changed nothing. */
function inOrder(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inOrder).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${inOrder(value[key])}`).join(',')}}`;
}

/** Whether two definitions are the same, whatever order their keys are in. */
export function sameTool(a: ToolSpec, b: ToolSpec): boolean {
  return inOrder(a) === inOrder(b);
}

/** Every value of a definition by its place, as JSON. A list is one value; an odd key is quoted, so two places never share a name. */
function fields(value: unknown, path: string[], into: Map<string, string>): Map<string, string> {
  if (isRecord(value) && Object.keys(value).length > 0) {
    for (const [key, item] of Object.entries(value)) fields(item, [...path, /^[\w$-]+$/.test(key) ? key : JSON.stringify(key)], into);
  } else {
    into.set(path.join(' › '), inOrder(value));
  }
  return into;
}

/** The fields that differ between the definition the parent approved and the one the server lists now, each value as JSON. */
export function toolChanges(before: ToolSpec, now: ToolSpec): FieldChange[] {
  const old = fields(before, [], new Map());
  const current = fields(now, [], new Map());
  return [...new Set([...old.keys(), ...current.keys()])]
    .filter((path) => old.get(path) !== current.get(path))
    .map((path) => ({ path, ...(old.has(path) ? { before: old.get(path) } : {}), ...(current.has(path) ? { now: current.get(path) } : {}) }));
}
