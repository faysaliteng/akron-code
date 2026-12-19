'use strict';
// Charts and diagrams appear in the chat itself, as in the Claude app (item 15).
// The chat draws a ```mermaid block as the diagram and a ```svg block as the
// image (src/utils/diagramBlocks.js); asked for "a chart" or "a flowchart", an
// agent used to write an HTML page and open it in the browser pane instead.
const RULE = [
  'To show a diagram or chart in the chat, put it in your reply: a ```mermaid block for flowcharts, sequences, timelines and the like, or a ```svg block (a complete <svg> with a viewBox, labelled axes and values) for charts. The chat draws both inline.',
  'Write a file (HTML page, image, document) only when the user asks for a file or for something to keep.',
].join('\n');
function block() { return `<inline_visuals>\n${RULE}\n</inline_visuals>`; }
module.exports = { RULE, block };
