(() => {
  'use strict';

  const mediaMap = new Map();
  let activePopover = null;
  let activeToast = null;
  let toastTimer = null;

  const DEFAULT_SETTINGS = {
    resolution: '1080x1920',
    frameStyle: 'blur',
    roundedCorners: true,
    showWatermark: false,
    quickAction: 'menu',
  };

  // Receive media metadata intercepted by injected.js (MAIN world)
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'xreels-main') return;
    if (event.data.type === 'MEDIA_BATCH' && Array.isArray(event.data.items)) {
      for (const item of event.data.items) {
        if (item?.tweetId) {
          mediaMap.set(String(item.tweetId), item);
        }
      }
    }
  });

  function showToast(message, type = 'info', durationMs = 3500) {
    if (activeToast) {
      activeToast.remove();
      activeToast = null;
    }
    clearTimeout(toastTimer);

    const toast = document.createElement('div');
    toast.className = `xreels-toast ${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);
    activeToast = toast;

    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        toast.remove();
        if (activeToast === toast) activeToast = null;
      }, durationMs);
    }
  }

  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  }

  document.addEventListener('click', (e) => {
    if (activePopover && !activePopover.contains(e.target) && !e.target.closest('.xreels-btn')) {
      closePopover();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });

  function getTweetId(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    const pageMatch = window.location.pathname.match(/\/status\/(\d+)/);
    return pageMatch ? pageMatch[1] : null;
  }

  function getDomPosterUrl(article) {
    const video = article.querySelector('video');
    if (video?.poster) return video.poster;
    const img = article.querySelector('[data-testid="videoPlayer"] img');
    return img?.src || '';
  }

  function getAuthorFromDom(article) {
    const userNameEl = article.querySelector('[data-testid="User-Name"]');
    if (!userNameEl) return '';
    const match = userNameEl.textContent?.match(/@([A-Za-z0-9_]+)/);
    return match ? match[1] : '';
  }

  function requestFromMainDom(tweetId) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve(null);
      }, 800);

      function onMsg(event) {
        if (
          event.source === window &&
          event.data?.source === 'xreels-main' &&
          event.data.type === 'EXTRACT_RESULT' &&
          event.data.requestId === requestId
        ) {
          clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          resolve(event.data.data || null);
        }
      }

      window.addEventListener('message', onMsg);
      window.postMessage({ source: 'xreels-content', type: 'EXTRACT_FROM_DOM', requestId, tweetId }, '*');
    });
  }

  async function resolveTweetMedia(article, tweetId) {
    let info = tweetId ? mediaMap.get(String(tweetId)) : null;

    if (!info && tweetId) {
      info = await requestFromMainDom(String(tweetId));
      if (info) mediaMap.set(String(tweetId), info);
    }

    if (!info && tweetId) {
      // Fallback: ask background worker to fetch from X syndication endpoint
      const res = await chrome.runtime.sendMessage({
        type: 'FETCH_TWEET_MEDIA',
        tweetId: String(tweetId),
      });
      if (res?.ok && res.data) {
        info = res.data;
        mediaMap.set(String(tweetId), info);
      }
    }

    const domPoster = getDomPosterUrl(article);
    const domAuthor = getAuthorFromDom(article);

    if (!info) {
      return {
        tweetId: tweetId || String(Date.now()),
        authorHandle: domAuthor,
        posterUrl: domPoster,
        mp4Url: '',
      };
    }

    const firstVideo = info.videos?.[0];
    return {
      tweetId: info.tweetId || tweetId || String(Date.now()),
      authorHandle: info.authorHandle || domAuthor,
      posterUrl: firstVideo?.posterUrl || domPoster,
      mp4Url: firstVideo?.variants?.[0]?.url || '',
    };
  }

  async function getSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(DEFAULT_SETTINGS, resolve);
    });
  }

  async function runAction(action, article, btn) {
    closePopover();
    const tweetId = getTweetId(article);
    btn.classList.add('xreels-busy');
    const origHtml = btn.innerHTML;
    btn.innerHTML = '<span class="xreels-spinner"></span>';

    try {
      const media = await resolveTweetMedia(article, tweetId);
      const settings = await getSettings();

      if (action === 'png') {
        if (!media.posterUrl) {
          throw new Error('Não foi possível encontrar a imagem de capa deste vídeo.');
        }
        showToast('Convertendo capa para PNG...', 'info', 0);
        const res = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_COVER_PNG',
          posterUrl: media.posterUrl,
          filename: `xreels-${media.authorHandle || 'x'}-${media.tweetId}-capa.png`,
        });
        if (!res?.ok) throw new Error(res?.error || 'Falha ao baixar capa PNG.');
        showToast('Capa PNG baixada!', 'success');
      } else if (action === 'mp4') {
        if (!media.mp4Url) {
          throw new Error('URL MP4 não encontrada. Tente abrir o post ou reproduzir o vídeo.');
        }
        showToast('Baixando vídeo MP4...', 'info', 2500);
        const res = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_MP4',
          mp4Url: media.mp4Url,
          filename: `xreels-${media.authorHandle || 'x'}-${media.tweetId}.mp4`,
        });
        if (!res?.ok) throw new Error(res?.error || 'Falha ao baixar MP4.');
        showToast('Vídeo MP4 baixado!', 'success');
      } else if (action === 'vertical') {
        if (!media.mp4Url) {
          throw new Error('URL MP4 não encontrada. Tente abrir o post ou reproduzir o vídeo.');
        }
        const resLabel = settings.resolution.replace('x', '×');
        showToast(`Gerando moldura vertical ${resLabel}...`, 'info', 0);
        const res = await chrome.runtime.sendMessage({
          type: 'RENDER_VERTICAL_VIDEO',
          mp4Url: media.mp4Url,
          authorHandle: media.authorHandle,
          tweetId: media.tweetId,
          settings,
          filename: `xreels-${media.authorHandle || 'x'}-${media.tweetId}-${settings.resolution}.mp4`,
        });
        if (!res?.ok) throw new Error(res?.error || 'Falha ao gerar vídeo vertical.');
        showToast(`Vídeo ${resLabel} pronto e baixado!`, 'success');
      }
    } catch (err) {
      showToast(err.message || 'Erro ao processar vídeo.', 'error', 4500);
    } finally {
      btn.classList.remove('xreels-busy');
      btn.innerHTML = origHtml;
    }
  }

  function openMenu(article, btn, settings) {
    closePopover();

    const rect = btn.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'xreels-popover';
    const resLabel = settings.resolution.replace('x', '×');

    pop.innerHTML = `
      <div class="xreels-popover-header">
        <span class="xreels-popover-title">XReels Download</span>
        <span class="xreels-popover-res">${resLabel}</span>
      </div>
      <button class="xreels-menu-item" data-action="png" type="button">
        <span class="xreels-menu-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="3" width="18" height="18" rx="3"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <path d="M21 15l-5-5L5 21"/>
          </svg>
        </span>
        <span class="xreels-menu-text">
          <span class="xreels-menu-label">Baixar Capa (PNG)</span>
          <span class="xreels-menu-sub">Imagem thumbnail em alta qualidade</span>
        </span>
      </button>
      <button class="xreels-menu-item" data-action="mp4" type="button">
        <span class="xreels-menu-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
        </span>
        <span class="xreels-menu-text">
          <span class="xreels-menu-label">Baixar Vídeo (MP4)</span>
          <span class="xreels-menu-sub">Arquivo original na maior resolução</span>
        </span>
      </button>
      <button class="xreels-menu-item" data-action="vertical" type="button">
        <span class="xreels-menu-icon vertical">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="6" y="2" width="12" height="20" rx="2"/>
            <path d="M12 8v6m0 0l-2.5-2.5M12 14l2.5-2.5"/>
          </svg>
        </span>
        <span class="xreels-menu-text">
          <span class="xreels-menu-label">Moldura Vertical (${resLabel})</span>
          <span class="xreels-menu-sub">Para Instagram, TikTok e Stories</span>
        </span>
      </button>
    `;

    document.body.appendChild(pop);

    // Position popover near button, keeping inside viewport
    const popRect = pop.getBoundingClientRect();
    let top = rect.bottom + 8;
    let left = rect.right - popRect.width;
    if (top + popRect.height > window.innerHeight - 12) {
      top = rect.top - popRect.height - 8;
    }
    if (left < 12) left = 12;
    pop.style.top = `${Math.max(12, top)}px`;
    pop.style.left = `${left}px`;

    pop.querySelectorAll('.xreels-menu-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = item.getAttribute('data-action');
        runAction(action, article, btn);
      });
    });

    activePopover = pop;
  }

  function findActionBar(article) {
    const groups = article.querySelectorAll('div[role="group"]');
    for (const g of groups) {
      if (g.querySelector('[data-testid="reply"], [data-testid="like"], [data-testid="unlike"]')) {
        return g;
      }
    }
    return null;
  }

  function hasVideo(article) {
    return Boolean(
      article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"], video')
    );
  }

  function injectButton(article) {
    if (!hasVideo(article)) return;
    const actionBar = findActionBar(article);
    if (!actionBar || actionBar.querySelector('.xreels-action-wrap')) return;

    const wrap = document.createElement('div');
    wrap.className = 'xreels-action-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xreels-btn';
    btn.title = 'Baixar vídeo com XReels (PNG, MP4, 1080×1920)';
    btn.setAttribute('aria-label', 'Baixar vídeo com XReels');
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6" y="2.5" width="12" height="19" rx="2.5"></rect>
        <path d="M12 7.5v7"></path>
        <path d="M9.2 11.8L12 14.6l2.8-2.8"></path>
      </svg>
    `;

    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const settings = await getSettings();
      if (settings.quickAction && settings.quickAction !== 'menu') {
        runAction(settings.quickAction, article, btn);
      } else {
        openMenu(article, btn, settings);
      }
    });

    wrap.appendChild(btn);
    actionBar.appendChild(wrap);
  }

  function scanTweets() {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      injectButton(article);
    }
  }

  // Listen for progress updates from background/offscreen
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'XREELS_PROGRESS' && msg.text) {
      showToast(msg.text, 'info', 0);
    }
  });

  const observer = new MutationObserver(() => {
    scanTweets();
  });

  observer.observe(document.body, { childList: true, subtree: true });
  scanTweets();
})();
