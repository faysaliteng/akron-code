'use strict';

// Letters that Unicode decomposition does not reduce to plain a-z.
const SPECIAL = {
  'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'đ': 'd', 'ð': 'd',
  'þ': 'th', 'ł': 'l', 'ħ': 'h', 'ı': 'i', 'ŋ': 'ng', 'ĸ': 'k', 'ſ': 's',
};

const MAX_LENGTH = 60;

function slugify(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .toLowerCase()
    .replace(/[ßøæœđðþłħıŋĸſ]/g, (ch) => SPECIAL[ch])
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')   // drop combining accents
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, '');
}

module.exports = slugify;
module.exports.slugify = slugify;
