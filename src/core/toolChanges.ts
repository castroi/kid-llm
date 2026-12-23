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

/** Everything a definition tells the model about its arguments, each value as JSON by its place. */
export function toolArguments(tool: ToolSpec): { path: string; value: string }[] {
  return [...fields(tool.parameters, [], new Map())].map(([path, value]) => ({ path, value }));
}

/** A tool the server changed: as the parent approved it, and as the server lists it now. */
export interface ChangedTool {
  before: ToolSpec;
  now: ToolSpec;
}

/** A server's tools after it was asked for its list. */
export interface CheckedTools {
  /** The server's list, but a changed tool keeps the approved definition until the parent ticks the new one. */
  tools: ToolSpec[];
  on: string[];
  changed: Map<string, ChangedTool>;
  /** Tools that were on and aren't any more: changed, or no longer listed. */
  off: string[];
}

/**
 * What to keep of a server's tools now that it listed `listed`. A tool stays on only when its
 * definition is exactly the one it was turned on with. The new definition of a changed tool is not
 * put among the tools, so a save made for another reason can't store it as approved. `known`: the
 * changes found before, so one stays shown against what was approved first.
 */
export function checkTools(server: { tools: readonly ToolSpec[]; on: readonly string[] }, listed: readonly ToolSpec[], known: ReadonlyMap<string, ChangedTool> = new Map()): CheckedTools {
  const changed = new Map<string, ChangedTool>();
  const on: string[] = [];
  const tools = listed.map((now) => {
    const held = server.tools.find((tool) => tool.name === now.name);
    if (!held) return now;
    const earlier = known.get(now.name);
    if (server.on.includes(now.name) && sameTool(held, now)) {
      on.push(now.name);
      if (earlier) changed.set(now.name, earlier);
      return held;
    }
    const before = earlier?.before ?? held;
    if (!sameTool(before, now)) changed.set(now.name, { before, now });
    return before;
  });
  // In the order they were turned on, so a list in another order is no change.
  const still = server.on.filter((name) => on.includes(name));
  return { tools, on: still, changed, off: server.on.filter((name) => !still.includes(name)) };
}
