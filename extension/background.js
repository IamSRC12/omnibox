const BRIDGE_BASE = 'http://127.0.0.1:48291';

let badgeTimer = null;

function setBadge(text, color, tabId) {
  const details = { text };
  const colorDetails = { color };
  if (typeof tabId === 'number') {
    details.tabId = tabId;
    colorDetails.tabId = tabId;
  }
  chrome.action.setBadgeBackgroundColor(colorDetails);
  chrome.action.setBadgeText(details);
  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  if (text) {
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      chrome.action.setBadgeText(typeof tabId === 'number' ? { text: '', tabId } : { text: '' });
    }, 3000);
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getCookiesForUrl(url) {
  try {
    if (!url || !/^https?:\/\//i.test(url)) return [];
    const list = await chrome.cookies.getAll({ url });
    return list.map((c) => ({ name: c.name, value: c.value }));
  } catch {
    return [];
  }
}

async function checkBridgeHealth() {
  try {
    const res = await fetchWithTimeout(`${BRIDGE_BASE}/health`, { method: 'GET' }, 4000);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: Boolean(data.ok), ...data };
  } catch {
    return { ok: false, error: 'OmniBox desktop app is not running or bridge is stopped.' };
  }
}

async function getStoredToken() {
  try {
    const data = await chrome.storage.local.get(['omniboxToken']);
    return typeof data.omniboxToken === 'string' ? data.omniboxToken.trim() : '';
  } catch {
    return '';
  }
}

async function sendDownloadToOmniBox(payload, tabId) {
  const targetUrl = (payload?.url || '').trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, error: 'Unsupported URL' };
  }

  const token = await getStoredToken();
  const cookies = await getCookiesForUrl(targetUrl);
  const body = {
    url: targetUrl,
    title: payload?.title || '',
    quality: payload?.quality || 'best-2160p',
    referer: payload?.referer || targetUrl,
    userAgent: payload?.userAgent || navigator.userAgent,
    cookies,
  };

  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers['X-OmniBox-Token'] = token;
  }

  try {
    const res = await fetchWithTimeout(
      `${BRIDGE_BASE}/download`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      12000,
    );
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (res.ok && data.ok) {
      setBadge('OK', '#10b981', tabId);
      return { ok: true, jobId: data.jobId, message: data.message || 'Queued in OmniBox!' };
    }
    setBadge(res.status === 401 ? 'KEY' : 'ERR', '#f43f5e', tabId);
    return { ok: false, error: data.error || `Bridge returned HTTP ${res.status}` };
  } catch {
    setBadge('OFF', '#f59e0b', tabId);
    return {
      ok: false,
      error: 'Could not reach OmniBox at 127.0.0.1:48291. Launch OmniBox desktop app first.',
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  if (message?.type === 'OMNIBOX_HEALTH') {
    checkBridgeHealth()
      .then(sendResponse)
      .catch(() => {
        try {
          sendResponse({
            ok: false,
            error: 'OmniBox desktop app is not running or bridge is stopped.',
          });
        } catch {
          // Caller channel already closed — nothing to send.
        }
      });
    return true;
  }

  if (message?.type === 'OMNIBOX_DOWNLOAD') {
    sendDownloadToOmniBox(message.payload, tabId)
      .then(sendResponse)
      .catch(() => {
        try {
          sendResponse({
            ok: false,
            error:
              'Could not reach OmniBox at 127.0.0.1:48291. Launch OmniBox desktop app first.',
          });
        } catch {
          // Caller channel already closed — nothing to send.
        }
      });
    return true;
  }

  return false;
});
