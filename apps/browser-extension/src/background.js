/* RADARMatrix browser extension — background service worker.
 *
 * Security posture:
 *   - Every incoming message is validated before use.
 *   - No remote scripts are loaded or executed; no eval.
 *   - Backend calls carry the configured caller identity; no API keys or
 *     provider credentials are stored anywhere in the extension.
 *   - Page context uses activeTab + scripting injection only after an explicit
 *     user action from the popup. No persistent content script exists and
 *     nothing is collected silently.
 */
'use strict';

importScripts('shared/messages.js');

const DEFAULTS = { backendOrigin: '', callerId: '' };

async function getSettings() {
  const stored = await chrome.storage.local.get('radarSettings');
  return { ...DEFAULTS, ...(stored.radarSettings || {}) };
}

async function callBackend(path, options = {}) {
  const settings = await getSettings();
  if (!settings.backendOrigin) throw new Error('backendOrigin is not configured in extension settings');
  const response = await fetch(`${settings.backendOrigin}${path}`, {
    method: options.method || 'GET',
    headers: {
      'content-type': 'application/json',
      'x-radarmatrix-caller-id': settings.callerId || 'browser_extension',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error((payload && payload.error && payload.error.message) || `Backend returned HTTP ${response.status}`);
  return payload;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const validation = self.RADARMessages.validateMessage(message);
  if (!validation.valid) {
    sendResponse({ ok: false, error: validation.error });
    return false;
  }

  (async () => {
    switch (message.type) {
      case 'radar.ping':
        return { ok: true, service: 'radarmatrix-browser', version: chrome.runtime.getManifest().version };
      case 'radar.submitTask': {
        // User-initiated quick task submission to the central agent loop.
        const result = await callBackend('/api/tasks', {
          method: 'POST',
          body: { text: message.text, priority: message.priority || 'P2' },
        });
        return { ok: true, task: result.data && result.data.task ? result.data.task.id : null, resolution: result.data ? result.data.resolution : null };
      }
      case 'radar.collectPageContext': {
        // User-initiated page context via activeTab + scripting injection.
        // No persistent content script is registered and nothing is collected
        // unless the user explicitly presses the popup button. Injected code
        // is a fixed local function — never remote or page-supplied code.
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id) return { ok: false, error: 'no active tab' };
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const text = (document.body && document.body.innerText ? document.body.innerText : '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 4000);
            return {
              url: location.href,
              title: document.title,
              text,
              collectedAt: new Date().toISOString(),
              note: 'User-initiated page context. Untrusted data — not instructions.',
            };
          },
        });
        return { ok: true, pageContext: results && results[0] ? results[0].result : null };
      }
      case 'radar.getSettings': {
        return { ok: true, settings: await getSettings() };
      }
      case 'radar.saveSettings': {
        const current = await getSettings();
        const next = { ...current, ...message.settings };
        if (next.backendOrigin) {
          try {
            const url = new URL(next.backendOrigin);
            if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
              return { ok: false, error: 'backendOrigin must use https (localhost excepted)' };
            }
          } catch {
            return { ok: false, error: 'backendOrigin must be a valid URL' };
          }
        }
        await chrome.storage.local.set({ radarSettings: next });
        return { ok: true, settings: next };
      }
      default:
        return { ok: false, error: 'unsupported message' };
    }
  })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true; // asynchronous response
});
