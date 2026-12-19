'use strict';
// ipcMain as Electron's main process has it, fed by the bridge: renderer invoke() calls run the registered
// handle() function, send() calls are emitted as events, both with an event whose sender is the window's
// webContents and whose senderFrame carries the page URL the Rust shell read from the WebView itself.
const { EventEmitter } = require('events');
const codec = require('../../bridge/codec');

class IpcMain extends EventEmitter {
  constructor() { super(); this.setMaxListeners(0); this._handlers = new Map(); }
  handle(channel, fn) {
    if (this._handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    if (typeof fn !== 'function') throw new TypeError('handler must be a function');
    this._handlers.set(channel, fn);
  }
  handleOnce(channel, fn) {
    this.handle(channel, (...a) => { this.removeHandler(channel); return fn(...a); });
  }
  removeHandler(channel) { this._handlers.delete(channel); }
}

const ipcMain = new IpcMain();

function errMessage(err) {
  if (err instanceof Error) return `${err.name && err.name !== 'Error' ? '' : ''}${err.message}`;
  return String(err);
}

/** Runs one renderer invoke; returns the codec string of the result, or throws with the message to show. */
async function dispatchInvoke(event, channelName, argsStr) {
  const args = codec.decode(argsStr);
  const wcHandlers = event.sender && event.sender.ipc && event.sender.ipc._handlers;
  const fn = (wcHandlers && wcHandlers.get(channelName)) || ipcMain._handlers.get(channelName);
  if (!fn) throw new Error(`No handler registered for '${channelName}'`);
  const value = await fn(event, ...(Array.isArray(args) ? args : []));
  return codec.encode(value);
}

function dispatchSend(event, channelName, argsStr) {
  let args;
  try { args = codec.decode(argsStr); } catch (_) { args = []; }
  if (!Array.isArray(args)) args = [args];
  if (event.sender && event.sender.ipc) event.sender.ipc.emit(channelName, event, ...args);
  ipcMain.emit(channelName, event, ...args);
}

module.exports = { ipcMain, IpcMain, dispatchInvoke, dispatchSend, errMessage };
