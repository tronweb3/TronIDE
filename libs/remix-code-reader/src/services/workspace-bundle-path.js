/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

export const MAX_WORKSPACE_BUNDLE_PATH_CHARS = 300

// Keep filenames byte-for-byte, including Unicode and spaces. A bundle path
// must already be relative/canonical; never turn an unsafe path into a new name.
// eslint-disable-next-line no-control-regex -- Paths cannot contain control characters or portable filesystem separators.
const UNSAFE_PATH_CHAR = /[\u0000-\u001f\u007f-\u009f\\:*?"<>|]/
export const isSafeWorkspaceRelativePath = path => typeof path === 'string' && path.length > 0 && path.length <= MAX_WORKSPACE_BUNDLE_PATH_CHARS && !UNSAFE_PATH_CHAR.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..' && part !== '__proto__')
