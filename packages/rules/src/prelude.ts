/**
 * The script the host evaluates in each fresh QuickJS context before the
 * rule. It evaluates to a setup function that the host calls with its own
 * functions as arguments, so none of them is ever a global:
 *
 * - `settle(status, payload)` reports the run's outcome once: `"ok"` with
 *   the result as JSON, `"invalid"` with a message, `"export"`, or `"error"`
 *   with the thrown value described as JSON.
 * - `log(level, text)` receives one console line.
 * - `hostFetch(requestJson)`, passed only with the network permission,
 *   returns a promise for the response as JSON or rejects with a message.
 *
 * Setup captures every built-in the later code calls, removes `eval`,
 * replaces the `Function` constructor and its async and generator variants
 * with functions that throw, installs `console` and `fetch`, and returns
 * `drive(namespace, isPromise)`, which awaits the rule module's namespace,
 * calls its default export with the frozen view, and settles. Code that runs
 * after the rule's own code calls only captured built-ins and uses no
 * iterators, spreads, or prototype methods, so a rule that replaces globals
 * or prototypes changes nothing the host relies on.
 */
export const PRELUDE = String.raw`(function setup(settle, log, hostFetch, viewJson, limitsJson) {
  "use strict";
  const G = globalThis;
  const apply = Reflect.apply;
  const ownKeys = Reflect.ownKeys;
  const getOwnDescriptor = Reflect.getOwnPropertyDescriptor;
  const getPrototypeOf = Reflect.getPrototypeOf;
  const defineProperty = Reflect.defineProperty;
  const deleteProperty = Reflect.deleteProperty;
  const hasOwn = Object.hasOwn;
  const freeze = Object.freeze;
  const create = Object.create;
  const isArray = Array.isArray;
  const isFinite = Number.isFinite;
  const isInteger = Number.isInteger;
  const ObjectPrototype = Object.prototype;
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const toStringValue = String;
  const slice = String.prototype.slice;
  const toLowerCase = String.prototype.toLowerCase;
  const TypeErrorConstructor = TypeError;

  const limits = parse(limitsJson);
  const ROOT = "the result";
  const MAX_DEPTH = 8;
  const MAX_ITEMS = 1000;

  function cut(text, max) {
    return text.length > max ? apply(slice, text, [0, max]) : text;
  }

  // Code from strings never runs: QuickJS evaluates only the rule's module.
  function blocked(name) {
    return function () {
      throw new TypeErrorConstructor(name + " is not available to rules");
    };
  }
  const functionKinds = [
    [Function.prototype, "Function"],
    [getPrototypeOf(async function () {}), "AsyncFunction"],
    [getPrototypeOf(function* () {}), "GeneratorFunction"],
    [getPrototypeOf(async function* () {}), "AsyncGeneratorFunction"],
  ];
  for (let i = 0; i < functionKinds.length; i++) {
    const prototype = functionKinds[i][0];
    const stub = blocked(functionKinds[i][1]);
    defineProperty(stub, "prototype", { value: prototype, writable: false });
    defineProperty(prototype, "constructor", { value: stub, writable: false, enumerable: false, configurable: false });
    if (i === 0) defineProperty(G, "Function", { value: stub, writable: true, enumerable: false, configurable: true });
  }
  deleteProperty(G, "eval");

  const INVALID = {};
  let invalidMessage = "";
  function invalid(message) {
    invalidMessage = message;
    throw INVALID;
  }

  // Writes plain data as JSON without calling anything the value defines:
  // no getters, toJSON, or iterators. Rejects other values, and JSON longer
  // than the budget's characters.
  function budgetFor(label, max) {
    return { label: label, max: max, left: max };
  }

  function spend(budget, length) {
    budget.left -= length;
    if (budget.left < 0) invalid(budget.label + " is longer than " + budget.max + " characters as JSON");
  }

  function serialize(value, path, depth, budget) {
    const type = typeof value;
    let out;
    if (type === "string") {
      // Quotes and escapes only add to the length.
      if (value.length + 2 > budget.left) spend(budget, value.length + 2);
      out = stringify(value);
    } else if (type === "number") {
      if (!isFinite(value)) invalid(path + " must be a finite number");
      out = stringify(value);
    } else if (type === "boolean") out = value ? "true" : "false";
    else if (value === null) out = "null";
    else if (type !== "object") invalid(path + " must be plain data, not a " + type);
    else {
      if (depth >= MAX_DEPTH) invalid(path + " is nested more than " + MAX_DEPTH + " levels deep or contains itself");
      return isArray(value) ? serializeArray(value, path, depth, budget) : serializeObject(value, path, depth, budget);
    }
    spend(budget, out.length);
    return out;
  }

  function serializeArray(value, path, depth, budget) {
    const lengthDescriptor = getOwnDescriptor(value, "length");
    const length = lengthDescriptor === undefined ? undefined : lengthDescriptor.value;
    if (typeof length !== "number" || !isInteger(length) || length < 0) invalid(path + " must be plain data");
    if (length > MAX_ITEMS) invalid(path + " has more than " + MAX_ITEMS + " items");
    spend(budget, 2);
    let out = "[";
    for (let i = 0; i < length; i++) {
      const itemPath = path + "[" + i + "]";
      const descriptor = getOwnDescriptor(value, "" + i);
      if (descriptor === undefined) invalid(itemPath + " is missing");
      if (!hasOwn(descriptor, "value")) invalid(itemPath + " is a getter");
      if (descriptor.value === undefined) invalid(itemPath + " is undefined");
      if (i > 0) {
        spend(budget, 1);
        out += ",";
      }
      out += serialize(descriptor.value, itemPath, depth + 1, budget);
    }
    return out + "]";
  }

  function serializeObject(value, path, depth, budget) {
    const prototype = getPrototypeOf(value);
    if (prototype !== ObjectPrototype && prototype !== null) invalid(path + " must be a plain object or array");
    const keys = ownKeys(value);
    if (keys.length > MAX_ITEMS) invalid(path + " has more than " + MAX_ITEMS + " fields");
    spend(budget, 2);
    let out = "{";
    let first = true;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (typeof key !== "string") invalid(path + " has a symbol key");
      const fieldPath = path === ROOT ? key : path + "." + key;
      const descriptor = getOwnDescriptor(value, key);
      if (descriptor === undefined) continue;
      if (!hasOwn(descriptor, "value")) invalid(fieldPath + " is a getter");
      if (!descriptor.enumerable || descriptor.value === undefined) continue;
      const name = stringify(key) + ":";
      spend(budget, name.length + (first ? 0 : 1));
      out += (first ? "" : ",") + name + serialize(descriptor.value, fieldPath, depth + 1, budget);
      first = false;
    }
    return out + "}";
  }

  function describe(error) {
    let name = "Error";
    let message = "";
    let stack = "";
    try {
      if (error !== null && (typeof error === "object" || typeof error === "function")) {
        const n = error.name;
        const m = error.message;
        const s = error.stack;
        if (typeof n === "string") name = n;
        if (typeof m === "string") message = m;
        if (typeof s === "string") stack = s;
      } else {
        name = "";
        message = toStringValue(error);
      }
    } catch (_) {
      message = "the rule threw a value that can't be read";
    }
    return "{\"name\":" + stringify(cut(name, 200)) + ",\"message\":" + stringify(cut(message, 2000)) + ",\"stack\":" + stringify(cut(stack, 8000)) + "}";
  }

  function format(value) {
    const type = typeof value;
    if (type === "string") return value;
    if (type !== "object" || value === null) return type === "function" ? "[function]" : toStringValue(value);
    try {
      const json = stringify(value);
      return typeof json === "string" ? json : "[object]";
    } catch (_) {
      return "[object]";
    }
  }

  const levels = ["log", "info", "warn", "error"];
  const consoleObject = create(ObjectPrototype);
  for (let i = 0; i < levels.length; i++) {
    const level = i;
    defineProperty(consoleObject, levels[i], {
      value: function (...values) {
        let line = "";
        for (let j = 0; j < values.length && line.length <= limits.logLength; j++) line += (j === 0 ? "" : " ") + format(values[j]);
        log(level, cut(line, limits.logLength));
      },
      enumerable: true,
    });
  }
  defineProperty(G, "console", { value: freeze(consoleObject), writable: true, enumerable: false, configurable: true });

  if (hostFetch !== undefined) {
    const fetch = async function fetch(input, init) {
      if (typeof input !== "string") throw new TypeErrorConstructor("fetch takes the address as a string");
      let request;
      try {
        request = "{\"url\":" + stringify(input) + ",\"init\":" + (init === undefined ? "null" : serialize(init, "init", 0, budgetFor("init", 64 * 1024))) + "}";
      } catch (error) {
        if (error === INVALID) throw new TypeErrorConstructor(invalidMessage);
        throw error;
      }
      let raw;
      try {
        raw = await hostFetch(request);
      } catch (message) {
        throw new TypeErrorConstructor(typeof message === "string" ? message : "fetch failed");
      }
      return response(parse(raw));
    };
    defineProperty(G, "fetch", { value: fetch, writable: true, enumerable: false, configurable: true });
  }

  function response(raw) {
    const headers = create(null);
    for (let i = 0; i < raw.headers.length; i++) headers[raw.headers[i][0]] = raw.headers[i][1];
    const lookup = function (name) {
      return apply(toLowerCase, toStringValue(name), []);
    };
    const body = raw.body;
    return freeze({
      ok: raw.status >= 200 && raw.status <= 299,
      status: raw.status,
      statusText: raw.statusText,
      url: raw.url,
      redirected: raw.redirected,
      headers: freeze({
        get(name) {
          const key = lookup(name);
          return hasOwn(headers, key) ? headers[key] : null;
        },
        has(name) {
          return hasOwn(headers, lookup(name));
        },
      }),
      async text() {
        return body;
      },
      async json() {
        return parse(body);
      },
    });
  }

  function deepFreeze(value) {
    if (typeof value === "object" && value !== null) {
      const keys = ownKeys(value);
      for (let i = 0; i < keys.length; i++) deepFreeze(value[keys[i]]);
      freeze(value);
    }
    return value;
  }
  const view = deepFreeze(parse(viewJson));

  async function run(namespace, isPromise) {
    let rule;
    try {
      const exports = isPromise ? await namespace : namespace;
      rule = exports.default;
    } catch (error) {
      settle("error", describe(error));
      return;
    }
    if (typeof rule !== "function") {
      settle("export", "");
      return;
    }
    let value;
    try {
      value = await rule(view);
    } catch (error) {
      settle("error", describe(error));
      return;
    }
    let json;
    try {
      json = value === undefined || value === null ? "null" : serialize(value, ROOT, 0, budgetFor(ROOT, limits.resultLength));
    } catch (error) {
      if (error === INVALID) settle("invalid", invalidMessage);
      else settle("error", describe(error));
      return;
    }
    settle("ok", json);
  }

  return freeze({
    drive(namespace, isPromise) {
      run(namespace, isPromise);
    },
    describe,
  });
})`;
