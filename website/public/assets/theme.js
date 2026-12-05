/* Applies a saved light/dark choice before first paint (loaded in <head>, not deferred). */
try { var t = localStorage.getItem('akron-theme'); if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); } catch (e) { /* storage blocked */ }
