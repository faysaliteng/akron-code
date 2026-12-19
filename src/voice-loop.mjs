// Item 46i: voice conversation, the parts that need no window or React.
// The loop is: listening → hearing (speech started) → transcribing → thinking
// (waiting for the answer) → speaking → listening again. '' means voice mode is off.

export const VOICE_PHASES = ['starting', 'listening', 'hearing', 'transcribing', 'thinking', 'speaking'];

const LABELS = {
  starting: 'Starting…',
  listening: 'Listening',
  hearing: 'Hearing you',
  transcribing: 'Writing down what you said…',
  thinking: 'Waiting for the answer…',
  speaking: 'Reading the answer',
};

export function voicePhaseLabel(phase) {
  return LABELS[phase] || 'Off';
}

/** Loudness of one frame of samples (root mean square, 0..1). */
export function frameLevel(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

export function joinFrames(frames) {
  let total = 0;
  for (const f of frames) total += f.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const f of frames) { out.set(f, off); off += f.length; }
  return out;
}

/** About 0.4 s of sound kept from before speech is noticed, so the first word is not cut. */
export const PREROLL_FRAMES = 6;

/** While listening: start quickly, end after a pause. */
export const LISTEN_OPTS = { minLevel: 0.012, ratio: 2.5, startMs: 120, silenceMs: 1100, maxMs: 30000 };
/** While an answer is read aloud: the speaker is heard by the microphone too, so only clear,
 * longer speech above that sound interrupts it. */
export const BARGE_IN_OPTS = { minLevel: 0.03, ratio: 3.5, startMs: 300, silenceMs: 1100, maxMs: 30000, warmupMs: 500 };

/**
 * Notices when someone starts and stops talking. feed(level, ms) returns 'start', 'end' or null.
 * The quiet level ("floor") is learned from the room while nobody speaks.
 */
export function createUtteranceDetector(opts = {}) {
  const { minLevel = 0.012, ratio = 2.5, startMs = 120, silenceMs = 1100, maxMs = 30000, warmupMs = 0 } = opts;
  let floor = typeof opts.floor === 'number' ? opts.floor : minLevel / ratio;
  let inSpeech = !!opts.inSpeech;
  let aboveMs = 0;
  let quietMs = 0;
  let speechMs = 0;
  let elapsed = 0;
  const threshold = () => Math.max(minLevel, floor * ratio);
  return {
    get inSpeech() { return inSpeech; },
    get floor() { return floor; },
    threshold,
    feed(level, ms) {
      elapsed += ms;
      if (!inSpeech && elapsed <= warmupMs) { floor += (level - floor) * 0.3; return null; }
      const th = threshold();
      if (!inSpeech) {
        if (level > th) {
          aboveMs += ms;
          if (aboveMs >= startMs) { inSpeech = true; speechMs = aboveMs; quietMs = 0; aboveMs = 0; return 'start'; }
        } else {
          aboveMs = 0;
          floor += (level - floor) * 0.05;
        }
        return null;
      }
      speechMs += ms;
      quietMs = level > th * 0.7 ? 0 : quietMs + ms;
      if (quietMs >= silenceMs || speechMs >= maxMs) {
        inSpeech = false; quietMs = 0; speechMs = 0; aboveMs = 0;
        return 'end';
      }
      return null;
    },
  };
}

/** Markdown answer → words worth saying. Code is not read out character by character. */
export function speechTextFromMarkdown(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' (code is on screen) ')
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ') // real tags only: "x < 3 and y > 2" is read out (hunt 59 r4, item 11)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' link ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>+/gm, '') // a quote mark only at a line start: "y > 2" keeps its ">"
    .replace(/[#*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function messageText(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ');
  return '';
}

/** The newest assistant answer not yet read aloud, or null. */
export function nextReplyToSpeak(messages, spokenIds) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (!m || m.role !== 'assistant') continue;
    if (spokenIds && spokenIds.has(m.id)) return null;
    const text = messageText(m).trim();
    return text ? { id: m.id, text } : null;
  }
  return null;
}

/** Ids of every assistant message already there, so turning voice on does not read old answers. */
export function heardIds(messages) {
  return new Set((Array.isArray(messages) ? messages : []).filter((m) => m && m.role === 'assistant').map((m) => m.id));
}
