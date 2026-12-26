/* macOS: the page says when it asks for the microphone or the camera and when it was answered (src-tauri/src/ops/page/mac.rs,
   `asks`). WebKit takes the word from the same page in the same order, so the first one is there before the question is.
   It stands on the prototype: what is put on `navigator.mediaDevices` itself is gone when WebKit clears that object away. */
(function () {
  'use strict';
  var all = window.MediaDevices && window.MediaDevices.prototype;
  if (!all || !all.getUserMedia || all.getUserMedia.akron) return;
  var real = all.getUserMedia; var open = 0;
  function tell(on) { try { var a = window.webkit.messageHandlers.akronMic.postMessage(on ? '1' : '0'); if (a && a.catch) a.catch(function () {}); } catch (_) { /* the window is closing */ } }
  all.getUserMedia = async function getUserMedia(wish) {
    open += 1; if (open === 1) tell(true);
    try { return await real.call(this, wish); } finally { open -= 1; if (!open) tell(false); }
  };
  all.getUserMedia.akron = true;
})();
