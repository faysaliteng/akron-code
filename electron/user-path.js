'use strict';
// An app from the Dock or the Start menu knows only the folders of the system. The ones where a terminal of the user looks for programs are added behind them, a moment after the start,
// so that a CLI which npm, a Node manager or its maker's own installer put in place is found.
module.exports = { soon(ms = 1500) { const t = setTimeout(() => { try { require('../swoopdive/src/user-path').freshPath().catch(() => {}); } catch (_) { /* the list of the system stays */ } }, ms); if (t.unref) t.unref(); return t; } };
