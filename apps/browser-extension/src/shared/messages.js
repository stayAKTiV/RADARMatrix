/* RADARMatrix browser extension — shared message validation.
 *
 * Loaded in the popup, service worker and content script (no modules, so it
 * works in every WebExtensions context). Every message between extension
 * components is validated here before use. Untrusted page content is data,
 * never instructions.
 */
(function (global) {
  'use strict';

  const MESSAGE_TYPES = ['radar.ping', 'radar.submitTask', 'radar.collectPageContext', 'radar.pageContext', 'radar.getSettings', 'radar.saveSettings'];

  function validateMessage(message) {
    if (!message || typeof message !== 'object') return { valid: false, error: 'message must be an object' };
    if (typeof message.type !== 'string' || !MESSAGE_TYPES.includes(message.type)) {
      return { valid: false, error: `unknown message type: ${String(message.type)}` };
    }
    if (message.type === 'radar.submitTask') {
      if (typeof message.text !== 'string' || message.text.trim().length === 0) {
        return { valid: false, error: 'radar.submitTask requires non-empty text' };
      }
      if (message.text.length > 4000) return { valid: false, error: 'task text exceeds 4000 characters' };
      if (message.priority !== undefined && !['P0', 'P1', 'P2', 'P3', 'P4'].includes(message.priority)) {
        return { valid: false, error: 'invalid priority' };
      }
    }
    if (message.type === 'radar.saveSettings') {
      if (!message.settings || typeof message.settings !== 'object') return { valid: false, error: 'settings must be an object' };
      if (message.settings.backendOrigin !== undefined && typeof message.settings.backendOrigin !== 'string') {
        return { valid: false, error: 'backendOrigin must be a string' };
      }
      if (message.settings.callerId !== undefined && typeof message.settings.callerId !== 'string') {
        return { valid: false, error: 'callerId must be a string' };
      }
    }
    return { valid: true };
  }

  global.RADARMessages = { MESSAGE_TYPES, validateMessage };
})(typeof self !== 'undefined' ? self : globalThis);
