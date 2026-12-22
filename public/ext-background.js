// MV3 background service worker (module)

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
})

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'OPEN_PANEL') {
    const tabId = sender.tab?.id
    if (typeof tabId === 'number') {
      chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true })
      chrome.sidePanel.open({ tabId })
    }
    return
  }

  // Ask open Google Calendar tabs to refresh. The content script decides whether it is safe,
  // so there is no fallback to chrome.tabs.reload: it would discard an event being edited.
  if (message?.type === 'RELOAD_CALENDAR') {
    chrome.tabs.query({ url: 'https://calendar.google.com/*' }, (tabs) => {
      for (const tab of tabs ?? []) {
        if (typeof tab.id !== 'number') continue
        chrome.tabs.sendMessage(tab.id, { type: 'RELOAD_CALENDAR' }).catch(() => {
          // Tab opened before the extension was installed: nobody is listening.
        })
      }
    })
  }
})
