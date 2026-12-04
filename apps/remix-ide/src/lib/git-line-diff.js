'use strict'

// Bounded line diff: trim equal edges before allocating the LCS table.
// No HTML, network request or extra dependency is involved in code review.
function lineDiff (before, after) {
  if (before === after) return { lines: [], limited: false }
  const a = before ? before.split('\n') : []
  const b = after ? after.split('\n') : []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const left = a.slice(start, endA)
  const right = b.slice(start, endB)
  if (left.length * right.length > 1000000 || left.length + right.length > 20000) return { lines: [], limited: true }
  const dp = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1))
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  }
  const lines = a.slice(Math.max(0, start - 3), start).map(text => ' ' + text)
  let i = 0
  let j = 0
  while ((i < left.length || j < right.length) && lines.length < 500) {
    if (i < left.length && j < right.length && left[i] === right[j]) { lines.push(' ' + left[i++]); j++ } else if (i < left.length && (j === right.length || dp[i + 1][j] >= dp[i][j + 1])) lines.push('-' + left[i++])
    else lines.push('+' + right[j++])
  }
  const limited = i < left.length || j < right.length
  if (!limited) lines.push(...a.slice(endA, endA + 3).map(text => ' ' + text))
  return { lines, limited }
}

module.exports = { lineDiff }
