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

import React, { useEffect, useRef } from 'react' // eslint-disable-line
import { TreeViewProps } from '../types'

import './remix-ui-tree-view.css'

export const TreeView = (props: TreeViewProps) => {
  const { children, id, ...otherProps } = props
  const treeRef = useRef<HTMLUListElement>(null)
  // Existing callers omit an id for several top-level trees and use generated
  // ids only for nested lists. Treat an omitted id as a root as well so a
  // standalone analyzer/compiler tree never exposes an orphan ARIA group.
  const isRootTree = !id || id === 'treeView'

  useEffect(() => {
    if (!isRootTree || !treeRef.current) return
    const items = Array.from(treeRef.current.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    if (items.length && !items.some((item) => item.tabIndex === 0)) items[0].tabIndex = 0
  }, [children, isRootTree])

  return (
    <ul ref={treeRef} role={isRootTree ? 'tree' : 'group'} data-id={`treeViewUl${id}`} className="ul_tv ml-0 px-2" { ...otherProps }>
      { children }
    </ul>
  )
}

export default TreeView
