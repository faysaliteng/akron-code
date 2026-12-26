/* macOS: the page says when it asks for the microphone or the camera and when it was answered (src-tauri/src/ops/page/mac.rs,
   `asks`). WebKit takes the word from the same page in the same order, so the first one is there before the question is. */
(function () {
  'use strict';
  var m = navigator.mediaDevices; var to = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.akronMic;
  if (!m || !m.getUserMedia || !to || m.__akronAsks) return;
  var real = m.getUserMedia.bind(m); var open = 0;
  function tell(on) { try { var a = to.postMessage(on ? '1' : '0'); if (a && a.catch) a.catch(function () {}); } catch (_) { /* the window is closing */ } }
  Object.defineProperty(m, '__akronAsks', { value: true });
  m.getUserMedia = async function getUserMedia(wish) {
    open += 1; if (open === 1) tell(true);
    try { return await real(wish); } finally { open -= 1; if (!open) tell(false); }
  };
})();
