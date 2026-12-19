'use strict';

// Generic Debug Adapter Protocol client.
//
// Wire format: "Content-Length: N\r\n\r\n" followed by N bytes of UTF-8 JSON.
// Works over any readable/writable stream pair: an adapter's stdio
// (debugpy) or a TCP socket (js-debug, delve, codelldb).
//
// Spec: https://microsoft.github.io/debug-adapter-protocol/specification

const { EventEmitter } = require('events');
const net = require('net');

const HEADER_END = Buffer.from('\r\n\r\n', 'ascii');
const MAX_HEADER_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;

function encodeMessage(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

// Incremental parser: push() raw chunks, get whole messages back through
// onMessage. Handles split headers, split bodies and several messages per
// chunk. Content-Length counts bytes, not characters, so it works on Buffers.
class MessageParser {
  constructor(onMessage, onError) {
    this.buf = Buffer.alloc(0);
    this.onMessage = onMessage;
    this.onError = onError || (() => {});
  }

  push(chunk) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    for (;;) {
      const idx = this.buf.indexOf(HEADER_END);
      if (idx < 0) {
        if (this.buf.length > MAX_HEADER_BYTES) {
          this.onError(new Error('DAP header too large; dropping buffered bytes'));
          this.buf = Buffer.alloc(0);
        }
        return;
      }
      const header = this.buf.slice(0, idx).toString('ascii');
      const m = /content-length:\s*(\d+)/i.exec(header);
      if (!m) {
        this.onError(new Error(`DAP header without Content-Length: ${header.slice(0, 80)}`));
        this.buf = this.buf.slice(idx + HEADER_END.length);
        continue;
      }
      const len = Number(m[1]);
      const start = idx + HEADER_END.length;
      if (this.buf.length < start + len) return;
      const raw = this.buf.slice(start, start + len).toString('utf8');
      this.buf = this.buf.slice(start + len);
      let msg;
      try { msg = JSON.parse(raw); } catch (err) {
        this.onError(new Error(`DAP message is not JSON: ${err.message}`));
        continue;
      }
      try { this.onMessage(msg); } catch (err) { this.onError(err); }
    }
  }
}

class DapError extends Error {
  constructor(command, message, body) {
    super(message || `${command} failed`);
    this.name = 'DapError';
    this.command = command;
    this.body = body || null;
  }
}

// Format a DAP ErrorResponse message ({ format: 'x {a}', variables: { a } }).
function formatDapError(resp) {
  const err = resp && resp.body && resp.body.error;
  if (err && err.format) {
    return String(err.format).replace(/\{(\w+)\}/g, (_, k) => (err.variables && err.variables[k] != null ? String(err.variables[k]) : `{${k}}`));
  }
  return (resp && resp.message) || 'request failed';
}

class DapClient extends EventEmitter {
  // reader: Readable stream (adapter -> us); writer: Writable stream (us -> adapter).
  constructor({ reader, writer, name = 'dap', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    super();
    if (!reader || !writer) throw new Error('DapClient needs a reader and a writer stream');
    this.name = name;
    this.reader = reader;
    this.writer = writer;
    this.timeoutMs = timeoutMs;
    this.seq = 0;
    this.pending = new Map();
    this.capabilities = {};
    this.closed = false;
    this.parser = new MessageParser((m) => this._dispatch(m), (err) => this.emit('protocolError', err));
    this._onData = (chunk) => this.parser.push(chunk);
    this._onEnd = () => this.close('adapter closed the connection');
    reader.on('data', this._onData);
    reader.on('end', this._onEnd);
    reader.on('close', this._onEnd);
    reader.on('error', (err) => this.emit('protocolError', err));
    if (writer !== reader && typeof writer.on === 'function') writer.on('error', (err) => this.emit('protocolError', err));
  }

  // Send any protocol message; seq is assigned here.
  send(msg) {
    if (this.closed) throw new Error('DAP connection is closed');
    const full = { ...msg, seq: ++this.seq };
    this.writer.write(encodeMessage(full));
    return full.seq;
  }

  // Send a request; resolves with the response body, rejects with DapError.
  // timeout 0 waits forever (launch/attach can legitimately block until
  // configurationDone, and a user program can run for a long time).
  request(command, args, { timeout } = {}) {
    if (this.closed) return Promise.reject(new Error(`DAP connection is closed (${command})`));
    const ms = timeout === undefined ? this.timeoutMs : timeout;
    return new Promise((resolve, reject) => {
      // Register before writing: an in-process transport can answer
      // synchronously inside write().
      const seq = ++this.seq;
      let timer = null;
      if (ms > 0) {
        timer = setTimeout(() => {
          this.pending.delete(seq);
          reject(new DapError(command, `DAP request timed out after ${ms} ms: ${command}`));
        }, ms);
        if (timer.unref) timer.unref();
      }
      this.pending.set(seq, { command, resolve, reject, timer });
      try {
        this.writer.write(encodeMessage({ seq, type: 'request', command, ...(args === undefined ? {} : { arguments: args }) }));
      } catch (err) {
        this.pending.delete(seq);
        if (timer) clearTimeout(timer);
        reject(err);
      }
    });
  }

  // Answer a reverse request (adapter -> client), e.g. startDebugging.
  respond(req, body, errorMessage) {
    if (this.closed) return;
    this.send({
      type: 'response',
      request_seq: req.seq,
      command: req.command,
      success: !errorMessage,
      ...(errorMessage ? { message: String(errorMessage) } : {}),
      ...(body !== undefined ? { body } : {}),
    });
  }

  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'response') {
      const entry = this.pending.get(msg.request_seq);
      if (!entry) return;
      this.pending.delete(msg.request_seq);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.success === false) entry.reject(new DapError(entry.command, formatDapError(msg), msg.body));
      else entry.resolve(msg.body || {});
      return;
    }
    if (msg.type === 'event') {
      this.emit('event', msg);
      if (msg.event) this.emit(msg.event, msg.body || {}, msg);
      return;
    }
    if (msg.type === 'request') {
      if (this.listenerCount('reverseRequest') > 0) {
        this.emit('reverseRequest', msg, (body, err) => this.respond(msg, body, err));
      } else {
        this.respond(msg, undefined, `Akron Code does not support the "${msg.command}" request`);
      }
    }
  }

  // Resolve once an event arrives (optionally matching a predicate).
  waitForEvent(name, { timeout = DEFAULT_TIMEOUT_MS, filter } = {}) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const onEvt = (body) => {
        if (filter && !filter(body)) return;
        cleanup();
        resolve(body);
      };
      const onClose = () => { cleanup(); reject(new Error(`DAP connection closed while waiting for "${name}"`)); };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.removeListener(name, onEvt);
        this.removeListener('close', onClose);
      };
      this.on(name, onEvt);
      this.once('close', onClose);
      if (timeout > 0) {
        timer = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for DAP event "${name}"`)); }, timeout);
        if (timer.unref) timer.unref();
      }
    });
  }

  close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error(`DAP connection closed (${reason}) before "${entry.command}" answered`));
    }
    this.pending.clear();
    try { this.reader.removeListener('data', this._onData); } catch (_) {}
    try { if (typeof this.writer.end === 'function') this.writer.end(); } catch (_) {}
    if (this.socket) { try { this.socket.destroy(); } catch (_) {} }
    this.emit('close', reason);
  }

  // ---- Typed helpers for the requests Akron uses ----
  async initialize(args = {}) {
    const caps = await this.request('initialize', {
      clientID: 'akron-code',
      clientName: 'Akron Code',
      adapterID: args.adapterID || 'akron',
      locale: 'en',
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
      supportsVariableType: true,
      supportsVariablePaging: false,
      supportsRunInTerminalRequest: false,
      supportsProgressReporting: false,
      supportsInvalidatedEvent: false,
      supportsStartDebuggingRequest: true,
      ...args,
    });
    this.capabilities = caps || {};
    return this.capabilities;
  }

  launch(args) { return this.request('launch', args, { timeout: 0 }); }
  attach(args) { return this.request('attach', args, { timeout: 0 }); }
  configurationDone() { return this.request('configurationDone', {}); }

  // source: { path } ; breakpoints: [{ line, condition?, hitCondition?, logMessage? }]
  setBreakpoints(source, breakpoints = []) {
    const bps = (breakpoints || []).map((b) => (typeof b === 'number' ? { line: b } : b));
    return this.request('setBreakpoints', {
      source: typeof source === 'string' ? { path: source } : source,
      breakpoints: bps,
      lines: bps.map((b) => b.line),
      sourceModified: false,
    });
  }

  setExceptionBreakpoints(filters = []) { return this.request('setExceptionBreakpoints', { filters }); }
  threads() { return this.request('threads'); }
  stackTrace(threadId, { startFrame = 0, levels = 50 } = {}) { return this.request('stackTrace', { threadId, startFrame, levels }); }
  scopes(frameId) { return this.request('scopes', { frameId }); }
  variables(variablesReference) { return this.request('variables', { variablesReference }); }
  continue(threadId) { return this.request('continue', { threadId }); }
  next(threadId) { return this.request('next', { threadId }); }
  stepIn(threadId) { return this.request('stepIn', { threadId }); }
  stepOut(threadId) { return this.request('stepOut', { threadId }); }
  pause(threadId) { return this.request('pause', { threadId }); }
  evaluate(expression, frameId, context = 'repl') {
    return this.request('evaluate', { expression: String(expression), ...(frameId != null ? { frameId } : {}), context });
  }
  disconnect({ terminateDebuggee = true, restart = false } = {}) {
    return this.request('disconnect', { terminateDebuggee, restart }, { timeout: 3000 });
  }
}

// A client over an adapter process's stdin/stdout.
function fromProcess(child, opts = {}) {
  const client = new DapClient({ reader: child.stdout, writer: child.stdin, ...opts });
  client.process = child;
  return client;
}

// Connect to an adapter listening on TCP. Retries while the adapter starts
// up (it may not be listening yet right after spawn).
function connectTcp({ host = '127.0.0.1', port, timeoutMs = 10000, retryMs = 150, isAlive, name } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.createConnection({ host, port });
      sock.once('connect', () => {
        sock.removeAllListeners('error');
        const client = new DapClient({ reader: sock, writer: sock, name: name || `tcp:${port}` });
        client.socket = sock;
        resolve(client);
      });
      sock.once('error', (err) => {
        sock.destroy();
        if ((isAlive && !isAlive()) || Date.now() > deadline) {
          reject(new Error(`Could not connect to the debug adapter at ${host}:${port}: ${err.message}`));
          return;
        }
        const t = setTimeout(attempt, retryMs);
        if (t.unref) t.unref();
      });
    };
    attempt();
  });
}

// Ask the OS for a free TCP port on loopback.
function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

module.exports = {
  DapClient,
  DapError,
  MessageParser,
  encodeMessage,
  formatDapError,
  fromProcess,
  connectTcp,
  freePort,
};
