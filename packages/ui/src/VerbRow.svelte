<script lang="ts">
  import type { BookmarkEdit } from "./bookmark-edit.svelte.ts";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import type { BookmarkRow } from "./source.ts";

  interface Props {
    bookmark: BookmarkRow;
    editor: BookmarkEdit;
    onmarkdown(mode: "copy" | "options"): void;
    onmore(anchor: HTMLElement): void;
    moreOpen: boolean;
    /** Whether the row's own width (`container`) or the window's (`window`) decides when only Open keeps its label. */
    narrow: "container" | "window";
  }

  let { bookmark, editor, onmarkdown, onmore, moreOpen, narrow }: Props = $props();
  const keyboard = getKeyboard();

  const small = $derived(narrow === "container");
  let moreButton: HTMLButtonElement | undefined = $state();

  function once(action: (event: MouseEvent) => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action(event);
    };
  }
</script>

<div class="room" class:container={narrow === "container"}>
  <div class="verbs" class:window={narrow === "window"}>
    <a class="btn primary" class:sm={small} href={bookmark.address} target="_blank" rel="noreferrer" {...keyboard?.hint("open", "Open")} onclick={(event) => repeatedClick(event) && event.preventDefault()}
      ><Icon name="external-link" size={15} /><span class="verb-label">Open</span></a
    >
    <button type="button" class="btn star" class:sm={small} class:on={bookmark.starred} aria-pressed={bookmark.starred} {...keyboard?.hint("star", "Star")} onclick={once(() => void editor.toggleStarred())}>
      <Icon name="star" size={15} /><span class="verb-label">{bookmark.starred ? "Starred" : "Star"}</span>
    </button>
    <button
      type="button"
      class="btn"
      class:sm={small}
      bind:this={editor.fileButton}
      aria-expanded={editor.picker !== undefined && editor.picker.anchor === editor.fileButton}
      {...keyboard?.hint("tags", "Add to")}
      onmousedown={(event) => {
        // Focus stays in the open picker's field, which closes when focus leaves it, so a double click leaves it open.
        if (editor.picker !== undefined && editor.picker.anchor === editor.fileButton) event.preventDefault();
      }}
      onclick={once(() => editor.openPicker(editor.fileButton, "tags"))}
    >
      <Icon name="tag" size={15} /><span class="verb-label">Add to</span>
    </button>
    <button type="button" class="btn" class:sm={small} {...keyboard?.hint("copyMarkdown", "Copy")} onclick={once((event) => onmarkdown(event.shiftKey ? "options" : "copy"))}>
      <Icon name="copy" size={15} /><span class="verb-label">Copy</span>
    </button>
    <button type="button" class="btn" class:sm={small} {...keyboard?.hint("archive", bookmark.archived ? "Unarchive" : "Archive")} onclick={once(() => void editor.toggleArchived())}>
      <Icon name={bookmark.archived ? "archive-restore" : "archive"} size={15} /><span class="verb-label">{bookmark.archived ? "Unarchive" : "Archive"}</span>
    </button>
    <button
      type="button"
      class="btn icon"
      class:sm={small}
      aria-label="More"
      title="More"
      aria-haspopup="menu"
      aria-expanded={moreOpen}
      bind:this={moreButton}
      onclick={once(() => {
        if (moreButton) onmore(moreButton);
      })}
    >
      <Icon name="ellipsis" />
    </button>
  </div>
</div>

<style>
  .room.container {
    container-type: inline-size;
  }

  .verbs {
    display: flex;
    gap: 4px;
  }

  .verbs .btn {
    gap: 5px;
    padding: 0 8px;
  }

  .verbs .btn.icon {
    padding: 0;
  }

  .star.on :global(svg) {
    fill: var(--star);
    stroke: var(--star);
  }

  /* The row's widest labels, Starred and Unarchive, don't fit together at the pane's usual width. */
  @container (max-width: 455px) {
    .verbs .btn.star {
      width: var(--ctl-h-sm);
      padding: 0;
    }

    .verbs .btn.star .verb-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  @container (max-width: 387px) {
    .verbs .btn.primary {
      flex: 1 1 auto;
    }

    .verbs .btn:not(.primary) {
      width: var(--ctl-h-sm);
      padding: 0;
    }

    .verbs .btn:not(.primary) .verb-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  @media (width < 800px) {
    .verbs.window .btn:not(.primary) {
      width: var(--ctl-h);
      padding: 0;
    }

    .verbs.window .btn:not(.primary) .verb-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  @media (forced-colors: active) {
    .star.on :global(svg) {
      fill: CanvasText;
      stroke: CanvasText;
    }
  }

  @media (width < 480px) {
    .room.container .verbs .btn {
      min-height: var(--ctl-h);
    }

    .room.container .verbs .btn:not(.primary) {
      width: var(--ctl-h);
    }
  }
</style>
