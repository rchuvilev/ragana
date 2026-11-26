// The extension's service worker.
//
// It does exactly one thing: opens the app in a full tab when the icon
// is clicked. Working inside a popup is impossible — it closes when it
// loses focus, while indexing runs for minutes, and interrupting it
// halfway would leave the index out of sync with the snapshot.
//
// All the work happens on the app.html page rather than here: an MV3
// service worker is evicted after ~30 seconds of idling, which is
// incompatible with long indexing. IndexedDB is shared, so no state is
// lost.

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('app.html');
  const existing = await chrome.tabs.query({ url });
  if (existing.length > 0 && existing[0]?.id !== undefined) {
    await chrome.tabs.update(existing[0].id, { active: true });
    if (existing[0].windowId !== undefined) {
      await chrome.windows.update(existing[0].windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url });
});
