import type { IDebuggerApi, LineColumnLocation } from './idebugger-api'

// Never apply an old source map to a newer editor buffer. getFile includes the
// unsaved active buffer; it must not be replaced with a filesystem-only read.
export async function highlightMatchingSource (
  api: IDebuggerApi, path: string, compiledSource: string,
  location: LineColumnLocation, isCurrent: () => boolean
): Promise<boolean> {
  const current = await api.getFile(path)
  if (!isCurrent()) return false
  if (typeof compiledSource !== 'string' || current !== compiledSource) return false
  await api.highlight(location, path)
  return true
}
