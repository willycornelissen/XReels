(() => {
  'use strict';

  const mediaCache = new Map();

  function extractFromTweetObj(obj, found = []) {
    if (!obj || typeof obj !== 'object') return found;
    const seen = new WeakSet();

    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 22) return;
      if (seen.has(node)) return;
      seen.add(node);

      // Check if this node looks like a Tweet or TweetResult
      const legacy = node.legacy && typeof node.legacy === 'object' ? node.legacy : node;
      const tweetId = node.rest_id || legacy.id_str || node.id_str;
      const extMedia =
        legacy.extended_entities?.media ||
        node.extended_entities?.media ||
        legacy.entities?.media;

      if (tweetId && Array.isArray(extMedia)) {
        const videoItems = extMedia.filter(
          (m) => m && (m.type === 'video' || m.type === 'animated_gif') && m.video_info?.variants
        );
        if (videoItems.length > 0) {
          const authorHandle =
            node.core?.user_results?.result?.legacy?.screen_name ||
            node.core?.user_results?.result?.core?.screen_name ||
            node.user?.screen_name ||
            '';

          const videos = videoItems.map((m) => {
            const mp4s = (m.video_info.variants || [])
              .filter((v) => v && v.content_type === 'video/mp4' && v.url)
              .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

            return {
              mediaKey: m.media_key || m.id_str || '',
              posterUrl: m.media_url_https || m.media_url || '',
              variants: mp4s.map((v) => ({ url: v.url, bitrate: v.bitrate || 0 })),
              durationMs: m.video_info.duration_millis || 0,
            };
          });

          const entry = {
            tweetId: String(tweetId),
            authorHandle,
            videos,
          };
          mediaCache.set(entry.tweetId, entry);
          found.push(entry);
        }
      }

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          walk(node[i], depth + 1);
        }
      } else {
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k === 'parent' || k === 'return' || k === '_owner') continue;
          walk(node[k], depth + 1);
        }
      }
    }

    walk(obj, 0);
    return found;
  }

  function publishFound(items) {
    if (!items || items.length === 0) return;
    window.postMessage(
      {
        source: 'xreels-main',
        type: 'MEDIA_BATCH',
        items,
      },
      '*'
    );
  }

  function tryParseAndExtract(text) {
    if (!text || typeof text !== 'string') return;
    if (!text.includes('video_info') && !text.includes('extended_entities')) return;
    try {
      const json = JSON.parse(text);
      const found = extractFromTweetObj(json);
      publishFound(found);
    } catch {
      // Ignore non-JSON or partial responses
    }
  }

  // Hook fetch
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (url.includes('/i/api/') || url.includes('api.x.com') || url.includes('api.twitter.com')) {
        const clone = response.clone();
        clone.text().then(tryParseAndExtract).catch(() => {});
      }
    } catch {
      // Ignore
    }
    return response;
  };

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xreelsUrl = typeof url === 'string' ? url : '';
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        const url = this.__xreelsUrl || '';
        if (url.includes('/i/api/') || url.includes('api.x.com') || url.includes('api.twitter.com')) {
          if (this.responseType === '' || this.responseType === 'text') {
            tryParseAndExtract(this.responseText);
          } else if (this.responseType === 'json' && this.response) {
            const found = extractFromTweetObj(this.response);
            publishFound(found);
          }
        }
      } catch {
        // Ignore
      }
    });
    return origSend.apply(this, args);
  };

  // React Fiber fallback extraction when content script requests a specific tweetId
  function findInReactFiber(tweetId) {
    if (mediaCache.has(tweetId)) return mediaCache.get(tweetId);

    const links = document.querySelectorAll(`article[data-testid="tweet"] a[href*="/status/${tweetId}"]`);
    for (const link of links) {
      const article = link.closest('article[data-testid="tweet"]');
      if (!article) continue;

      const candidates = [
        article,
        article.querySelector('[data-testid="videoPlayer"]'),
        article.querySelector('[data-testid="videoComponent"]'),
        article.querySelector('video'),
      ].filter(Boolean);

      for (const el of candidates) {
        const fiberKey = Object.keys(el).find(
          (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$')
        );
        if (!fiberKey) continue;

        let fiber = el[fiberKey];
        for (let step = 0; step < 25 && fiber; step++) {
          const props = fiber.memoizedProps || fiber.pendingProps || fiber;
          if (props && typeof props === 'object') {
            const found = extractFromTweetObj(props);
            const match = found.find((f) => f.tweetId === tweetId) || found[0];
            if (match) return match;
          }
          fiber = fiber.return;
        }
      }
    }
    return null;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'xreels-content') return;
    if (event.data.type === 'EXTRACT_FROM_DOM') {
      const { requestId, tweetId } = event.data;
      const data = findInReactFiber(String(tweetId));
      window.postMessage(
        {
          source: 'xreels-main',
          type: 'EXTRACT_RESULT',
          requestId,
          data,
        },
        '*'
      );
    }
  });
})();
