const DEFAULT_SETTINGS = {
  resolution: '1080x1920',
  frameStyle: 'blur',
  roundedCorners: true,
  showWatermark: false,
  quickAction: 'menu',
};

const els = {
  resolution: document.getElementById('resolution'),
  frameStyle: document.getElementById('frameStyle'),
  roundedCorners: document.getElementById('roundedCorners'),
  showWatermark: document.getElementById('showWatermark'),
  quickAction: document.getElementById('quickAction'),
  status: document.getElementById('status'),
};

function showSaved() {
  els.status.textContent = 'Configurações salvas!';
  els.status.style.opacity = '1';
  clearTimeout(showSaved._t);
  showSaved._t = setTimeout(() => {
    els.status.textContent = 'Salvo automaticamente';
    els.status.style.opacity = '0.85';
  }, 1500);
}

chrome.storage.sync.get(DEFAULT_SETTINGS, (settings) => {
  els.resolution.value = settings.resolution;
  els.frameStyle.value = settings.frameStyle;
  els.roundedCorners.checked = settings.roundedCorners;
  els.showWatermark.checked = settings.showWatermark;
  els.quickAction.value = settings.quickAction;
});

function save() {
  chrome.storage.sync.set(
    {
      resolution: els.resolution.value,
      frameStyle: els.frameStyle.value,
      roundedCorners: els.roundedCorners.checked,
      showWatermark: els.showWatermark.checked,
      quickAction: els.quickAction.value,
    },
    showSaved
  );
}

Object.values(els).forEach((el) => {
  if (el && el.id !== 'status') {
    el.addEventListener('change', save);
  }
});
