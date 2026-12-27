<script lang="ts">
  import { Icon } from "@bkmrk/ui";
  import { once } from "./clicks.ts";

  interface Props {
    lines: { group: string; rule: string; action: string }[];
    onundo(group: string): void;
  }

  let { lines, onundo }: Props = $props();
</script>

<ul class="rules" aria-label="Rules that ran">
  {#each lines as line (line.group)}
    <li>
      <Icon name="zap" size={13} />
      <span class="rule-text" title="{line.rule}: {line.action}">{line.rule}: {line.action}</span>
      <button type="button" class="btn sm quiet" onclick={once(() => onundo(line.group))}>Undo</button>
    </li>
  {/each}
</ul>

<style>
  .rules {
    display: flex;
    flex-direction: column;
    max-height: calc(3 * 28px);
    overflow-y: auto;
    margin: 10px 0 0;
    padding: 2px 0;
    border-top: 1px solid var(--line);
    list-style: none;
    color: var(--text2);
    font-size: 12px;
  }

  .rules li {
    display: flex;
    flex: none;
    align-items: center;
    gap: 7px;
    height: 28px;
  }

  .rules li > :global(svg) {
    color: var(--accent);
  }

  .rule-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rules .btn {
    min-height: 24px;
  }
</style>
