/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Styles stay inline to preserve the current loading behavior. Minify them
// before css-loader embeds them in JavaScript, rather than raising bundle limits.
module.exports = {
  plugins: process.env.NODE_ENV === 'production' ? [require('cssnano')({ preset: 'default' })] : []
}
