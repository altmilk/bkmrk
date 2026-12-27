<script lang="ts">
  import Dialog from "./Dialog.svelte";
  import { safeFileName } from "./file-name.ts";
  import { downloadMarkdown } from "./markdown-copy.ts";
  import type { ManagerSource, RuleRow } from "./source.ts";
  import { exportFacts, type ViewNames } from "./trigger-text.ts";

  interface Props {
    source: ManagerSource;
    rule: RuleRow;
    names: ViewNames;
    announce(text: string): void;
    onclose(): void;
  }

  let { source, rule, names, announce, onclose }: Props = $props();

  async function save(description: string): Promise<string | undefined> {
    try {
      const file = source.rules.writeFile(rule, description);
      if ("problem" in file) return file.problem;
      const name = safeFileName(rule.name, "Rule", ".bkmrk-rule.json");
      downloadMarkdown([file.text], name, "application/json");
      announce(`Downloaded ${name}`);
      return undefined;
    } catch (error) {
      source.report(error);
      return "Couldn't export the rule.";
    }
  }
</script>

<Dialog title={`Export “${rule.name}”`} field={{ label: "What it does (optional)", value: "" }} facts={exportFacts(rule, names)} confirm="Download" onsubmit={({ text }) => save(text)} {onclose} />
