'use strict';
// debounce and throttle on the global setTimeout / clearTimeout.

function debounce(fn, wait, { leading = false, trailing = true } = {}) {
  let timer = null;
  let pending = null; // { self, args } of a call that should run at the end

  function run(call) {
    fn.apply(call.self, call.args);
  }

  function debounced(...args) {
    const call = { self: this, args };
    if (timer === null && leading) {
      run(call);
      pending = null;
    } else {
      pending = call;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const p = pending;
      pending = null;
      if (p && trailing) run(p);
    }, wait);
  }

  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
    pending = null;
  };

  debounced.flush = () => {
    const p = pending;
    debounced.cancel();
    if (p && trailing) run(p);
  };

  return debounced;
}

function throttle(fn, wait, { leading = true, trailing = true } = {}) {
  let timer = null;
  let pending = null;

  function startPeriod() {
    timer = setTimeout(() => {
      timer = null;
      const p = pending;
      pending = null;
      if (p && trailing) {
        fn.apply(p.self, p.args);
        startPeriod();
      }
    }, wait);
  }

  function throttled(...args) {
    const call = { self: this, args };
    if (timer === null) {
      if (leading) fn.apply(call.self, call.args);
      else pending = call;
      startPeriod();
    } else {
      pending = call;
    }
  }

  throttled.cancel = () => {
    clearTimeout(timer);
    timer = null;
    pending = null;
  };

  return throttled;
}

module.exports = { debounce, throttle };
