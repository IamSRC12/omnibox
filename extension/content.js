(() => {
  const BUTTON_ID = 'omnibox-floating-dl-btn';

  function isMediaPageUrl(url) {
    return /^https?:\/\/(www\.)?(youtube\.com\/(watch|shorts|playlist)|instagram\.com\/(reel|p|tv)|facebook\.com\/(watch|reel|.*\/videos)|tiktok\.com\/.*\/video|x\.com\/.*\/status|twitter\.com\/.*\/status|reddit\.com\/r\/.*\/comments)/i.test(
      url,
    );
  }

  function cleanTitle() {
    return document.title
      .replace(/\s*[-|•]\s*(YouTube|Instagram|Facebook|TikTok|X|Reddit)\s*$/i, '')
      .trim();
  }

  function createButton() {
    if (document.getElementById(BUTTON_ID)) return;

    const btn = document.createElement('button');
    btn.id = BUTTON_ID;
    btn.type = 'button';
    btn.className = 'omnibox-dl-fab';
    btn.setAttribute('aria-label', 'Download with OmniBox');
    btn.innerHTML = `
      <span class="omnibox-dl-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="7 10 12 15 17 10"/>
          <line x1="12" y1="15" x2="12" y2="3"/>
        </svg>
      </span>
      <span class="omnibox-dl-label">Download with OmniBox</span>
    `;

    btn.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      if (btn.dataset.busy === '1') return;
      btn.dataset.busy = '1';
      const labelEl = btn.querySelector('.omnibox-dl-label');
      if (labelEl) labelEl.textContent = 'Sending...';
      btn.classList.remove('is-success', 'is-error');

      chrome.runtime.sendMessage(
        {
          type: 'OMNIBOX_DOWNLOAD',
          payload: {
            url: window.location.href,
            title: cleanTitle(),
            quality: 'best-2160p',
            referer: window.location.href,
            userAgent: navigator.userAgent,
          },
        },
        (res) => {
          btn.dataset.busy = '0';
          if (chrome.runtime.lastError || !res?.ok) {
            btn.classList.add('is-error');
            if (labelEl) labelEl.textContent = 'OmniBox Offline';
          } else {
            btn.classList.add('is-success');
            if (labelEl) labelEl.textContent = 'Queued in OmniBox!';
          }
          setTimeout(() => {
            btn.classList.remove('is-success', 'is-error');
            if (labelEl) labelEl.textContent = 'Download with OmniBox';
          }, 2600);
        },
      );
    });

    document.body.appendChild(btn);
  }

  function removeButton() {
    const existing = document.getElementById(BUTTON_ID);
    if (existing) existing.remove();
  }

  function syncVisibility() {
    const hasVideo = Boolean(document.querySelector('video'));
    if (isMediaPageUrl(window.location.href) || hasVideo) {
      createButton();
    } else {
      removeButton();
    }
  }

  // Initial pass and SPA navigation tracking (YouTube, X, Instagram, TikTok, Reddit)
  syncVisibility();
  let lastUrl = window.location.href;
  const observer = new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      syncVisibility();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
