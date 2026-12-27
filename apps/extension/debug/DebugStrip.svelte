<script lang="ts">
  import { DEBUG_CHANNEL, DEBUG_MARKER, type DebugStatus } from "./protocol.ts";
  import { collectorAddress, readValue, writeValue } from "./store.ts";

  let collector = $state("");
  let status = $state.raw<DebugStatus>();
  let problem = $state("");

  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

  void collectorAddress().then((value) => (collector = value));
  void readValue("status").then((value) => (status ??= value));
  const channel = new BroadcastChannel(DEBUG_CHANNEL);
  channel.onmessage = (event: MessageEvent<DebugStatus>) => (status = event.data);

  async function remember() {
    collector = collector.trim();
    await writeValue("collector", collector);
  }

  async function download() {
    problem = "";
    const document = await readValue("document");
    if (document === undefined) {
      problem = "No capture to download.";
      return;
    }
    const address = URL.createObjectURL(new Blob([document], { type: "application/json" }));
    const link = window.document.createElement("a");
    link.href = address;
    link.download = `${DEBUG_MARKER}-${new Date(status?.at ?? Date.now()).toISOString().replace(/[:.]/g, "-")}.json`;
    window.document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(address), 60_000);
  }
</script>

<section class="strip" aria-label="Debug capture" data-debug={DEBUG_MARKER}>
  <h2>Debug capture</h2>
  <label class="field">
    <span>Collector</span>
    <input class="input sm" type="url" placeholder="http://host:4830/" spellcheck="false" bind:value={collector} onchange={() => void remember()} />
  </label>
  <p class="note">Sends this page's full content to the address above.</p>
  <!-- A live region without the status role, which the popup's header holds. -->
  <p class="status" class:failed={status?.state === "failed"} aria-live="polite">
    {#if status === undefined}
      No capture yet
    {:else}
      {time.format(status.at)} · {status.message}
    {/if}
  </p>
  {#if status?.state === "failed" && status.document}
    <button type="button" class="btn sm" onclick={() => void download()}>Download capture</button>
  {/if}
  {#if problem !== ""}<p class="status failed">{problem}</p>{/if}
</section>

<style>
  .strip {
    box-sizing: border-box;
    width: 366px;
    padding: var(--s2) var(--s3);
    border-bottom: 2px dashed var(--warn);
    background: var(--sunk);
    font-size: var(--fs-sm);
    display: grid;
    gap: var(--s1);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--warn);
  }
  .field {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--s2);
  }
  .note,
  .status {
    margin: 0;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .status.failed {
    color: var(--danger);
  }
  .btn {
    justify-self: start;
  }
</style>
