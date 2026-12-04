'use strict';
// CVE-2026-93687: bound recursive glob/AST processing, not just input length.
const MAX_DEPTH = 128;
const assertDepth = (depth) => {
  if (depth > MAX_DEPTH) throw new RangeError(`Nesting limit (${MAX_DEPTH}) exceeded`);
};
module.exports = { MAX_DEPTH, assertDepth };
