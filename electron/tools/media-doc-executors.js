'use strict';
const mediaGen = require('../media-gen');
const docStudio = require('../doc-studio');

const mediaDocToolDefinitions = [
  {
    name: 'GenerateImage',
    description: 'Generate an image from a text prompt using the best configured image model (Gemini Imagen/Flash-Image, OpenAI gpt-image-1/DALL-E 3, xAI/Together/Flux, local ComfyUI/A1111, or built-in offline SVG/Canvas studio). Saves into the workspace and emits an inline studio preview.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        output_path: { type: 'string' },
        aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3'] },
        format: { type: 'string', enum: ['png', 'webp', 'jpg', 'svg'] },
        style: { type: 'string' },
        model: { type: 'string' },
        count: { type: 'number' },
        cwd: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'create_image',
    description: 'Alias of GenerateImage: generate an image from a text prompt.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        output_path: { type: 'string' },
        aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3'] },
        format: { type: 'string', enum: ['png', 'webp', 'jpg', 'svg'] },
        style: { type: 'string' },
        model: { type: 'string' },
        count: { type: 'number' },
        cwd: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'EditImage',
    description: 'Edit, transform, resize, crop, convert (png/webp/jpg/avif/ico), remove background, upscale, watermark, annotate, or OCR an image.',
    parameters: {
      type: 'object',
      properties: {
        input_path: { type: 'string' },
        output_path: { type: 'string' },
        operation: { type: 'string', enum: ['ai_edit', 'inpaint', 'remove_background', 'upscale', 'resize', 'crop', 'convert', 'watermark', 'annotate', 'ocr'] },
        instruction: { type: 'string' },
        mask_path: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        crop_box: { description: 'Object {x,y,width,height} or [x,y,w,h]' },
        format: { type: 'string' },
        watermark_text: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['input_path', 'operation'],
    },
  },
  {
    name: 'edit_image',
    description: 'Alias of EditImage.',
    parameters: {
      type: 'object',
      properties: {
        input_path: { type: 'string' },
        output_path: { type: 'string' },
        operation: { type: 'string', enum: ['ai_edit', 'inpaint', 'remove_background', 'upscale', 'resize', 'crop', 'convert', 'watermark', 'annotate', 'ocr'] },
        instruction: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        crop_box: {},
        format: { type: 'string' },
        watermark_text: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['input_path', 'operation'],
    },
  },
  {
    name: 'GenerateVideo',
    description: 'Generate a video or motion graphic (.mp4, .webm, .gif) from a prompt, reference image (image-to-video), or HTML animation code via Veo/Sora/Fal/ComfyUI or built-in 30fps studio renderer.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        output_path: { type: 'string' },
        duration_sec: { type: 'number' },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'] },
        fps: { type: 'number', enum: [24, 30] },
        image_path: { type: 'string' },
        html_animation_code: { type: 'string' },
        format: { type: 'string', enum: ['mp4', 'webm', 'gif'] },
        cwd: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'generate_video',
    description: 'Alias of GenerateVideo.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        output_path: { type: 'string' },
        duration_sec: { type: 'number' },
        aspect_ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'] },
        fps: { type: 'number' },
        image_path: { type: 'string' },
        format: { type: 'string', enum: ['mp4', 'webm', 'gif'] },
        cwd: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'EditVideo',
    description: 'Inspect, trim, concat, extract keyframes/contact sheet, extract/mux audio, burn SRT/VTT subtitles, resize, adjust speed, compress, or convert video to GIF using ffmpeg/ffprobe.',
    parameters: {
      type: 'object',
      properties: {
        input_path: { type: 'string' },
        output_path: { type: 'string' },
        operation: { type: 'string', enum: ['trim', 'concat', 'extract_frames', 'extract_audio', 'add_audio', 'add_subtitles', 'resize', 'speed', 'to_gif', 'compress', 'inspect'] },
        start_sec: { type: 'number' },
        end_sec: { type: 'number' },
        extra_inputs: { type: 'array', items: { type: 'string' } },
        subtitles_srt: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        speed_factor: { type: 'number' },
        count: { type: 'number' },
        cwd: { type: 'string' },
      },
      required: ['input_path', 'operation'],
    },
  },
  {
    name: 'edit_video',
    description: 'Alias of EditVideo.',
    parameters: {
      type: 'object',
      properties: {
        input_path: { type: 'string' },
        output_path: { type: 'string' },
        operation: { type: 'string', enum: ['trim', 'concat', 'extract_frames', 'extract_audio', 'add_audio', 'add_subtitles', 'resize', 'speed', 'to_gif', 'compress', 'inspect'] },
        start_sec: { type: 'number' },
        end_sec: { type: 'number' },
        extra_inputs: { type: 'array', items: { type: 'string' } },
        subtitles_srt: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        speed_factor: { type: 'number' },
        cwd: { type: 'string' },
      },
      required: ['input_path', 'operation'],
    },
  },
  {
    name: 'ReadDocument',
    description: 'Universally read PDF (with page range), Word (.docx), Excel/CSV (.xlsx/.csv/.ods with formulas), PowerPoint (.pptx slides + notes), EPUB/RTF/ODT, SQLite (.sqlite/.db), and ZIP/tar.gz archives cleanly offline.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        file_path: { type: 'string' },
        pages: { type: 'string', description: 'Optional PDF page range e.g. "1-3"' },
        sheet: { type: 'string', description: 'Optional Excel sheet name' },
        entry: { type: 'string', description: 'Optional archive entry path to preview' },
        extract_images: { type: 'boolean' },
        format: { type: 'string', enum: ['markdown', 'json', 'text'] },
        cwd: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_document',
    description: 'Alias of ReadDocument: universally read PDF, Word, Excel/CSV, PowerPoint, EPUB/RTF/ODT, SQLite, or ZIP/tar.gz archives.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        file_path: { type: 'string' },
        pages: { type: 'string' },
        sheet: { type: 'string' },
        entry: { type: 'string' },
        extract_images: { type: 'boolean' },
        format: { type: 'string', enum: ['markdown', 'json', 'text'] },
        cwd: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'GenerateDocument',
    description: 'Create or transform .pdf (from markdown/sections, merge, watermark, stamp page numbers), LaTeX (.tex -> .pdf), Word (.docx), multi-sheet Excel with live formulas (.xlsx), PowerPoint (.pptx), or .zip archives offline.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['pdf', 'docx', 'xlsx', 'pptx', 'zip', 'tex', 'latex', 'latex_pdf'] },
        output_path: { type: 'string' },
        title: { type: 'string' },
        markdown: { type: 'string' },
        content: { type: 'string' },
        latex: { type: 'string' },
        sections: { type: 'array', items: { type: 'object' } },
        sheets: { type: 'array', items: { type: 'object' } },
        slides: { type: 'array', items: { type: 'object' } },
        files: { type: 'array' },
        source_dir: { type: 'string' },
        merge_paths: { type: 'array', items: { type: 'string' } },
        input_path: { type: 'string' },
        watermark: { type: 'string' },
        stamp_page_numbers: { type: 'boolean' },
        spec: { type: 'object' },
        cwd: { type: 'string' },
      },
      required: ['format'],
    },
  },
  {
    name: 'generate_document',
    description: 'Alias of GenerateDocument: generate .pdf, .docx, .xlsx, .pptx, .zip, or compiled LaTeX .pdf offline.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['pdf', 'docx', 'xlsx', 'pptx', 'zip', 'tex', 'latex', 'latex_pdf'] },
        output_path: { type: 'string' },
        title: { type: 'string' },
        markdown: { type: 'string' },
        content: { type: 'string' },
        latex: { type: 'string' },
        sections: { type: 'array', items: { type: 'object' } },
        sheets: { type: 'array', items: { type: 'object' } },
        slides: { type: 'array', items: { type: 'object' } },
        files: { type: 'array' },
        source_dir: { type: 'string' },
        merge_paths: { type: 'array', items: { type: 'string' } },
        input_path: { type: 'string' },
        watermark: { type: 'string' },
        stamp_page_numbers: { type: 'boolean' },
        spec: { type: 'object' },
        cwd: { type: 'string' },
      },
      required: ['format'],
    },
  },
];

// Hunt 58 (d3): these tools READ more files than their main `path`: a zip's `files` list and `source_dir`, a PDF's
// `merge_paths`, a video's `extra_inputs`, `image_path` / `mask_path` / `audio_path`, an `.srt` path. None of them
// went through the read check, so GenerateDocument {format:'zip', files:['~/.ssh/id_rsa'], source_dir:'~/.autobot'}
// copied keys into a workspace zip that ReadDocument then previewed for the model. Every path-like argument, array
// items included, now passes the same check as Read (credential stores, sandbox denyRead / allow-lists) first.
// A folder to walk is refused when a credential store sits inside it.
const READ_PATH_KEYS = ['path', 'file_path', 'filePath', 'input_path', 'image_path', 'mask_path', 'audio_path', 'video_path',
  'reference_image', 'files', 'merge_paths', 'extra_inputs', 'inputs', 'images', 'image_paths'];

function resolveArgPath(p, cwd) {
  const s = String(p);
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return require('path').join(require('os').homedir(), s.slice(1));
  return require('path').isAbsolute(s) ? s : require('path').resolve(cwd, s);
}

function isInsideOrSame(child, dir) {
  const path = require('path');
  const rel = path.relative(dir, child);
  return rel === '' || (!!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// Hunt 61: the document and media code resolves a path against the project as written, so `~/Desktop/report.csv`
// was saved as `<project>/~/Desktop/report.csv`, ReadDocument did not find `~/x.csv` and a zip of `~/notes` came out
// empty with "ok". The home folder is expanded here, for every path argument. A nested `spec` (GenerateDocument also
// takes its fields there) is merged first: its `files` and `source_dir` used to skip the read check below.
const HOME_KEYS = [...READ_PATH_KEYS, 'source_dir', 'output_path', 'subtitles_srt'];
function normalizeArgs(raw) {
  let args = raw && typeof raw === 'object' ? { ...raw } : {};
  if (args.spec && typeof args.spec === 'object' && !Array.isArray(args.spec)) { args = { ...args.spec, ...args }; delete args.spec; }
  const { expandPath } = require('../paths');
  const one = (v) => (typeof v === 'string' && /^\s*~/.test(v) && !/[\r\n]/.test(v) ? expandPath(v) : v);
  for (const k of HOME_KEYS) {
    if (Array.isArray(args[k])) args[k] = args[k].map(one);
    else if (args[k] !== undefined) args[k] = one(args[k]);
  }
  return args;
}

/** '' when the output file may be written there (the same check as Write: sandbox policy, credential stores); else why not. */
function writeArgsProblem(args, execCtx, out = args.output_path) {
  if (typeof out !== 'string' || !out.trim()) return '';
  const cwd = String(args.cwd || (execCtx && execCtx.cwd) || process.cwd());
  let verdict;
  try { verdict = require('../sandbox').isWriteAllowed(resolveArgPath(out, cwd)); } catch (_) { verdict = { reason: 'the write check failed' }; }
  return verdict === true ? '' : `Error: ${out.slice(0, 200)} cannot be written: ${(verdict && verdict.reason) || 'refused'}.`;
}

/** '' when every file/folder the call would read may be read; else the refusal text. */
function readArgsProblem(args, execCtx) {
  if (!args || typeof args !== 'object') return '';
  const sandbox = require('../sandbox');
  const cwd = String(args.cwd || (execCtx && execCtx.cwd) || process.cwd());
  const values = [];
  for (const k of READ_PATH_KEYS) {
    const v = args[k];
    for (const item of Array.isArray(v) ? v : [v]) {
      if (typeof item === 'string' && item.trim()) values.push({ key: k, value: item });
    }
  }
  // subtitles_srt is a file path unless it is the cue text itself.
  if (typeof args.subtitles_srt === 'string' && args.subtitles_srt.trim() && !args.subtitles_srt.includes('-->') && !/[\r\n]/.test(args.subtitles_srt)) {
    values.push({ key: 'subtitles_srt', value: args.subtitles_srt });
  }
  for (const { key, value } of values) {
    let verdict;
    try { verdict = sandbox.isReadAllowed(resolveArgPath(value, cwd)); } catch (_) { verdict = { reason: 'the read check failed' }; }
    if (verdict !== true) return `Error: ${key} ${String(value).slice(0, 200)} cannot be read: ${(verdict && verdict.reason) || 'refused'}.`;
  }
  if (typeof args.source_dir === 'string' && args.source_dir.trim()) {
    const dir = resolveArgPath(args.source_dir, cwd);
    let verdict;
    try { verdict = sandbox.isReadAllowed(dir); } catch (_) { verdict = { reason: 'the read check failed' }; }
    if (verdict !== true) return `Error: source_dir ${String(args.source_dir).slice(0, 200)} cannot be read: ${(verdict && verdict.reason) || 'refused'}.`;
    try {
      const forms = (p) => [...new Set([require('path').resolve(p), sandbox.realpathOrResolved(p)])];
      const t = sandbox.credentialTargets();
      const targets = [...t.files, ...t.dirs, t.ssh].flatMap(forms).map((x) => sandbox.fold(x));
      const dirs = forms(dir).map((x) => sandbox.fold(x));
      if (targets.some((x) => dirs.some((d) => isInsideOrSame(x, d))) || sandbox.holdsCredentials(dir)) {
        return `Error: source_dir ${String(args.source_dir).slice(0, 200)} holds a credential store (keys, tokens); Akron Code will not pack it.`;
      }
    } catch (_) { return 'Error: source_dir could not be checked, so it was not read.'; }
  }
  return '';
}

const mediaDocExecutors = {
  async generate_image(args, execCtx) {
    args = normalizeArgs(args);
    const bad = readArgsProblem(args, execCtx) || writeArgsProblem(args, execCtx);
    if (bad) return bad;
    const r = await mediaGen.generateImage(args, execCtx || {});
    return JSON.stringify(r, null, 2);
  },
  async edit_image(args, execCtx) {
    args = normalizeArgs(args);
    const bad = readArgsProblem(args, execCtx) || writeArgsProblem(args, execCtx);
    if (bad) return bad;
    const r = await mediaGen.editImage(args, execCtx || {});
    return JSON.stringify(r, null, 2);
  },
  async generate_video(args, execCtx) {
    args = normalizeArgs(args);
    const bad = readArgsProblem(args, execCtx) || writeArgsProblem(args, execCtx);
    if (bad) return bad;
    const r = await mediaGen.generateVideo(args, execCtx || {});
    return JSON.stringify(r, null, 2);
  },
  async edit_video(args, execCtx) {
    args = normalizeArgs(args);
    const bad = readArgsProblem(args, execCtx) || writeArgsProblem(args, execCtx);
    if (bad) return bad;
    const r = await mediaGen.editVideo(args, execCtx || {});
    return JSON.stringify(r, null, 2);
  },
  async read_document(args, execCtx) {
    args = normalizeArgs(args);
    const fp = args.path || args.file_path;
    if (!fp) return 'Error: ReadDocument requires "path".';
    const bad = readArgsProblem(args, execCtx);
    if (bad) return bad;
    const r = await docStudio.readDocument(fp, {
      cwd: args.cwd || (execCtx && execCtx.cwd) || process.cwd(),
      pages: args.pages,
      sheet: args.sheet,
      entry: args.entry,
      extract_images: Boolean(args.extract_images),
      format: args.format,
    });
    if (args.format === 'json') return JSON.stringify(r, null, 2);
    if (args.format === 'text') return r.text || r.markdown || JSON.stringify(r, null, 2);
    return r.markdown || r.text || JSON.stringify(r, null, 2);
  },
  async generate_document(args, execCtx) {
    args = normalizeArgs(args);
    const bad = readArgsProblem(args, execCtx) || writeArgsProblem(args, execCtx, args.output_path || args.path);
    if (bad) return bad;
    const r = await docStudio.generateDocument(args, execCtx || {});
    return JSON.stringify(r, null, 2);
  },
};

const mediaDocExecutorsByTool = {
  GenerateImage: 'generate_image',
  create_image: 'generate_image',
  EditImage: 'edit_image',
  edit_image: 'edit_image',
  GenerateVideo: 'generate_video',
  generate_video: 'generate_video',
  EditVideo: 'edit_video',
  edit_video: 'edit_video',
  ReadDocument: 'read_document',
  read_document: 'read_document',
  GenerateDocument: 'generate_document',
  generate_document: 'generate_document',
};

module.exports = {
  readArgsProblem,
  mediaDocToolDefinitions,
  mediaDocExecutors,
  mediaDocExecutorsByTool,
};
