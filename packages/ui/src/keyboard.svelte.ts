import { getContext, setContext, untrack } from "svelte";
import { ACTIONS, bindingsOf, isMac, keyHint, keyText, type KeyAction } from "./keys.ts";

const KEY = Symbol("keyboard");

export class Keyboard {
  readonly mac = isMac();
  // Off until the settings arrive, so a page whose user turned them off never takes one.
  singleKeys = $state(false);
  pending = $state<string>();
  changes = $state(0);
  // A plain Map: `changes` tells its readers when it changes.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  readonly #added = new Map<KeyAction, (() => void)[]>();

  add(actions: Partial<Record<KeyAction, () => void>>): () => void {
    const entries = Object.entries(actions) as [KeyAction, () => void][];
    for (const [action, run] of entries) this.#added.set(action, [...(this.#added.get(action) ?? []), run]);
    // Components add actions in effects, which must not read the count they change.
    untrack(() => this.changes++);
    return () => {
      for (const [action, run] of entries) this.#added.set(action, (this.#added.get(action) ?? []).filter((found) => found !== run));
      untrack(() => this.changes++);
    };
  }

  added(action: KeyAction): (() => void) | undefined {
    return this.#added.get(action)?.at(-1);
  }

  keys(action: KeyAction): string[][] {
    return bindingsOf(action, this.singleKeys)
      .filter((binding) => binding.owner === undefined || binding.owner === "sidebar")
      .map((binding) => keyText(binding.keys, this.mac));
  }

  hint(action: KeyAction, label: string = ACTIONS[action].label): { title?: string; "aria-keyshortcuts"?: string } {
    return keyHint(action, label, this.mac, this.singleKeys);
  }
}

export function setKeyboard(keyboard: Keyboard): void {
  setContext(KEY, keyboard);
}

export function getKeyboard(): Keyboard | undefined {
  return getContext<Keyboard | undefined>(KEY);
}
