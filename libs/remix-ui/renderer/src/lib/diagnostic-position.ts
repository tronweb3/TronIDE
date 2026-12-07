// Solidity diagnostics use one-based UTF-8 byte columns. Ace uses UTF-16
// offsets; keep the original byte column until the referenced session is open.
export function diagnosticPosition (message: string) {
  const location = message.match(/^(.*?):(\d+):(?:(\d+):)?/)
  if (location) {
    return {
      errFile: location[1].trim(),
      errLine: Number(location[2]) - 1,
      errCol: location[3] ? Number(location[3]) : -1
    }
  }
  const file = message.match(/^(https:.*?|http:.*?|.*?):/)
  return { errFile: file ? file[1].trim() : message.trim(), errLine: -1, errCol: -1 }
}

export function diagnosticEditorColumn (source: string | undefined, row: number, byteColumn: number) {
  if (typeof source !== 'string' || row < 0 || byteColumn < 1) return byteColumn
  const line = source.split(/\r\n|\r|\n/)[row]
  if (line === undefined) return byteColumn
  let bytes = 0
  let column = 0
  for (const point of line) {
    const size = new TextEncoder().encode(point).length
    if (bytes + size > byteColumn - 1) break
    bytes += size
    column += point.length
  }
  return column + 1
}
