<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    sidebar: Snippet;
    main: Snippet;
    /**
     * In a window too narrow for both, it takes the main column's place, and with `keys` the list's keys too; with
     * `beside`, it hides instead.
     */
    inspector: { label: string; content: Snippet; keys?: boolean; beside?: boolean } | undefined;
    overlay: Snippet;
    footer: Snippet;
    drawer: boolean;
    onclosedrawer(): void;
    full?: boolean;
    nav?: HTMLElement | undefined;
    pane?: HTMLElement | null | undefined;
    narrow?: boolean;
    replaced?: boolean;
    single?: boolean;
  }

  let {
    sidebar,
    main,
    inspector,
    overlay,
    footer,
    drawer,
    onclosedrawer,
    full = false,
    nav = $bindable(),
    pane = $bindable(),
    narrow = $bindable(false),
    replaced = $bindable(false),
    single = $bindable(false),
  }: Props = $props();

  /** Must match the styles below. */
  const DRAWER_WIDTH = "(width < 1100px)";
  /** Must match the styles below. */
  const SINGLE_WIDTH = "(width < 800px)";
  const TABBABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]";

  function follow(media: string, set: (matches: boolean) => void) {
    const query = matchMedia(media);
    const update = () => set(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }

  $effect(() => follow(DRAWER_WIDTH, (matches) => (narrow = matches)));
  $effect(() => follow(SINGLE_WIDTH, (matches) => (single = matches)));
  const shown = $derived(inspector !== undefined && !(single && inspector.beside === true));
  const covered = $derived(single && shown);
  $effect(() => {
    replaced = covered;
  });

  $effect(() => {
    if (drawer && !narrow) onclosedrawer();
  });

  const modal = $derived(drawer && narrow);

  function cycle(event: KeyboardEvent) {
    if (!modal || event.key !== "Tab" || !nav) return;
    const stops = [...nav.querySelectorAll<HTMLElement>(TABBABLE)].filter((stop) => stop.tabIndex >= 0 && stop.checkVisibility());
    const first = stops[0];
    const last = stops.at(-1);
    if (first === undefined || last === undefined) return;
    const leaving = event.shiftKey ? document.activeElement === first || !nav.contains(document.activeElement) : document.activeElement === last;
    if (!leaving) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
</script>

<!--
Below 1100px the sidebar is a drawer; below 800px the inspector takes the main column's place. The covered main column
stays laid out, hidden and inert, so it keeps its scroll position and its list's cursor.
-->
<main id="manager" class:with-pane={shown} class:full class:replaced={covered}>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <nav id="sidebar" class:open={drawer} aria-label="Library" bind:this={nav} onkeydown={cycle}>
    {@render sidebar()}
  </nav>
  {#if drawer}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="backdrop" onclick={onclosedrawer}></div>
  {/if}
  <div class="main" inert={modal || covered}>
    {@render main()}
  </div>
  {#if inspector && shown}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <section class="pane" aria-label={inspector.label} inert={modal} tabindex={covered ? -1 : undefined} data-keys={covered && inspector.keys === true ? "pane" : undefined} bind:this={pane}>
      {@render inspector.content()}
    </section>
  {/if}
  <div class="overlay" inert={modal}>
    {@render overlay()}
  </div>
  <div class="foot">
    {@render footer()}
  </div>
</main>

<style>
  main {
    display: grid;
    position: relative;
    grid-template-columns: var(--side-w) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
    height: 100vh;
  }

  main.with-pane {
    grid-template-columns: var(--side-w) minmax(0, 1fr) var(--insp-w);
  }

  nav {
    grid-row: 1 / -1;
    grid-column: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--line);
    background: var(--side);
  }

  .main {
    grid-row: 1;
    grid-column: 2;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .pane {
    grid-row: 1;
    grid-column: 3;
    min-height: 0;
    overflow-y: auto;
    padding: var(--s4);
    border-left: 1px solid var(--line);
  }

  /* Positioned, so it takes the main column's grid area without taking its place. A positioned item's
     auto line is the container's edge, so both lines are named. */
  .overlay {
    position: absolute;
    inset: 0;
    grid-row: 1 / 2;
    grid-column: 2 / 3;
    pointer-events: none;
  }

  .overlay > :global(*) {
    pointer-events: auto;
  }

  .foot {
    grid-row: 2;
    grid-column: 2 / -1;
    z-index: 16;
    min-width: 0;
  }

  .backdrop {
    display: none;
  }

  main.full,
  main.full.with-pane {
    grid-template-columns: minmax(0, 1fr);
  }

  main.full.with-pane {
    grid-template-columns: minmax(0, 1fr) var(--insp-w);
  }

  main.full nav {
    display: none;
  }

  main.full .main,
  main.full .overlay {
    grid-column: 1 / 2;
  }

  main.full .pane {
    grid-column: 2;
  }

  main.full .foot {
    grid-column: 1 / -1;
  }

  @media (width < 1100px) {
    main {
      --insp-w: 360px;
    }
    main,
    main.with-pane {
      grid-template-columns: minmax(0, 1fr);
    }

    main.with-pane {
      grid-template-columns: minmax(0, 1fr) var(--insp-w);
    }

    .main,
    .overlay {
      grid-column: 1 / 2;
    }

    .pane {
      grid-column: 2;
    }

    .foot {
      grid-column: 1 / -1;
    }

    nav {
      position: fixed;
      top: 0;
      bottom: var(--foot-h);
      left: 0;
      z-index: 15;
      width: min(280px, 85vw);
      box-shadow: var(--e3);
      visibility: hidden;
      transform: translateX(-100%);
      transition:
        transform var(--t-slow) var(--ease),
        visibility var(--t-slow);
    }

    /* Visible at once when opening, so focus can move into it; hidden only after it slides out. */
    nav.open {
      visibility: visible;
      transform: none;
      transition: transform var(--t-slow) var(--ease);
    }

    .backdrop {
      display: block;
      position: fixed;
      inset: 0 0 var(--foot-h);
      z-index: 14;
      background: var(--scrim);
    }
  }

  @media (width < 800px) {
    main.with-pane,
    main.full.with-pane {
      grid-template-columns: minmax(0, 1fr);
    }

    .pane,
    main.full .pane {
      grid-column: 1;
      border-left: none;
      background: var(--bg);
    }

    .pane:focus {
      outline: none;
    }

    main.replaced .main {
      visibility: hidden;
    }
  }

  @media (width < 480px) {
    nav {
      bottom: 0;
    }

    .backdrop {
      inset: 0;
    }
  }
</style>
