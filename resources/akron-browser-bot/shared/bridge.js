/** Desktop bridge messages. Local socket is ws://127.0.0.1:8766. */

export const BRIDGE_URL = "ws://127.0.0.1:8766";
const BRIDGE_RETRY_MS = 20000;

/**
 * Keeps one socket open to the desktop bridge while it is enabled and retries
 * after it closes. While disabled it makes no connection attempt at all: with
 * nothing listening, the browser logs every attempt as an extension error.
 *
 * @param {object} options
 * @param {(url: string) => object} options.createSocket opens a WebSocket
 * @param {(event: object, socket: object) => void} options.onMessage
 * @returns {{ setEnabled(value: boolean): void }}
 */
export function createBridgeLink({
  url = BRIDGE_URL,
  createSocket,
  probeReachable,
  onMessage,
  onOpen,
  onClose,
  retryMs = BRIDGE_RETRY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let enabled = false;
  let socket = null;
  let retryTimer = null;
  let probing = false;

  const scheduleRetry = () => {
    if (!enabled || retryTimer) return;
    retryTimer = setTimer(() => {
      retryTimer = null;
      open();
    }, retryMs);
  };

  const open = async () => {
    if (!enabled || socket || probing) return;
    if (typeof probeReachable === "function") {
      probing = true;
      let reachable = false;
      try {
        reachable = !!(await probeReachable(url));
      } catch {
        reachable = false;
      } finally {
        probing = false;
      }
      if (!enabled || socket) return;
      if (!reachable) {
        scheduleRetry();
        return;
      }
    }
    let next;
    try {
      next = createSocket(url);
    } catch {
      scheduleRetry();
      return;
    }
    socket = next;
    next.onopen = () => {
      if (typeof onOpen === "function") {
        try { onOpen(next); } catch {}
      }
    };
    next.onmessage = (event) => onMessage(event, next);
    next.onerror = () => {};
    next.onclose = () => {
      if (socket === next) socket = null;
      if (typeof onClose === "function") {
        try { onClose(next); } catch {}
      }
      scheduleRetry();
    };
  };

  return {
    /** Item 92 F14: try now (a wake-up alarm calls this; a suspended worker loses its retry timer). */
    poke() {
      if (!enabled || socket || probing) return;
      if (retryTimer) {
        clearTimer(retryTimer);
        retryTimer = null;
      }
      open();
    },
    isOpen() {
      return !!(socket && socket.readyState === 1);
    },
    send(payload) {
      if (!socket || socket.readyState !== 1) return false;
      try {
        socket.send(typeof payload === "string" ? payload : JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    },
    setEnabled(value) {
      const wanted = !!value;
      if (wanted === enabled) return;
      enabled = wanted;
      if (enabled) {
        open();
        return;
      }
      if (retryTimer) {
        clearTimer(retryTimer);
        retryTimer = null;
      }
      const current = socket;
      socket = null;
      if (current) {
        try {
          current.close();
        } catch {}
      }
    },
  };
}

/* ------------------------- desktop authentication ------------------------- */
// Hunt 53: the socket is authenticated both ways with the per-install bridge key the desktop keeps in its data
// folder (browser-bridge.key) and copies into the extension folder as bridge-key.json. The extension never sends
// the key: it sends a nonce, the desktop answers with an HMAC proof over both nonces, the extension checks it and
// answers with the mirror proof. A process that only binds the port, or only connects to it, passes neither check.
const HELLO_TYPE = "ext_hello";
const CHALLENGE_TYPE = "ext_hello_challenge";
const AUTH_TYPE = "ext_" + "auth";
const ACK_TYPE = "ext_hello_ack";
const KEY_RE = /^[a-f0-9]{64}$/;

export function isBridgeKey(value) {
  return typeof value === "string" && KEY_RE.test(value.trim());
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function hexToBytes(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomNonce(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(24);
  cryptoImpl.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** HMAC-SHA256(key, `${label}\n${a}\n${b}`) as hex. Same construction as electron/extbridge.js. */
export async function bridgeProof(key, label, a, b, cryptoImpl = globalThis.crypto) {
  const k = await cryptoImpl.subtle.importKey("raw", hexToBytes(String(key).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await cryptoImpl.subtle.sign("HMAC", k, enc.encode(`${label}\n${a}\n${b}`)));
}
export const serverProof = (key, clientNonce, serverNonce, c) => bridgeProof(key, "akron-bridge-server", clientNonce, serverNonce, c);
export const clientProof = (key, serverNonce, clientNonce, c) => bridgeProof(key, "akron-bridge-client", serverNonce, clientNonce, c);

function sameHex(a, b) {
  const x = String(a || ""), y = String(b || "");
  if (!x || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/**
 * One authenticator per socket. `getKey()` returns the stored bridge key ('' when the extension has none yet).
 * hello() -> the ext_hello message (with the nonce). handle(message) -> { send?: object, authenticated?: true,
 * reject?: string } for the challenge and ack messages, or null for anything else. isAuthenticated() gates every
 * command; until it is true no desktop message is acted on.
 */
export function createBridgeAuth({ getKey, version = "", product = "Akron Browser Bot", cryptoImpl = globalThis.crypto } = {}) {
  const nonce = randomNonce(cryptoImpl);
  let authenticated = false;
  let challenged = false;
  return {
    nonce,
    hello() {
      return { type: HELLO_TYPE, product, version, nonce };
    },
    isAuthenticated() {
      return authenticated;
    },
    async handle(message) {
      const type = message?.type;
      if (type === CHALLENGE_TYPE) {
        if (challenged || authenticated) return { reject: "duplicate challenge" };
        challenged = true;
        const key = String((await getKey()) || "").trim();
        if (!isBridgeKey(key)) return { reject: "no bridge key" };
        const serverNonce = String(message.nonce || "");
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(serverNonce)) return { reject: "bad server nonce" };
        const expected = await serverProof(key, nonce, serverNonce, cryptoImpl);
        if (!sameHex(message.proof, expected)) return { reject: "the desktop did not prove the bridge key" };
        return { send: { type: AUTH_TYPE, proof: await clientProof(key, serverNonce, nonce, cryptoImpl) } };
      }
      if (type === ACK_TYPE) {
        if (!challenged) return { reject: "ack before challenge" };
        if (message.ok === false) return { reject: String(message.error || "refused") };
        authenticated = true;
        return { authenticated: true, active: message.active !== false };
      }
      return null;
    },
  };
}

export function createBridgeHost({ skills = [], onPair, onTask } = {}) {
  const library = [...skills];
  return {
    skills: library,
    async receive(message) {
      const type = message?.type;
      if (type === "ping") return [{ type: "pong" }];
      if (type === "pairing_request") {
        const accepted = onPair ? await onPair(message) : true;
        return [
          accepted
            ? {
                type: "pairing_response",
                request_id: message.request_id,
                device_id: "autobot",
                name: message.name || "Akron",
              }
            : { type: "pairing_response", request_id: message.request_id, dismissed: true },
        ];
      }
      if (type === "skill_list") {
        return [{ type: "skill_list_result", request_id: message.request_id, skills: library.map(publicSkill) }];
      }
      if (type === "skill_get") {
        const skill = library.find((item) => item.id === message.id || item.name === message.name);
        return [{ type: "skill_get_result", request_id: message.request_id, skill: skill ? publicSkill(skill) : null }];
      }
      if (type === "skill_put") {
        const skill = {
          id: message.skill?.id || `skill_${Date.now()}`,
          name: message.skill?.name || "Untitled skill",
          description: message.skill?.description || "",
          instructions: message.skill?.instructions || "",
          enabled: message.skill?.enabled !== false,
        };
        const index = library.findIndex((item) => item.id === skill.id);
        if (index >= 0) library[index] = skill;
        else library.push(skill);
        return [{ type: "skill_put_result", request_id: message.request_id, skill: publicSkill(skill) }];
      }
      if (type === "skill_delete") {
        const before = library.length;
        for (let i = library.length - 1; i >= 0; i--) {
          if (library[i].id === message.id) library.splice(i, 1);
        }
        return [{ type: "skill_delete_result", request_id: message.request_id, deleted: library.length !== before }];
      }
      if (type === "run_task") {
        const events = onTask ? await onTask(message) : [{ type: "assistant_final", text: "ok" }];
        return [{ type: "task_accepted", request_id: message.request_id }, ...events];
      }
      if (type === "settings_get") {
        return [{ type: "settings_result", request_id: message.request_id, settings: message.settings || {} }];
      }
      return [{ type: "error", request_id: message.request_id, message: "Unknown message" }];
    },
  };
}

function publicSkill(skill) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    enabled: skill.enabled !== false,
  };
}
