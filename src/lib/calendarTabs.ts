/**
 * Asks open Google Calendar tabs to refresh after their events changed.
 * Tabs where the user is editing something ignore it (see public/ext-content.js).
 */
export function reloadCalendarTabs(): void {
  try {
    if (typeof chrome === 'undefined') return
    // Rejects when the background worker isn't reachable; refreshing is only a nicety.
    void Promise.resolve(chrome.runtime?.sendMessage?.({ type: 'RELOAD_CALENDAR' })).catch(() => undefined)
  } catch {
    // The extension was reloaded or updated while this page was open.
  }
}
