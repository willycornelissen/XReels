import { SimpleMp4Muxer } from './mp4-muxer.js';

function sendProgress(tabId, text) {
  if (!tabId) return;
  chrome.runtime.sendMessage({ type: 'RELAY_PROGRESS', tabId, text }).catch(() => {});
}

async function convertImageToPng(posterUrl) {
  // Prefer original/high-res if twimg URL has format/name params
  let url = posterUrl;
  try {
    const u = new URL(posterUrl);
    if (u.hostname.includes('pbs.twimg.com') && u.searchParams.has('name')) {
      u.searchParams.set('name', 'orig');
      url = u.toString();
    }
  } catch {
    // Keep original
  }

  let resp = await fetch(url);
  if (!resp.ok && url !== posterUrl) {
    resp = await fetch(posterUrl);
  }
  if (!resp.ok) {
    throw new Error(`Erro ao baixar capa (${resp.status})`);
  }

  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);

  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const pngBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar PNG'))), 'image/png');
  });

  return URL.createObjectURL(pngBlob);
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawFrame(ctx, video, targetW, targetH, settings, authorHandle) {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const style = settings.frameStyle || 'blur';

  // 1. Background
  if (style === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
  } else if (style === 'black') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, targetW, targetH);
  } else {
    // Blurred video background
    ctx.fillStyle = '#0f1419';
    ctx.fillRect(0, 0, targetW, targetH);

    const coverScale = Math.max(targetW / vw, targetH / vh);
    const bw = vw * coverScale;
    const bh = vh * coverScale;
    const bx = (targetW - bw) / 2;
    const by = (targetH - bh) / 2;

    ctx.save();
    ctx.filter = 'blur(36px) brightness(0.62) saturate(1.15)';
    ctx.drawImage(video, bx - 24, by - 24, bw + 48, bh + 48);
    ctx.restore();
  }

  // 2. Centered foreground video
  const padX = Math.round(targetW * 0.04);
  const padY = Math.round(targetH * 0.06);
  const availW = targetW - padX * 2;
  const availH = targetH - padY * 2;
  const fitScale = Math.min(availW / vw, availH / vh);

  const dw = Math.round(vw * fitScale);
  const dh = Math.round(vh * fitScale);
  const dx = Math.round((targetW - dw) / 2);
  const dy = Math.round((targetH - dh) / 2);
  const radius = settings.roundedCorners ? Math.round(Math.min(dw, dh) * 0.032) : 0;

  ctx.save();
  if (style !== 'white') {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 10;
  } else {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
  }

  if (radius > 0) {
    drawRoundedRectPath(ctx, dx, dy, dw, dh, radius);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
  }

  ctx.drawImage(video, dx, dy, dw, dh);
  ctx.restore();

  // 3. Optional subtle @author watermark
  if (settings.showWatermark && authorHandle) {
    ctx.save();
    ctx.font = '600 28px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = `@${authorHandle}`;
    const textY = Math.min(targetH - 48, dy + dh + 42);
    ctx.fillStyle = style === 'white' ? 'rgba(15, 20, 25, 0.72)' : 'rgba(255, 255, 255, 0.82)';
    ctx.shadowColor = style === 'white' ? 'transparent' : 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = 8;
    ctx.fillText(text, targetW / 2, textY);
    ctx.restore();
  }
}

async function encodeWithWebCodecs(video, arrayBuffer, targetW, targetH, settings, authorHandle, tabId) {
  if (typeof VideoEncoder === 'undefined') {
    throw new Error('WebCodecs não disponível');
  }

  const fps = 30;
  const duration = video.duration;
  const totalFrames = Math.max(1, Math.ceil(duration * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);

  // Pick a supported H.264 profile
  const codecs = ['avc1.4d002a', 'avc1.64002a', 'avc1.42001f'];
  let chosenCodec = null;
  for (const codec of codecs) {
    const support = await VideoEncoder.isConfigSupported({
      codec,
      width: targetW,
      height: targetH,
      bitrate: 5_000_000,
      framerate: fps,
      avc: { format: 'avc' },
    });
    if (support.supported) {
      chosenCodec = codec;
      break;
    }
  }
  if (!chosenCodec) {
    throw new Error('H.264 VideoEncoder não suportado neste dispositivo');
  }

  // Decode audio if present
  let audioBuffer = null;
  try {
    const audioCtx = new AudioContext();
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    await audioCtx.close();
  } catch {
    audioBuffer = null;
  }

  const audioSampleRate = audioBuffer ? audioBuffer.sampleRate : 48000;
  const audioChannels = audioBuffer ? Math.min(2, audioBuffer.numberOfChannels) : 2;

  const muxer = new SimpleMp4Muxer({
    width: targetW,
    height: targetH,
    audioSampleRate,
    audioChannels,
  });

  let videoError = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      videoError = e;
    },
  });

  videoEncoder.configure({
    codec: chosenCodec,
    width: targetW,
    height: targetH,
    bitrate: 5_000_000,
    framerate: fps,
    avc: { format: 'avc' },
  });

  // Encode audio track if present and AudioEncoder is supported
  if (audioBuffer && typeof AudioEncoder !== 'undefined') {
    const aacSupport = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: audioSampleRate,
      numberOfChannels: audioChannels,
      bitrate: 128000,
    });

    if (aacSupport.supported) {
      const audioEncoder = new AudioEncoder({
        output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        error: () => {},
      });

      audioEncoder.configure({
        codec: 'mp4a.40.2',
        sampleRate: audioSampleRate,
        numberOfChannels: audioChannels,
        bitrate: 128000,
      });

      const chunkSamples = 1024;
      const totalSamples = audioBuffer.length;
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = audioChannels > 1 ? audioBuffer.getChannelData(1) : ch0;

      for (let offset = 0; offset < totalSamples; offset += chunkSamples) {
        const len = Math.min(chunkSamples, totalSamples - offset);
        const planar = new Float32Array(len * audioChannels);
        planar.set(ch0.subarray(offset, offset + len), 0);
        if (audioChannels > 1) {
          planar.set(ch1.subarray(offset, offset + len), len);
        }

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: audioSampleRate,
          numberOfFrames: len,
          numberOfChannels: audioChannels,
          timestamp: Math.round((offset / audioSampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d', { alpha: false });

  for (let i = 0; i < totalFrames; i++) {
    if (videoError) throw videoError;

    const timeSec = Math.min(duration - 0.001, i / fps);
    await seekVideo(video, timeSec);
    drawFrame(ctx, video, targetW, targetH, settings, authorHandle);

    const frame = new VideoFrame(canvas, {
      timestamp: i * frameDurationUs,
      duration: frameDurationUs,
    });
    videoEncoder.encode(frame, { keyFrame: i % 60 === 0 });
    frame.close();

    if (videoEncoder.encodeQueueSize > 8) {
      await videoEncoder.flush();
    }

    if (i % 15 === 0 || i === totalFrames - 1) {
      const pct = Math.round(((i + 1) / totalFrames) * 100);
      sendProgress(tabId, `Renderizando ${targetW}×${targetH}: ${pct}%`);
    }
  }

  await videoEncoder.flush();
  videoEncoder.close();
  if (videoError) throw videoError;

  const mp4Bytes = muxer.finalize();
  const outBlob = new Blob([mp4Bytes], { type: 'video/mp4' });
  return { url: URL.createObjectURL(outBlob), ext: 'mp4' };
}

function seekVideo(video, timeSec) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - timeSec) < 0.002) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = timeSec;
    setTimeout(finish, 400);
  });
}

async function encodeWithMediaRecorder(video, targetW, targetH, settings, authorHandle, tabId) {
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d', { alpha: false });

  const mimeCandidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });

  video.currentTime = 0;
  video.muted = true;
  recorder.start(250);
  await video.play();

  await new Promise((resolve) => {
    function step() {
      drawFrame(ctx, video, targetW, targetH, settings, authorHandle);
      const pct = video.duration ? Math.min(99, Math.round((video.currentTime / video.duration) * 100)) : 50;
      sendProgress(tabId, `Gravando ${targetW}×${targetH}: ${pct}%`);
      if (video.ended || video.paused) {
        resolve();
        return;
      }
      requestAnimationFrame(step);
    }
    video.addEventListener('ended', resolve, { once: true });
    requestAnimationFrame(step);
  });

  recorder.stop();
  await stopped;
  const outBlob = new Blob(chunks, { type: mimeType });
  return { url: URL.createObjectURL(outBlob), ext };
}

async function renderVerticalVideo({ mp4Url, authorHandle, settings, tabId }) {
  const [wStr, hStr] = (settings.resolution || '1080x1920').split('x');
  const targetW = parseInt(wStr, 10) || 1080;
  const targetH = parseInt(hStr, 10) || 1920;

  sendProgress(tabId, 'Baixando vídeo original...');
  const resp = await fetch(mp4Url);
  if (!resp.ok) {
    throw new Error(`Erro ao baixar vídeo (${resp.status})`);
  }
  const arrayBuffer = await resp.arrayBuffer();
  const srcBlob = new Blob([arrayBuffer], { type: 'video/mp4' });
  const srcUrl = URL.createObjectURL(srcBlob);

  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = srcUrl;

  await new Promise((resolve, reject) => {
    video.onloadeddata = resolve;
    video.onerror = () => reject(new Error('Não foi possível decodificar o vídeo'));
  });

  try {
    try {
      return await encodeWithWebCodecs(video, arrayBuffer, targetW, targetH, settings, authorHandle, tabId);
    } catch {
      return await encodeWithMediaRecorder(video, targetW, targetH, settings, authorHandle, tabId);
    }
  } finally {
    URL.revokeObjectURL(srcUrl);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;

  if (msg.type === 'CONVERT_TO_PNG') {
    convertImageToPng(msg.posterUrl)
      .then((blobUrl) => sendResponse({ ok: true, blobUrl }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'RENDER_VERTICAL') {
    renderVerticalVideo(msg)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'REVOKE_URL' && msg.url) {
    URL.revokeObjectURL(msg.url);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
