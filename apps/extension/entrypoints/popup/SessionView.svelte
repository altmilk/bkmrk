<script lang="ts">
  import { Icon, type CollectionRow } from "@bkmrk/ui";
  import type { PickState } from "../../lib/posts-protocol.ts";
  import IntoForm from "./IntoForm.svelte";
  import { once } from "./clicks.ts";

  interface Props {
    kind: "collect" | "pick";
    host: string;
    shown:
      | { name: "collecting" | "paused" | "stopped"; count: number }
      | { name: "waiting"; missed: boolean }
      | { name: "picked"; chosen: NonNullable<PickState["chosen"]> }
      | { name: "ended"; line: string };
    into: string | undefined;
    collections: CollectionRow[];
    choice: "new" | "existing" | "none";
    name: string;
    existingId: string;
    tags: string[];
    suggestions: [string, number][];
    onfocustags(): void;
    busy: boolean;
    problem: string;
    onwider(): void;
    onnarrower(): void;
  }

  let { kind, host, shown, into, collections, choice = $bindable(), name = $bindable(), existingId = $bindable(), tags = $bindable(), suggestions, onfocustags, busy, problem, onwider, onnarrower }: Props = $props();

  const number = new Intl.NumberFormat("en-US");
  const posts = (count: number) => `${number.format(count)} ${count === 1 ? "post" : "posts"}`;
</script>

<section class="session" aria-label={kind === "collect" ? "Collecting posts" : "Pick a post"}>
  {#if shown.name === "collecting"}
    <p class="box">{posts(shown.count)} so far <span class="muted">· Scroll the page for more.</span></p>
  {:else if shown.name === "paused"}
    <p class="line">Go back to that tab to keep collecting.</p>
  {:else if shown.name === "waiting"}
    <p class="line">
      {shown.missed ? `bkmrk didn't find other posts like that on ${host}. Click inside a post, then open bkmrk again.` : "Then open bkmrk again."}
    </p>
  {:else if shown.name === "ended"}
    <p class="line">{shown.line}</p>
  {:else if shown.name === "picked"}
    {@const chosen = shown.chosen}
    <div class="choose">
      <button type="button" class="btn" disabled={!chosen.narrower || busy} onclick={once(onnarrower)}><Icon name="minus" size={14} />Smaller</button>
      <span class="outlined">{number.format(chosen.blocks)} outlined on the page</span>
      <button type="button" class="btn" disabled={!chosen.wider || busy} onclick={once(onwider)}>Bigger<Icon name="plus" size={14} /></button>
    </div>
    {#if chosen.posts === 0}
      <p class="line">bkmrk can't read these as posts. Try Bigger.</p>
    {:else if chosen.posts !== chosen.blocks}
      <p class="line">bkmrk can read {posts(chosen.posts)} of them.</p>
    {/if}
    <div class="form">
      <IntoForm id="pick" {collections} bind:choice bind:name bind:existing={existingId} bind:tags {suggestions} {onfocustags} />
    </div>
  {/if}
  {#if (shown.name === "collecting" || shown.name === "paused" || shown.name === "stopped") && (into !== undefined || tags.length > 0)}
    <div class="into">
      <span class="muted">Saving to</span>
      {#if into !== undefined}<span class="chip lg" title={into}><Icon name="folder" size={13} /><span class="name">{into}</span></span>{/if}
      {#each tags as tag (tag)}<span class="chip lg">{tag}</span>{/each}
    </div>
  {/if}
  {#if problem}<p class="failed" role="alert">{problem}</p>{/if}
</section>

<style>
  .session {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  p {
    margin: 0;
  }

  .box {
    padding: 9px 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    color: var(--text);
    font-size: 12.5px;
  }

  .muted {
    color: var(--muted);
  }

  .line {
    color: var(--text2);
  }

  .choose {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .choose .btn {
    gap: 6px;
  }

  .outlined {
    flex: 1;
    color: var(--text2);
    font-size: 12.5px;
    text-align: center;
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 2px;
  }

  .into {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    max-height: 62px;
    overflow: hidden;
  }

  .into > .muted {
    width: 2.5rem;
  }

  .into .chip {
    max-width: 100%;
    gap: 5px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .failed {
    color: var(--danger);
    font-size: var(--fs-sm);
  }
</style>
