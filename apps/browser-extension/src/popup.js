/* RADARMatrix browser extension — popup. All messages are validated through
 * the shared validator before sending; responses are shown as data only. */
'use strict';

const status = document.getElementById('status');
const pageContext = document.getElementById('pageContext');

function show(message, isError = false) {
  status.textContent = message;
  status.className = `status ${isError ? 'err' : 'ok'}`;
}

async function send(message) {
  const validation = self.RADARMessages.validateMessage(message);
  if (!validation.valid) { show(validation.error, true); return null; }
  const response = await chrome.runtime.sendMessage(message);
  if (!response || !response.ok) show((response && response.error) || 'Request failed', true);
  return response;
}

document.getElementById('submit').addEventListener('click', async () => {
  const text = document.getElementById('task').value.trim();
  if (!text) { show('Enter a task first', true); return; }
  show('Submitting…');
  const response = await send({ type: 'radar.submitTask', text, priority: document.getElementById('priority').value });
  if (response && response.ok) show(`Task submitted: ${response.task || 'queued'}`);
});

document.getElementById('context').addEventListener('click', async () => {
  show('Requesting page context…');
  const response = await send({ type: 'radar.collectPageContext' });
  if (response && response.ok && response.pageContext) {
    pageContext.textContent = `${response.pageContext.title} — ${response.pageContext.url}`;
    show('Page context collected (user-initiated)');
  }
});

document.getElementById('save').addEventListener('click', async () => {
  const response = await send({
    type: 'radar.saveSettings',
    settings: {
      backendOrigin: document.getElementById('backendOrigin').value.trim(),
      callerId: document.getElementById('callerId').value.trim(),
    },
  });
  if (response && response.ok) show('Settings saved');
});

(async () => {
  const response = await send({ type: 'radar.getSettings' });
  if (response && response.ok && response.settings) {
    document.getElementById('backendOrigin').value = response.settings.backendOrigin || '';
    document.getElementById('callerId').value = response.settings.callerId || '';
  }
})();
