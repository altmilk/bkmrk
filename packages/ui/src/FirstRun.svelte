<script lang="ts">
  import Icon from "./Icon.svelte";
  import { strokeCap } from "./keys.ts";
  import { followLink } from "./link.ts";

  interface Props {
    shortcut: string | undefined;
    /** The browser whose words say how to pin the toolbar button; `undefined` where the browser has no toolbar. */
    toolbar: "chrome" | "firefox" | undefined;
    rules: string;
    /** Called in the click, so the browser lets the page ask for its bookmarks. */
    onbrowser(): void;
    onfile(file: File): void;
    onrules(): void;
  }

  let { shortcut, toolbar, rules, onbrowser, onfile, onrules }: Props = $props();

  let browserButton: HTMLButtonElement | undefined = $state();
  let fileInput: HTMLInputElement | undefined = $state();
  let pinShown = $state(true);

  const PIN = {
    chrome: ["Extensions", "Pin bkmrk"],
    firefox: ["Extensions", "bkmrk", "Pin to Toolbar"],
  };

  export function focus() {
    browserButton?.focus();
  }

  function chosen(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file !== undefined) onfile(file);
  }
</script>

<div class="first-run">
  {#if toolbar && pinShown}
    <aside class="pin-hint" aria-labelledby="pin-title">
      <p id="pin-title" class="pin-title"><Icon name="pin" size={14} />Keep bkmrk in the toolbar</p>
      <ol class="pin-steps">
        {#each PIN[toolbar] as step, i (step)}
          <li>
            {#if i === 0}<Icon name="puzzle" size={14} />{:else if i === PIN[toolbar].length - 1}<Icon name="pin" size={14} />{/if}{step}
          </li>
        {/each}
      </ol>
      <button type="button" class="btn icon quiet sm dismiss" aria-label="Dismiss" onclick={() => (pinShown = false)}><Icon name="x" size={14} /></button>
    </aside>
  {/if}

  <h2>Your library is empty</h2>
  <p class="lead">Here are three ways to get started.</p>

  <div class="steps">
    <section class="step" aria-labelledby="step-import">
      <span class="mark"><Icon name="download" /></span>
      <h3 id="step-import">Import your bookmarks</h3>
      <p>Bring them in from this browser, or from a file you exported somewhere else.</p>
      <div class="actions">
        <button type="button" class="btn primary" bind:this={browserButton} onclick={onbrowser}>Import from this browser</button>
        <button type="button" class="link" onclick={() => fileInput?.click()}>Choose a file instead</button>
        <input class="visually-hidden" type="file" tabindex="-1" aria-hidden="true" accept=".html,.htm,.json,.csv,text/html,application/json,text/csv" bind:this={fileInput} onchange={chosen} />
      </div>
    </section>

    <section class="step" aria-labelledby="step-save">
      <span class="mark"><Icon name="bookmark-plus" /></span>
      <h3 id="step-save">Save a page</h3>
      <p>Click the bkmrk button in the toolbar on any page. bkmrk saves its text too, so you can search for it later.</p>
      {#if shortcut}<p class="actions press">Or press <kbd>{strokeCap(shortcut)}</kbd></p>{/if}
    </section>

    <section class="step" aria-labelledby="step-rules">
      <span class="mark"><Icon name="zap" /></span>
      <h3 id="step-rules">Organize with rules</h3>
      <p>Rules are small scripts that tag and organize bookmarks as you save them. Start from a recipe, or write your own.</p>
      <div class="actions">
        <a class="btn" href={rules} onclick={(event) => followLink(event, onrules)}>Browse rules</a>
      </div>
    </section>
  </div>

  <p class="local"><Icon name="lock" size={15} />Everything stays on this device.</p>
</div>

<style>
  .first-run {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    min-height: 100%;
    box-sizing: border-box;
    padding: 160px var(--s6) var(--s8);
    text-align: center;
  }

  h2 {
    margin: 0;
    font-size: var(--fs-2xl);
    font-weight: 650;
  }

  .lead {
    margin: var(--s2) 0 var(--s6);
    color: var(--text2);
    font-size: var(--fs-lg);
  }

  .steps {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s4);
    width: 100%;
    max-width: 832px;
    text-align: left;
  }

  .step {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    padding: var(--s5) var(--s5) var(--s4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--bg);
  }

  .mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    margin-bottom: var(--s4);
    border-radius: var(--r-md);
    background: var(--tint);
    color: var(--accent);
  }

  h3 {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 650;
  }

  p {
    margin: 0;
    color: var(--text2);
  }

  .actions {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--s1);
    margin-top: auto;
    padding-top: var(--s4);
  }

  .press {
    flex-direction: row;
    align-items: center;
    gap: var(--s2);
    color: var(--muted);
  }

  .link {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  .link:focus-visible {
    outline: var(--focus);
    outline-offset: 2px;
  }

  .local {
    display: inline-flex;
    gap: var(--s2);
    align-items: center;
    margin-top: var(--s8);
    color: var(--text2);
  }

  .local :global(.lucide) {
    color: var(--accent);
  }

  .pin-hint {
    position: absolute;
    top: var(--s2);
    right: var(--s4);
    display: grid;
    grid-template-columns: 1fr auto;
    gap: var(--s2) var(--s4);
    padding: var(--s3) var(--s4);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    box-shadow: var(--e2);
    text-align: left;
  }

  .pin-title {
    display: inline-flex;
    gap: var(--s2);
    align-items: center;
    color: var(--text);
    font-weight: 650;
  }

  .pin-steps {
    display: flex;
    flex-wrap: wrap;
    grid-column: 1;
    gap: var(--s2);
    margin: 0;
    padding: 0;
    color: var(--text2);
    list-style: none;
  }

  .pin-steps li {
    display: inline-flex;
    gap: var(--s2);
    align-items: center;
  }

  .pin-steps li + li::before {
    color: var(--muted);
    content: "›" / "";
  }

  .dismiss {
    grid-row: 1;
    grid-column: 2;
  }

  @media (width < 1100px) {
    .first-run {
      padding-top: var(--s8);
    }

    .pin-hint {
      position: static;
      margin-bottom: var(--s6);
    }
  }

  @media (width < 800px) {
    .steps {
      grid-template-columns: minmax(0, 1fr);
      max-width: 460px;
    }

    .step {
      display: grid;
      grid-template-columns: 32px minmax(0, 1fr);
      column-gap: var(--s4);
      align-content: start;
      padding: var(--s4);
    }

    .step > :global(*) {
      grid-column: 2;
    }

    .step > .mark {
      grid-row: 1 / span 3;
      grid-column: 1;
      margin-bottom: 0;
    }

    .actions {
      padding-top: var(--s3);
    }
  }

  @media (width < 480px) {
    .first-run {
      padding: var(--s8) var(--s4) var(--s6);
    }

    .lead {
      margin-bottom: var(--s5);
    }
  }
</style>
