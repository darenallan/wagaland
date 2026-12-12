<script lang="ts">
  let { label }: { label: string } = $props();
</script>

<span class="badge">{label}</span>

<style>
  .badge {
    display: inline-block;
    padding: 2px 10px;
    border: 1.5px solid var(--vb-text);
    border-radius: 999px;
    background: transparent;
    color: var(--vb-text);
    font-size: 0.8125rem;
    font-weight: 600;
    line-height: 1.5;
  }
</style>
