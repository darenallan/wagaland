<script lang="ts">
  import { onMount } from 'svelte';
  import {
    FAKE_TURNSTILE_TOKEN,
    TURNSTILE_SCRIPT_URL,
    turnstileMode,
    turnstileSiteKey,
  } from '#lib/turnstile.ts';

  let { onToken, onExpired }: { onToken: (token: string) => void; onExpired?: () => void } =
    $props();

  const mode = turnstileMode();
  let container: HTMLDivElement | undefined = $state();
  let widgetId: string | null = null;

  let scriptPromise: Promise<void> | null = null;
  function loadScript(): Promise<void> {
    if (window.turnstile) return Promise.resolve();
    scriptPromise ??= new Promise<void>((resolve, reject) => {
      const el = document.createElement('script');
      el.src = TURNSTILE_SCRIPT_URL;
      el.async = true;
      el.onload = () => {
        resolve();
      };
      el.onerror = () => {
        reject(new Error('turnstile_script'));
      };
      document.head.appendChild(el);
    });
    return scriptPromise;
  }

  /** Jeton à usage unique : à rappeler après chaque tentative d'envoi de code. */
  export function reset(): void {
    if (mode === 'fake') {
      onToken(FAKE_TURNSTILE_TOKEN);
      return;
    }
    if (widgetId !== null) window.turnstile?.reset(widgetId);
  }

  onMount(() => {
    if (mode === 'fake') {
      onToken(FAKE_TURNSTILE_TOKEN);
      return;
    }
    let cancelled = false;
    void loadScript()
      .then(() => {
        if (cancelled || !container || !window.turnstile) return;
        widgetId = window.turnstile.render(container, {
          sitekey: turnstileSiteKey(),
          callback: onToken,
          'expired-callback': () => onExpired?.(),
          'error-callback': () => onExpired?.(),
        });
      })
      .catch(() => {
        // Script injoignable : pas de jeton, donc pas d'envoi (échec fermé côté serveur aussi).
        onExpired?.();
      });
    return () => {
      cancelled = true;
      if (widgetId !== null) window.turnstile?.remove(widgetId);
      widgetId = null;
    };
  });
</script>

{#if mode === 'cloudflare'}
  <div bind:this={container} class="turnstile"></div>
{/if}

<style>
  .turnstile {
    min-height: 65px;
    display: flex;
    justify-content: center;
  }
</style>
