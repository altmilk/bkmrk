import type { MenuItem } from "./Menu.svelte";
import type { ListedView, ManagerSource } from "./source.ts";
import { typedTag } from "./tree.ts";

export interface TagDialog {
  title: string;
  field?: { label: string; value: string };
  message?: string;
  confirm: string;
  danger?: boolean;
  submit(values: { text: string }): Promise<string | undefined>;
}

const number = new Intl.NumberFormat();
const FAILED = "Couldn't save the change.";

export function tagMenuItems(
  tag: string,
  count: string | undefined,
  actions: { onopen(view: ListedView): void; oncopylist(view: ListedView): void; rename(): void; remove(): void },
): MenuItem[] {
  const view: ListedView = { type: "tag", tag };
  return [
    { label: "Open all", icon: "external-link", count, run: () => actions.onopen(view) },
    { label: "Copy list", icon: "copy", run: () => actions.oncopylist(view) },
    { label: "Rename…", icon: "pencil", separated: true, action: "renameEntry", run: actions.rename },
    { label: "Remove from all…", icon: "trash-2", danger: true, action: "deleteEntry", run: actions.remove },
  ];
}

async function attempt<T>(source: ManagerSource, write: () => Promise<T>): Promise<T | { failed: true }> {
  try {
    return await write();
  } catch (error) {
    source.report(error);
    return { failed: true };
  }
}

const failed = (value: unknown): value is { failed: true } => typeof value === "object" && value !== null && "failed" in value;

export function renameTagDialog(tag: string, source: ManagerSource, announce: (text: string) => void, onrenamed: (to: string) => void): TagDialog {
  return {
    title: "Rename tag",
    field: { label: "Name", value: tag },
    confirm: "Rename",
    async submit({ text }) {
      const to = typedTag(text);
      if (to === "") return "Enter a name.";
      const result = await attempt(source, () => source.renameTag(tag, text));
      if (failed(result)) return FAILED;
      if (result === "invalid") return "Tags are at most 100 characters, with no control characters.";
      if (result === 0) announce(`No bookmarks have ${tag}.`);
      onrenamed(to);
      return undefined;
    },
  };
}

export function removeTagDialog(tag: string, total: number, source: ManagerSource, announce: (text: string) => void, onremoved: () => void): TagDialog {
  return {
    title: `Remove ${tag} from all bookmarks?`,
    message: `${number.format(total)} ${total === 1 ? "bookmark has" : "bookmarks have"} it.`,
    confirm: "Remove",
    danger: true,
    async submit() {
      const result = await attempt(source, () => source.removeTag(tag));
      if (failed(result)) return FAILED;
      if (result === 0) announce(`No bookmarks have ${tag}.`);
      onremoved();
      return undefined;
    },
  };
}
