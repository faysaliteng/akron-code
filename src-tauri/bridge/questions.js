'use strict';
// window.confirm and window.alert: the code after them waits for the answer ("if (confirm(…)) delete"). The dialog plugin of
// the window library puts functions of its own in their place that answer later, and a promise counts as yes: everything
// was done without a question. Here the page really waits, on a request that the shell answers once the person has
// (sidecar/electron-shim/questions.js), in the same box as every other question of the app. No answer is a no.
function install(win, platform) {
  const base = platform === 'win32' ? 'http://akronask.localhost/' : 'akronask://localhost/'; let n = 0;
  const ask = (kind, text) => {
    const x = new win.XMLHttpRequest(); x.open('GET', `${base}${kind}?n=${++n}&t=${encodeURIComponent(String(text === undefined ? '' : text).slice(0, 4000))}`, false); x.send();
    return x.status === 200 ? x.responseText : '';
  };
  // Fixed: the plugin's own script may run after this one.
  const put = (name, fn) => Object.defineProperty(win, name, { configurable: false, enumerable: true, get: () => fn, set() {} });
  put('confirm', function confirm(text) { try { return ask('confirm', text) === 'yes'; } catch (e) { console.warn('a question could not be asked:', e); return false; } });
  put('alert', function alert(text) { try { ask('alert', text); } catch (e) { console.warn('a message could not be shown:', e, text); } });
}

module.exports = { install };
