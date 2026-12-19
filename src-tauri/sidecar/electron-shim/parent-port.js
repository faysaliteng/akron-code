'use strict';
// Loaded with --require into a child started by the shim's utilityProcess.fork: gives it Electron's
// process.parentPort (on('message', ({data}) => …), postMessage) over Node's own IPC channel.
if (typeof process.send === 'function' && !process.parentPort) {
  const { EventEmitter } = require('events');
  const port = new EventEmitter();
  port.postMessage = (m) => { try { process.send(m); } catch (_) {} };
  port.start = () => {};
  process.on('message', (m) => port.emit('message', { data: m, ports: [] }));
  process.parentPort = port;
}
