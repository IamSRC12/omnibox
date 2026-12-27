function renderStatusPill(pillEl, variant, text) {
  pillEl.className = variant ? `pill ${variant}` : 'pill';
  pillEl.textContent = '';
  const dot = document.createElement('span');
  dot.className = 'dot';
  pillEl.appendChild(dot);
  pillEl.appendChild(document.createTextNode(text));
}

document.addEventListener('DOMContentLoaded', async () => {
  const statusPill = document.getElementById('status-pill');
  const tabUrlEl = document.getElementById('tab-url');
  const qualityEl = document.getElementById('quality-select');
  const tokenInput = document.getElementById('token-input');
  const tokenStatus = document.getElementById('token-status');
  const sendBtn = document.getElementById('send-btn');
  const feedbackEl = document.getElementById('feedback');

  let activeTab = null;

  // Load saved Bridge Auth Token
  try {
    const stored = await chrome.storage.local.get(['omniboxToken']);
    if (typeof stored.omniboxToken === 'string' && stored.omniboxToken) {
      tokenInput.value = stored.omniboxToken;
      tokenStatus.textContent = 'Token loaded from local storage';
    }
  } catch {
    // ignore storage read error
  }

  let saveTimer = null;
  tokenInput.addEventListener('input', () => {
    const nextToken = tokenInput.value.trim();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await chrome.storage.local.set({ omniboxToken: nextToken });
        tokenStatus.textContent = nextToken
          ? 'Token saved locally'
          : 'Token cleared — paste from OmniBox Settings';
      } catch {
        tokenStatus.textContent = 'Could not save token';
      }
    }, 180);
  });

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    if (activeTab?.url) {
      tabUrlEl.textContent = activeTab.url;
    } else {
      tabUrlEl.textContent = 'No supported tab URL';
      sendBtn.disabled = true;
    }
  } catch {
    tabUrlEl.textContent = 'Unable to read active tab';
    sendBtn.disabled = true;
  }

  // Check OmniBox bridge health
  chrome.runtime.sendMessage({ type: 'OMNIBOX_HEALTH' }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      renderStatusPill(statusPill, 'offline', 'Offline');
      feedbackEl.className = 'feedback err';
      feedbackEl.textContent = 'Start OmniBox desktop app to connect.';
    } else {
      const safeVersion = typeof res.version === 'string' ? res.version : '1.4';
      renderStatusPill(statusPill, 'online', `Connected v${safeVersion}`);
    }
  });

  sendBtn.addEventListener('click', async () => {
    if (!activeTab?.url) return;
    // Flush any pending token edit before sending
    try {
      await chrome.storage.local.set({ omniboxToken: tokenInput.value.trim() });
    } catch {
      // ignore
    }

    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending...';
    feedbackEl.className = 'feedback';
    feedbackEl.textContent = '';

    chrome.runtime.sendMessage(
      {
        type: 'OMNIBOX_DOWNLOAD',
        payload: {
          url: activeTab.url,
          title: activeTab.title || '',
          quality: qualityEl.value,
          referer: activeTab.url,
          userAgent: navigator.userAgent,
        },
      },
      (res) => {
        sendBtn.disabled = false;
        sendBtn.textContent = 'Send to OmniBox';
        if (chrome.runtime.lastError || !res?.ok) {
          feedbackEl.className = 'feedback err';
          feedbackEl.textContent = res?.error || 'Failed to send to OmniBox.';
        } else {
          feedbackEl.className = 'feedback ok';
          feedbackEl.textContent = 'Queued in OmniBox Downloader!';
        }
      },
    );
  });
});
