/*
 * Copyright 2022 [TronIDE]
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { I18nText, useLocale } from '../../../../../remix-ui/i18n/react'
import { t } from '../../../../../remix-ui/i18n/runtime'
import React, { createContext, memo, useContext, useEffect, useRef, useState } from 'react'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import MemoizedReactMarkdown from '../../Chat/MemoizedReactMarkdown'
import remarkGfm from 'remark-gfm'
// import ReactMarkdown from "react-markdown";
import hljsDefineSolidity from 'highlightjs-solidity'
import 'highlight.js/styles/paraiso-light.css'
import './index.scss'

// The full highlight.js entrypoint registers every supported language and
// previously added ~1.5 MB of source to main.js. AI answers only need the
// common code-fence languages below; unknown labels still render safely as
// plain code through react-markdown.
hljsDefineSolidity(hljs)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('css', css)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('python', python)

const CodeHighlight = ({
  text, index, loadingCompleted, isLastChat
}) => {
  const containerRef = useRef(null)

  useEffect(() => {
    if (!isLastChat || !containerRef.current) return
    // Highlight only this answer. highlightAll() walked every historical
    // chat message on each streaming update, making the cost grow with the
    // entire conversation.
    containerRef.current.querySelectorAll('pre code').forEach((block) => {
      delete block.dataset.highlighted
      hljs.highlightElement(block)
    })
  }, [isLastChat, loadingCompleted, text])

  return (
    <div ref={containerRef} id={`${index}-code-highlight-wrap`} className={`code-highlight-wrap ${index}-code-highlight-wrap`}>
      <MemoizedReactMarkdown remarkPlugins={[remarkGfm]} components={{ table: MarkdownTable, a: MarkdownLink, img: MarkdownImage, pre: MarkdownCodeBlock }} children={text} />
    </div>
  )
}

function MarkdownTable ({ children }) {
  useLocale()
  return <div className="ai-markdown-table" role="region" aria-label={t('AI response table')} tabIndex={0}><table>{children}</table></div>
}

const MarkdownLinkContext = createContext(false)

function MarkdownLink ({ href, children, title }) {
  useLocale()
  if (!href) return <MarkdownLinkContext.Provider value={true}><span>{children}</span></MarkdownLinkContext.Provider>
  let external = false
  try {
    const base = typeof window === 'undefined' ? 'https://tronide.io/' : window.location.href
    const url = new URL(href, base)
    external = /^https?:$/.test(url.protocol) && url.origin !== new URL(base).origin
  } catch (_) { /* The Markdown parser already removes unsafe protocols. */ }
  return <MarkdownLinkContext.Provider value={true}><a href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined} title={title || (external ? t('Open in a new tab') : undefined)}>{children}</a></MarkdownLinkContext.Provider>
}

function MarkdownImage ({ src, alt, title }) {
  useLocale()
  const insideLink = useContext(MarkdownLinkContext)
  const description = alt || title || t('Image')
  // A linked badge must keep its enclosing destination, not introduce a
  // nested link that silently changes the click target to the image URL.
  if (insideLink) return description
  // Model output is untrusted. Even a harmless-looking image can send source
  // text in its URL to another service before the user clicks anything.
  // Keep it explicit, and do not turn image-only schemes into links.
  let href
  try {
    const base = typeof window === 'undefined' ? 'https://tronide.io/' : window.location.href
    if (src && /^https?:$/.test(new URL(src, base).protocol)) href = src
  } catch (_) { /* Invalid image addresses remain descriptive text. */ }
  return <MarkdownLink href={href} title={title}>{description}</MarkdownLink>
}

function MarkdownCodeBlock ({ children }) {
  useLocale()
  const preRef = useRef(null)
  const copyRequest = useRef(0)
  const [copyStatus, setCopyStatus] = useState('')
  useEffect(() => {
    setCopyStatus('')
    copyRequest.current++
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Mutable request counter, not a DOM ref: cleanup must invalidate pending copies.
    return () => { copyRequest.current++ }
  }, [children])
  const copy = async () => {
    const request = ++copyRequest.current
    try {
      await navigator.clipboard.writeText(preRef.current.textContent)
      if (request === copyRequest.current) setCopyStatus('Copied')
    } catch (_) {
      if (request === copyRequest.current) setCopyStatus('Copy failed — select the code to copy it.')
    }
  }
  return <div className="ai-code-block">
    <div className="ai-code-actions"><button type="button" className="btn btn-sm btn-secondary" aria-label={t('Copy code')} onClick={copy}><I18nText message={'Copy code'} /></button><span role="status" aria-live="polite">{copyStatus && <I18nText message={copyStatus} />}</span></div>
    <pre ref={preRef}>{children}</pre>
  </div>
}

export default memo(CodeHighlight)
