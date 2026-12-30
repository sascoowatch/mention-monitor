// Runs in the extension's isolated world: touches no page globals, patches no page APIs.
// Selectors come from config.json via the background worker, so they can be updated.
chrome.runtime.sendMessage('config').then(({ adVideo, skip, nag, nagBackdrop }) => {
  // A selector that fails must not stop the loop; the page's own <html>/<body> is never removed.
  const q = (s) => { try { return document.querySelector(s); } catch { return null; } };
  const drop = (el) => { if (el && el !== document.body && el !== document.documentElement) el.remove(); };
  let saved; // the user's mute/speed, restored once the ad is gone

  // shortcut: polling every 250 ms, not a MutationObserver; switch if CPU use matters.
  setInterval(() => {
    const video = q(adVideo);
    if (video) {
      saved ??= { video, muted: video.muted, rate: video.playbackRate };
      video.muted = true;
      video.playbackRate = 16;
      if (isFinite(video.duration)) video.currentTime = video.duration;
      q(skip)?.click();
    } else if (saved) {
      saved.video.muted = saved.muted; // the same element we changed, not just the first <video> on the page
      saved.video.playbackRate = saved.rate;
      saved = undefined;
    }

    // "Ad blockers violate YouTube's Terms of Service" popup: dismiss it and resume playback.
    if (q(nag)) {
      drop(q(`tp-yt-paper-dialog:has(${nag})`));
      drop(q(nagBackdrop));
      q('video')?.play();
    }
  }, 250);
});
