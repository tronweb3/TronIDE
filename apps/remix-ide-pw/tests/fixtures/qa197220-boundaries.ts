// Synthetic privacy markers only; never real credentials or signing fixtures.
export const publicExpressionFiles = {
  'expressions.js': 'privateKey = new Uint8Array(32)\npassword = !enabled\n// QA_PUBLIC_EXPRESSIONS',
  'Xor.sol': 'contract Xor { uint secret; function set(uint a, uint b) public { secret = a ^ b; } }',
  'expressions.py': 'password = args.password or prompt()\nsecret = salt + pepper\napi_key = f"{a}-{b}"\nsecret = {}',
  'client.ts': "class Client {\n  apiKey = config.apiKey ?? ''\n}"
}
export const privateFallbackFiles = {
  'regex-fallback.js': String.raw`const path = s.replace(/^\/*/, '');` + "\nconst apiKey = process.env.KEY || 'synthetic-slash-fallback';\n/** documentation */",
  'glob-fallback.md': "Sources: contracts/*.sol\napiKey: process.env.KEY ?? 'synthetic-glob-fallback'\n/** documentation */",
  'comment-fallback.js': "privateKey:\n// TODO: remove, later\nprocess.env.PK || 'synthetic-comment-fallback'",
  'chain-fallback.ts': "apiKey = process.env.KEY\n ?.trim() || 'synthetic-chain-fallback'",
  'typed-field.ts': "const privateKey: string = 'synthetic-typed-private';",
  'environment-default.py': "PRIVATE_KEY = os.getenv('PK', 'synthetic-python-default')",
  'environment-or.py': "PRIVATE_KEY = os.environ.get('PK') or 'synthetic-python-fallback'",
  'url-fallback.txt': "See https://example.invalid/path apiKey: process.env.KEY || 'synthetic-url-fallback'"
}

export const privateUnquotedFiles = {
  'settings.ini': '[db]\npassword = QaMarker2026!',
  'setup.cfg': 'api_key = qa-marker-0123456789abcdef',
  'app.conf': 'apiKey = QaMarker$2026+/#=',
  'readme-unquoted.md': 'PASSWORD=QaMarker2026!',
  'notes-unquoted.txt': 'password = QaMarker2026!',
  'deploy.env.txt': 'ETHERSCAN_API_KEY=' + 'Q'.repeat(34)
}
