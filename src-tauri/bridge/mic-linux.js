'use strict';
// Linux only: WebKit answers the first request of a frame for the microphone at once, but every later one only when the page can be seen (UserMediaPermissionRequestManagerProxy, m_pregrantedRequests), and there is no
// switch for that. Akron also listens while its window is minimised or hidden (the standby for its name, the voice button): the second time it would wait until somebody opens the window, without a word. So each request comes from an empty frame of its own. Whether the microphone may be
// used is decided as before (host.rs, `permission`). A frame goes when its sound has ended and the next one is asked for.
// It stands on the prototype: what is put on `navigator.mediaDevices` itself is gone when WebKit clears that object away.
(() => {
  const all = window.MediaDevices && window.MediaDevices.prototype; if (!all || !all.getUserMedia) return; const real = all.getUserMedia; let frames = [];
  all.getUserMedia = async function getUserMedia(c) {
    frames = frames.filter((x) => { const live = x.stream.getTracks().some((t) => t.readyState === 'live'); if (!live) x.frame.remove(); return live; });
    const frame = document.createElement('iframe'); frame.style.display = 'none'; document.documentElement.append(frame); const own = frame.contentWindow && frame.contentWindow.navigator.mediaDevices;
    if (!own || !own.getUserMedia) { frame.remove(); return real.call(this, c); }
    try { const stream = await own.getUserMedia(c); frames.push({ frame, stream }); return stream; } catch (e) { frame.remove(); throw e; }
  };
})();
