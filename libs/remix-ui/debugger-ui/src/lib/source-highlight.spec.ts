import { highlightMatchingSource } from './source-highlight'

describe('source-map/editor consistency', () => {
  const position = { start: { line: 8, column: 0 }, end: { line: 12, column: 1 } }
  it('highlights only the exact source that was compiled, including unsaved changes', async () => {
    const api: any = { getFile: jest.fn(async () => '// added line\ncontract C {}'), highlight: jest.fn() }
    expect(await highlightMatchingSource(api, 'C.sol', 'contract C {}', position, () => true)).toBe(false)
    expect(api.highlight).not.toHaveBeenCalled()
    api.getFile.mockResolvedValue('contract C {}')
    expect(await highlightMatchingSource(api, 'C.sol', 'contract C {}', position, () => true)).toBe(true)
    expect(api.highlight).toHaveBeenCalledWith(position, 'C.sol')
  })
  it('does not restore highlights after an asynchronous read outlives the session', async () => {
    let current = true
    const api: any = { getFile: jest.fn(async () => { current = false; return 'old source' }), highlight: jest.fn() }
    expect(await highlightMatchingSource(api, 'C.sol', 'old source', position, () => current)).toBe(false)
    expect(api.highlight).not.toHaveBeenCalled()
  })
})
