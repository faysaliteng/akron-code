'use strict';

// A widget listens for value changes and for the dashboard closing.
// unmount() must leave nothing behind on the bus.
function mountWidget(bus, name, log) {
  const onChange = (value) => log.push(`${name}:${value}`);
  const onClose = () => log.push(`${name}:closed`);
  const stop = bus.on('change', onChange);
  bus.once('close', onClose);
  return function unmount() {
    stop();
    bus.off('close', onClose);
  };
}

module.exports = { mountWidget };
