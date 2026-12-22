// Decode covers outside the transformed workflow canvas. The canvas contains
// ordinary images; native video playback lives in the output panel.
const covers = new Map();
export const videoCover = url => covers.get(url)?.image;

// URLs include the file revision. A failed decode of the same bytes should
// not restart on every task poll. Give transient failures one later attempt.
const queued = new Set();
let active = 0;
function start(url, entry) {
  active++;
  const video = document.createElement('video');
  video.preload = 'auto'; video.muted = true; video.playsInline = true;
  let frameRequest;
  const finish = (image, retryable = false) => {
    clearTimeout(timeout);
    if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest);
    video.onloadeddata = video.onerror = null;
    video.removeAttribute('src'); video.load();
    entry.image = image;
    if (retryable && !entry.retried) {
      entry.retried = true;
      entry.retryAt = Date.now() + 30_000;
    }
    if (image) for (const target of entry.targets) {
      if (target.isConnected && target.dataset.videoCover === url) target.src = image;
    }
    entry.targets = null;
    active--;
    drain();
  };
  const capture = () => {
    try {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 400 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      finish(canvas.toDataURL('image/jpeg', .85));
    } catch { finish(undefined); }
  };
  video.onerror = () => {
    const code = video.error?.code;
    finish(undefined, code === MediaError.MEDIA_ERR_NETWORK || code === MediaError.MEDIA_ERR_ABORTED);
  };
  const timeout = setTimeout(() => finish(undefined, true), 15_000);
  video.src = url;
  // Subscribe before the first frame is presented. Waiting until loadeddata
  // to subscribe can miss the only frame of a paused video.
  if (video.requestVideoFrameCallback) frameRequest = video.requestVideoFrameCallback(capture);
  else video.onloadeddata = capture;
}

function drain() {
  for (const url of queued) {
    if (active >= 4) break;
    queued.delete(url);
    const entry = covers.get(url);
    const visible = [...entry.targets].some(image => image.isConnected && image.dataset.videoCover === url && !image.closest('details:not([open])'));
    if (visible) start(url, entry);
    else covers.delete(url);
  }
}

export function loadVideoCovers(root) {
  for (const image of root.querySelectorAll('img[data-video-cover]')) {
    if (image.hasAttribute('src') || image.closest('details:not([open])')) continue;
    const url = image.dataset.videoCover;
    const entry = covers.get(url) ?? {};
    if (entry.image) image.src = entry.image;
    else if (entry.targets) entry.targets.add(image);
    else if (!covers.has(url) || entry.retryAt <= Date.now()) {
      entry.targets = new Set([image]);
      entry.retryAt = Infinity;
      covers.set(url, entry);
      queued.add(url);
    }
  }
  drain();
}
