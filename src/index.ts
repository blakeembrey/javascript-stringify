import { toString } from "./stringify";
import { stringifyPath } from "./quote";
import { Next, ToString } from "./types";

export interface Options {
  maxDepth?: number;
  maxValues?: number;
  references?: boolean;
  skipUndefinedProperties?: boolean;
}

/**
 * Root path node.
 */
const ROOT_SENTINEL = Symbol("root");

interface ReferencePath {
  root?: Collection;
  keys: PropertyKey[];
}

interface Collection {
  type: "Map" | "Set";
  path: ReferencePath;
  depth: number;
  entries?: string;
  name?: string;
}

/**
 * Stringify any JavaScript value.
 */
export function stringify(
  value: any,
  replacer?: ToString | null,
  indent?: string | number | null,
  options: Options = {},
) {
  const space = typeof indent === "string" ? indent : " ".repeat(indent || 0);
  const path: PropertyKey[] = [];
  const stack = new Set();
  const tracking = new Map<any, ReferencePath>();
  const unpack = new Map<ReferencePath, ReferencePath>();
  let root: Collection | undefined;
  const currentPath = (): ReferencePath => ({
    root,
    keys: path.slice(root?.depth ?? 1),
  });
  let valueCount = 0;

  const {
    maxDepth = 100,
    references = false,
    skipUndefinedProperties = false,
    maxValues = 100000,
  } = options;

  // Wrap replacer function to support falling back on supported stringify.
  const valueToString = replacerToString(replacer);

  // Every time you call `next(value)` execute this function.
  const onNext: Next = (value, key, type) => {
    if (++valueCount > maxValues) return;
    if (skipUndefinedProperties && value === undefined) return;
    if (path.length > maxDepth) return;

    // Reference paths inside a Map or Set index its temporary entries array.
    if (references && type) {
      const collection: Collection = {
        type,
        path: currentPath(),
        depth: path.length,
      };
      root = collection;
      const before = unpack.size;
      const entries = valueToString(value, space, onNext, key);
      root = collection.path.root;

      // Delay insertion so placeholder keys and members cannot coalesce.
      if (before === unpack.size) return entries;
      collection.entries = entries;
      return "";
    }

    // An undefined key is treated as an out-of-band "value".
    if (key === undefined) return valueToString(value, space, onNext, key);

    path.push(key);
    const result = builder(value, key === ROOT_SENTINEL ? undefined : key);
    path.pop();
    return result;
  };

  const builder: Next = references
    ? (value, key) => {
        if (
          value !== null &&
          (typeof value === "object" ||
            typeof value === "function" ||
            typeof value === "symbol")
        ) {
          // Track nodes to restore later.
          if (tracking.has(value)) {
            unpack.set(currentPath(), tracking.get(value)!);
            // Use `undefined` as temporaray stand-in for referenced nodes
            return valueToString(undefined, space, onNext, key);
          }

          // Track encountered nodes.
          tracking.set(value, currentPath());
        }

        return valueToString(value, space, onNext, key);
      }
    : (value, key) => {
        // Stop on recursion.
        if (stack.has(value)) return;

        stack.add(value);
        const result = valueToString(value, space, onNext, key);
        stack.delete(value);
        return result;
      };

  const result = onNext(value, ROOT_SENTINEL);

  // Attempt to restore circular references.
  if (unpack.size) {
    const sp = space ? " " : "";
    const eol = space ? "\n" : "";
    let wrapper = `var x${sp}=${sp}${result};${eol}`;

    let index = 0;
    let assignments = "";
    let populate = "";

    // Restoring paths must still work when the input used up maxValues.
    const pathKey: Next = (key) => valueToString(key, space, onNext, undefined);

    // Declare only the entry arrays used by a reference, outermost first.
    function access({ root, keys }: ReferencePath): string {
      if (!root) return "x" + stringifyPath(keys, pathKey);
      if (!root.name) {
        const target = access(root.path);
        const name = (root.name = `c${index++}`);
        const values = root.entries ?? `Array.from(${target})`;
        wrapper += `var ${name}${sp}=${sp}${values};${eol}`;
        if (root.entries !== undefined) {
          const insert = root.type === "Map" ? "set(v[0],v[1])" : "add(v)";
          populate += `${name}.forEach(function(v){${target}.${insert};});${eol}`;
        }
      }
      return root.name + stringifyPath(keys, pathKey);
    }

    for (const [key, value] of unpack.entries()) {
      assignments += `${access(key)}${sp}=${sp}${access(value)};${eol}`;
    }
    wrapper += assignments + populate;

    return `(function${sp}()${sp}{${eol}${wrapper}return x;${eol}}())`;
  }

  return result;
}

/**
 * Create `toString()` function from replacer.
 */
function replacerToString(replacer?: ToString | null): ToString {
  if (!replacer) return toString;

  return (value, space, next, key) => {
    return replacer(
      value,
      space,
      (value: any) => toString(value, space, next, key),
      key,
    );
  };
}
