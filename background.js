const CONTENT_SCRIPT_ID = "chess-assistant-content";
const MATCHES = ["*://chess.com/*", "*://www.chess.com/*", "*://*.chess.com/*"];

function isChessUrl(url) {
  if (!url) return false;
  return MATCHES.some((match) => {
    const pattern = match.replace(/\./g, "\\.").replace(/\*/g, ".*");
    return new RegExp(`^${pattern}$`).test(url);
  });
}

async function registerContentScript() {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
  } catch (err) {
    // ignore if not registered
  }

  try {
    await chrome.scripting.registerContentScripts([
      {
        id: CONTENT_SCRIPT_ID,
        js: ["content.js"],
        matches: MATCHES,
        allFrames: true,
        runAt: "document_idle"
      }
    ]);
    console.info("[Chess Assistant] Content script registered");
  } catch (err) {
    console.warn("[Chess Assistant] Failed to register content script", err);
  }
}

async function injectIntoTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["content.js"]
    });
    console.info("[Chess Assistant] Injected content script into tab", tabId);
  } catch (err) {
    console.warn("[Chess Assistant] Injection failed for tab", tabId, err);
  }
}

async function injectExistingTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    tabs.forEach((tab) => {
      if (isChessUrl(tab.url)) {
        injectIntoTab(tab.id);
      }
    });
  } catch (err) {
    console.warn("[Chess Assistant] Failed to query tabs", err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerContentScript();
  injectExistingTabs();
});

chrome.runtime.onStartup.addListener(() => {
  registerContentScript();
  injectExistingTabs();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  if (isChessUrl(tab.url)) {
    injectIntoTab(tabId);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  }
});
