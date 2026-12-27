<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { RuleReference } from "./source.ts";

  interface Props {
    reference: RuleReference;
    id: string;
    onclose(): void;
  }

  let { reference, id, onclose }: Props = $props();

  function segments(text: string): { code: boolean; text: string }[] {
    return text.split("`").map((part, i) => ({ code: i % 2 === 1, text: part }));
  }

  const plain = (type: string) => type.replaceAll("`", "");
</script>

{#snippet md(text: string)}
  {#each segments(text) as segment, i (i)}{#if segment.code}<code>{segment.text}</code>{:else}{segment.text}{/if}{/each}
{/snippet}

<section class="reference" {id} aria-labelledby={`${id}-title`}>
  <div class="head">
    <h3 id={`${id}-title`}>Rule API <span class="version">version {reference.version}</span></h3>
    <button type="button" class="btn sm quiet icon" aria-label="Close the Rule API" title="Close" onclick={onclose}><Icon name="x" size={15} /></button>
  </div>
  <!-- The body scrolls, so it takes focus for the keyboard to scroll it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="body" tabindex="0" role="region" aria-labelledby={`${id}-title`}>
  <p>{@render md(reference.summary)}</p>

  <h4>The bookmark</h4>
  <dl>
    {#each reference.bookmark as field (field.name)}
      <div class="field">
        <dt><code>{field.name}</code> <span class="type">{plain(field.type)}</span></dt>
        <dd>{@render md(field.text)}</dd>
      </div>
    {/each}
  </dl>

  <h4>Suggested tags</h4>
  <p>{@render md(reference.suggested)}</p>

  <h4>Kinds</h4>
  <p>{@render md(reference.kindsIntro)}</p>
  <dl>
    {#each reference.kinds as kind (kind.name)}
      <div class="field">
        <dt><code>{kind.name}</code> <span class="type">{plain(kind.types)}</span></dt>
        <dd>{@render md(kind.text)}</dd>
      </div>
    {/each}
  </dl>
  <p>{@render md(reference.kindsFuture)}</p>

  <h4>Details</h4>
  <p>{@render md(reference.details)}</p>
  {#each [["Article", reference.article], ["Product", reference.product], ["Recipe", reference.recipe], ["Post", reference.post], ["Video", reference.video], ["Repository", reference.repository], ["Paper", reference.paper], ["Question", reference.question], ["Discussion", reference.discussion], ["Book", reference.book], ["Movie", reference.movie], ["Podcast", reference.podcast], ["Music", reference.music], ["Event", reference.event], ["Place", reference.place], ["App", reference.app], ["Job", reference.job]] as const as [heading, fields] (heading)}
    <h5>{heading}</h5>
    <dl>
      {#each fields as field (field.name)}
        <div class="field">
          <dt><code>{field.name}</code> <span class="type">{plain(field.type)}</span></dt>
          <dd>{@render md(field.text)}</dd>
        </div>
      {/each}
    </dl>
  {/each}

  <h4>The changes</h4>
  <dl>
    {#each reference.changes as field (field.name)}
      <div class="field">
        <dt><code>{field.name}</code> <span class="type">{plain(field.type)}</span></dt>
        <dd>{@render md(field.text)}</dd>
      </div>
    {/each}
  </dl>
  <p>{@render md(reference.collections)}</p>

  <h4>What a rule can use</h4>
  <p>{@render md(reference.globals)}</p>
  <p>{@render md(reference.limits)}</p>

  <h4>Errors</h4>
  <dl>
    {#each reference.errors as error (error.name)}
      <div class="field">
        <dt><code>{error.name}</code></dt>
        <dd>{@render md(error.text)}</dd>
      </div>
    {/each}
  </dl>
  </div>
</section>

<style>
  .reference {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    font-size: var(--fs-sm);
    line-height: 1.45;
  }

  .head {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    min-height: 52px;
    padding: 0 var(--s3) 0 var(--s4);
    border-bottom: 1px solid var(--line);
  }

  h3 {
    flex: 1;
    margin: 0;
    font-size: var(--fs-md);
    font-weight: 650;
  }

  .version {
    margin-left: 4px;
    font-weight: 400;
    color: var(--muted);
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--s3) var(--s4) var(--s6);
  }

  .body:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  h4 {
    margin: var(--s4) 0 var(--s1);
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  h5 {
    margin: var(--s3) 0 var(--s1);
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text2);
  }

  p {
    margin: 0 0 var(--s2);
    color: var(--text2);
  }

  dl {
    margin: 0;
  }

  .field {
    padding: 5px 0;
  }

  dt {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 var(--s3);
  }

  dd {
    margin: 0;
    color: var(--text2);
    overflow-wrap: anywhere;
  }

  .type {
    color: var(--muted);
    font-family: var(--mono);
    font-variant-ligatures: none;
    font-size: 11px;
  }

  code {
    font-family: var(--mono);
    font-variant-ligatures: none;
    font-size: 11.5px;
    overflow-wrap: anywhere;
  }

  dt code {
    color: var(--text);
    font-weight: 600;
  }
</style>
