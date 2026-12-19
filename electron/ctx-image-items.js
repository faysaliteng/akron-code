'use strict';
/**
 * Right-click on an image anywhere in Akron (chat images, screenshots, the
 * Media Studio, Markdown images): Copy Image, Save Image As…, and Copy Image
 * Address for web images. Before this the menu only had text Copy (greyed
 * out) and Select All, so an image could be dragged but not copied.
 */
const { clipboard, nativeImage } = require('electron');

function imageMenuItems(wc, params) {
  if (!params || params.mediaType !== 'image' || !params.srcURL) return [];
  const src = String(params.srcURL);
  const items = [
    {
      label: 'Copy Image',
      click: () => {
        if (src.startsWith('data:')) {
          const img = nativeImage.createFromDataURL(src);
          if (!img.isEmpty()) { clipboard.writeImage(img); return; }
        }
        try { wc.copyImageAt(params.x, params.y); } catch (_) {}
      },
    },
    { label: 'Save Image As…', click: () => { try { wc.downloadURL(src); } catch (_) {} } },
  ];
  if (/^https?:/i.test(src)) items.push({ label: 'Copy Image Address', click: () => clipboard.writeText(src) });
  items.push({ type: 'separator' });
  return items;
}

module.exports = { imageMenuItems };
