import { lazy, type ComponentType } from 'react';

const RELOAD_COOLDOWN_KEY = 'audixify_chunk_reload_at_v1';
const RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Loading chunk .* failed/i.test(msg) ||
    /ChunkLoadError/i.test(msg)
  );
}

export function triggerSingleChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(RELOAD_COOLDOWN_KEY);
    const last = raw ? Number(raw) : 0;
    const now = Date.now();
    if (Number.isFinite(last) && now - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(RELOAD_COOLDOWN_KEY, String(now));
  } catch {
    // Proceed with reload even if sessionStorage is unavailable
  }
  window.location.reload();
  return true;
}

export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (firstErr) {
      if (isDynamicImportError(firstErr)) {
        // Retry once after a brief pause in case of a transient network blip
        await new Promise((r) => setTimeout(r, 250));
        try {
          return await factory();
        } catch (secondErr) {
          if (isDynamicImportError(secondErr)) {
            triggerSingleChunkReload();
          }
          throw secondErr;
        }
      }
      throw firstErr;
    }
  });
}
