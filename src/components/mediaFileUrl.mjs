// Build a correct file:// URL from an absolute path in the renderer.
// encodeURI leaves '#' and '?' alone (they cut the path off) and breaks Windows drive paths.
export function pathToFileUrl(p) {
  let s = String(p || '');
  if (!s) return '';
  if (/^file:\/\//i.test(s)) return s;
  s = s.replace(/\\/g, '/');
  if (/^\/\//.test(s)) { // UNC: //host/share/x
    const parts = s.slice(2).split('/');
    const host = parts.shift();
    return 'file://' + host + '/' + parts.map(encodeURIComponent).join('/');
  }
  if (/^[A-Za-z]:/.test(s)) s = '/' + s;
  const segs = s.split('/').map((seg, i) => (i === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)));
  return 'file://' + segs.join('/');
}
