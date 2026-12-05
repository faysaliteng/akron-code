'use strict';
const { paginate } = require('./paginate');
const { pageWindow } = require('./pager');

// What the article list page renders: one page of articles plus the pager.
function articlePage(articles, page, size) {
  const result = paginate(articles, page, size);
  return { ...result, pager: pageWindow(result.page, result.totalPages) };
}

module.exports = { paginate, pageWindow, articlePage };
