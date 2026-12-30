const KEY = 'cashly-ad-source';

/** Remembers the ad link's utm tags for this visit, so a sign-up can be traced to the ad that brought it. */
export function saveAdSource() {
  // In-app browsers may block storage; losing the tag must never break the page.
  try { if (/[?&]utm_/.test(window.location.search)) sessionStorage.setItem(KEY, window.location.search.slice(1, 301)); } catch {}
}

export function adSource() {
  saveAdSource();
  try { return sessionStorage.getItem(KEY) ?? undefined; } catch { return undefined; }
}
