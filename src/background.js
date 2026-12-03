let creatingOffscreen = null;

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL('src/offscreen.html');
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });
  if (existing.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'src/offscreen.html',
    reasons: ['BLOBS', 'AUDIO_PLAYBACK'],
    justification: 'Converter capa para PNG e renderizar vídeo em moldura vertical 1080x1920.',
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

function downloadUrl(url, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url,
        filename,
        saveAs: false,
      },
      (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          reject(new Error(chrome.runtime.lastError?.message || 'Falha ao iniciar download.'));
        } else {
          resolve(downloadId);
        }
      }
    );
  });
}

// Syndication token formula used by X embed widgets
function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

async function fetchTweetMediaFallback(tweetId) {
  const token = syndicationToken(tweetId);
  const url = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(tweetId)}&token=${encodeURIComponent(token)}`;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const data = await resp.json();

  const mediaDetails = data?.mediaDetails || [];
  const videoItems = mediaDetails.filter(
    (m) => m && (m.type === 'video' || m.type === 'animated_gif') && m.video_info?.variants
  );
  if (videoItems.length === 0) return null;

  return {
    tweetId: String(tweetId),
    authorHandle: data?.user?.screen_name || '',
    videos: videoItems.map((m) => ({
      mediaKey: m.media_key || '',
      posterUrl: m.media_url_https || '',
      variants: (m.video_info.variants || [])
        .filter((v) => v && v.content_type === 'video/mp4' && v.url)
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
        .map((v) => ({ url: v.url, bitrate: v.bitrate || 0 })),
      durationMs: m.video_info.duration_millis || 0,
    })),
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'RELAY_PROGRESS' && msg.tabId) {
    chrome.tabs.sendMessage(msg.tabId, { type: 'XREELS_PROGRESS', text: msg.text }).catch(() => {});
    return false;
  }

  if (msg.type === 'FETCH_TWEET_MEDIA') {
    fetchTweetMediaFallback(msg.tweetId)
      .then((data) => sendResponse({ ok: Boolean(data), data }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'DOWNLOAD_MP4') {
    downloadUrl(msg.mp4Url, msg.filename)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'DOWNLOAD_COVER_PNG') {
    (async () => {
      await ensureOffscreenDocument();
      const res = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'CONVERT_TO_PNG',
        posterUrl: msg.posterUrl,
      });
      if (!res?.ok) throw new Error(res?.error || 'Falha ao converter capa para PNG.');
      await downloadUrl(res.blobUrl, msg.filename);
      setTimeout(() => {
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE_URL', url: res.blobUrl }).catch(() => {});
      }, 10000);
      return { ok: true };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'RENDER_VERTICAL_VIDEO') {
    (async () => {
      await ensureOffscreenDocument();
      const res = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'RENDER_VERTICAL',
        mp4Url: msg.mp4Url,
        authorHandle: msg.authorHandle,
        settings: msg.settings,
        tabId: sender?.tab?.id || null,
      });
      if (!res?.ok) throw new Error(res?.error || 'Falha ao renderizar vídeo vertical.');

      const filename =
        res.ext && !msg.filename.endsWith(`.${res.ext}`)
          ? msg.filename.replace(/\.[^.]+$/, `.${res.ext}`)
          : msg.filename;

      await downloadUrl(res.url, filename);
      setTimeout(() => {
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE_URL', url: res.url }).catch(() => {});
      }, 15000);
      return { ok: true };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
