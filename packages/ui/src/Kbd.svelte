<script lang="ts">
  interface Props {
    keys: string;
  }

  let { keys }: Props = $props();
</script>

<kbd aria-hidden="true">{keys}</kbd>
