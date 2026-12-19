// Local bridge relay content script.
// Runs ONLY on http://127.0.0.1/publish-bridge* and http://localhost/publish-bridge*.
// Transfers the single-pack scoped ticket to the extension background worker without ever placing
// the ticket into any third-party creator site URL.

(() => {
  const version = chrome.runtime.getManifest?.().version || '0.0.0';
  let lastDispatchedTicket = null;

  function triggerHandoff(ticket, serviceUrl) {
    if (!ticket || !/^obpb_[A-Za-z0-9_-]{16,80}$/.test(ticket)) return;
    if (lastDispatchedTicket === ticket) {
      window.postMessage({ type: 'OB_BRIDGE_HANDOFF_ACK', ticket, version }, window.location.origin);
      return;
    }
    lastDispatchedTicket = ticket;
    window.postMessage({ type: 'OB_BRIDGE_HANDOFF_ACK', ticket, version }, window.location.origin);
    chrome.runtime.sendMessage({
      type: 'OB_START_JOB',
      serviceUrl: serviceUrl || window.location.origin,
      ticket,
      openTab: true
    }).catch(() => {
      lastDispatchedTicket = null;
    });
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'OB_BRIDGE_HANDOFF_PING' && data.ticket) {
      lastDispatchedTicket = null;
      triggerHandoff(String(data.ticket).trim(), String(data.serviceUrl || window.location.origin));
    }
  });

  // Auto-claim immediately if the page was opened with ?ticket=obpb_...
  const params = new URLSearchParams(window.location.search);
  const urlTicket = (params.get('ticket') || '').trim();
  if (urlTicket) {
    triggerHandoff(urlTicket, window.location.origin);
  }
})();
