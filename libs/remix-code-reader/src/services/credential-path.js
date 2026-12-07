/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

// Shared by source hand-off and AI reads. Source names such as Secret.sol and
// wallet.js are not credentials; credential containers stay excluded.
// Source/test filenames are not credential containers. Check the terminal
// language extension, so wallet.spec.ts and Wallet.t.sol remain ordinary code.
const SOURCE_EXTENSION = /\.(?:sol|js|ts|jsx|tsx|mjs|cjs|html|css|scss|sass|less|py|rs|vy|yul|md|mdx|vue|svelte|go|c|h|cc|cpp|hpp|kts?|cs|java|sh|bash|zsh)$/i
const ALWAYS_PRIVATE = /(?:^|\/)(?:\.env(?:\..*)?|\.secrets?(?:\..*)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519)(?:\..*)?|.*\.(?:key|pem|p12|pfx|jks|keystore))$/i
const CREDENTIAL_BASENAME = /(?:^|\/)(?:credentials?|secrets?|seed|mnemonic|keystore|wallet|private(?:[_-]?key)?)(?:\.[^/]*)?$/i
const DOCUMENT_OR_SCRIPT = /\.(?:md|mdx|sh|bash|zsh)$/i
export const isCredentialPath = path => {
  const normalized = String(path || '').replace(/\\/g, '/')
  // Extending support for Wallet components/docs must not make seed.md or
  // credentials.sh public. Wallet source names remain usable; their contents
  // still pass the shared literal/standalone-phrase check before any export.
  const privateDocument = DOCUMENT_OR_SCRIPT.test(normalized) && !/(?:^|\/)wallet\./i.test(normalized)
  return ALWAYS_PRIVATE.test(normalized) || (CREDENTIAL_BASENAME.test(normalized) && (privateDocument || !SOURCE_EXTENSION.test(normalized) || /\.(?:json|txt|dat|bak|yaml|yml|bin|key|pem|p12|pfx|jks|keystore)(?:\.|$)/i.test(normalized)))
}
