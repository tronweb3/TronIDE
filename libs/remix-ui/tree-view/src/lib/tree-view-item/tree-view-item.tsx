/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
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

import React, { useState, useEffect } from 'react' // eslint-disable-line
import { TreeViewItemProps } from '../../types'

import './tree-view-item.css'

export const TreeViewItem = (props: TreeViewItemProps) => {
  const { id, children, label, labelClass, expand, iconX = 'fas fa-caret-right', iconY = 'fas fa-caret-down', icon, controlBehaviour = false, innerRef, ...otherProps } = props
  const [isExpanded, setIsExpanded] = useState(false)

  const setItemRef = (node: HTMLLIElement | null) => {
    // Keep tabindex DOM-managed after mount. React would otherwise restore a
    // hard-coded -1 whenever expansion state rerenders this item, erasing the
    // active roving tab stop set by keyboard navigation.
    if (node && !node.hasAttribute('tabindex')) node.tabIndex = -1
    if (typeof innerRef === 'function') innerRef(node)
    else if (innerRef) innerRef.current = node
  }

  useEffect(() => {
    setIsExpanded(expand)
  }, [expand])

  const visibleTreeItems = (item: HTMLElement) => {
    const tree = item.closest('[role="tree"]')
    return tree
      ? Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]')).filter((candidate) => candidate.getClientRects().length > 0)
      : []
  }

  const focusTreeItem = (item: HTMLElement, next: HTMLElement) => {
    const tree = item.closest('[role="tree"]')
    if (tree) tree.querySelectorAll<HTMLElement>('[role="treeitem"]').forEach((candidate) => { candidate.tabIndex = -1 })
    next.tabIndex = 0
    next.focus()
  }

  const activate = (item: HTMLElement) => {
    const row = item.querySelector<HTMLElement>(':scope > div')
    const labelTarget = row && row.querySelector<HTMLElement>(':scope > span > *')
    ;(labelTarget || row)?.click()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLLIElement>) => {
    // Let nested buttons, inputs and the File Explorer's contenteditable
    // rename/create field own their keystrokes. Tree navigation applies only
    // while the treeitem row itself holds focus.
    if (event.target !== event.currentTarget) return
    const item = event.currentTarget
    const items = visibleTreeItems(item)
    const index = items.indexOf(item)
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      activate(item)
    } else if (event.key === 'ArrowDown' && index < items.length - 1) {
      event.preventDefault()
      focusTreeItem(item, items[index + 1])
    } else if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault()
      focusTreeItem(item, items[index - 1])
    } else if (event.key === 'Home' && items.length) {
      event.preventDefault()
      focusTreeItem(item, items[0])
    } else if (event.key === 'End' && items.length) {
      event.preventDefault()
      focusTreeItem(item, items[items.length - 1])
    } else if (event.key === 'ArrowRight' && children) {
      event.preventDefault()
      if (!isExpanded) activate(item)
      else {
        const child = item.querySelector<HTMLElement>(':scope > ul [role="treeitem"]')
        if (child) focusTreeItem(item, child)
      }
    } else if (event.key === 'ArrowLeft') {
      const parent = item.parentElement?.closest<HTMLElement>('li[role="treeitem"]')
      if (children && isExpanded) {
        event.preventDefault()
        activate(item)
      } else if (parent) {
        event.preventDefault()
        focusTreeItem(item, parent)
      }
    }
  }

  const onFocus = (event: React.FocusEvent<HTMLLIElement>) => {
    if (event.target !== event.currentTarget) return
    const tree = event.currentTarget.closest('[role="tree"]')
    if (tree) tree.querySelectorAll<HTMLElement>('[role="treeitem"]').forEach((candidate) => { candidate.tabIndex = candidate === event.currentTarget ? 0 : -1 })
  }

  return (
    <li
      ref={setItemRef}
      key={`treeViewLi${id}`}
      data-id={`treeViewLi${id}`}
      className='li_tv'
      role='treeitem'
      aria-expanded={children ? isExpanded : undefined}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      {...otherProps}
    >
      <div key={`treeViewDiv${id}`} data-id={`treeViewDiv${id}`} className={`d-flex flex-row align-items-center ${labelClass} py-1`} onClick={() => !controlBehaviour && setIsExpanded(!isExpanded)}>
        { children ? <div className={isExpanded ? `px-1 ${iconY} caret caret_tv` : `px-1 ${iconX} caret caret_tv`} style={{ visibility: children ? 'visible' : 'hidden' }}></div> : icon ? <div className={`pr-3 pl-1 ${icon} caret caret_tv`}></div> : null }
        <span className='w-100 pl-1'>
          { label }
        </span>
      </div>
      { isExpanded ? children : null }
    </li>
  )
}

export default TreeViewItem
