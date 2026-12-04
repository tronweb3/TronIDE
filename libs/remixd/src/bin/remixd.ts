#!/usr/bin/env node

/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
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

import WebSocket from '../websocket'
import * as servicesList from '../serviceList'
import * as WS from 'ws' // eslint-disable-line
import { absolutePath } from '../utils'
import { allowedRemixdOrigin } from '../allowed-origin'
import { stopFileWrites } from '../services/remixdClient'
import * as fs from 'fs-extra'
import * as program from 'commander'

function reportHelperVersion () {
  const pjson = require('../../package.json')
  console.log('\x1b[32m%s\x1b[0m', `[INFO] TronIDE authenticated RemixD helper ${pjson.version}${pjson.tronideBuild ? ' (' + pjson.tronideBuild + ')' : ' (source checkout)'}`)
  console.log('[INFO] Use the helper included with your TronIDE release; do not replace it with the upstream remixd package.')
}

const services = {
  git: (readOnly: boolean) => new servicesList.GitClient(readOnly),
  hardhat: (readOnly: boolean) => new servicesList.HardhatClient(readOnly),
  slither: (readOnly: boolean) => new servicesList.SlitherClient(readOnly),
  folder: (readOnly: boolean) => new servicesList.Sharedfolder(readOnly)
}

// Similar object is also defined in websocket.ts
const ports = {
  git: 65521,
  hardhat: 65522,
  slither: 65523,
  folder: 65520
}

const killCallBack: Array<Function> = []
function startService<S extends 'git' | 'hardhat' | 'slither' | 'folder'> (service: S, callback: (ws: WS, sharedFolderClient: servicesList.Sharedfolder, error?:Error) => void) {
  const socket = new WebSocket(ports[service], { remixIdeUrl: program.remixIde }, () => services[service](program.readOnly || false))
  socket.start(callback)
  killCallBack.push(socket.close.bind(socket))
}

function errorHandler (error: any, service: string) {
  const port = ports[service]
  if (error.code && error.code === 'EADDRINUSE') {
    console.log('\x1b[31m%s\x1b[0m', `[ERR] There is already a client running on port ${port}!`)
  } else {
    console.log('\x1b[31m%s\x1b[0m', '[ERR]', error)
  }
}

(async () => {
  const { version } = require('../../package.json')
  program.version(version, '-v, --version')

  program
    .usage('-s <shared folder> -u <allowed IDE URL>')
    .description('Provide a two-way connection between the local computer and Remix IDE')
    .option('-u, --remix-ide <url>', 'Required HTTP(S) IDE URL allowed to connect to this WebSocket connection')
    .option('-s, --shared-folder <path>', 'Folder to share with Remix IDE')
    .option('-r, --read-only', 'Treat shared folder as read-only (experimental)')
    .on('--help', function () {
      console.log('\nExample:\n\n    remixd -s ./ -u http://localhost:8080')
    }).parse(process.argv)
  // eslint-disable-next-line

  // Validate before filesystem probes, listeners or any optional network I/O.
  // A public gateway allowlist is not authorization to expose local files.
  try {
    program.remixIde = allowedRemixdOrigin(program.remixIde)
  } catch (error) {
    console.error('[ERR] ' + error.message + ' Supply -u <allowed IDE URL>.')
    process.exitCode = 1
    return
  }

  // This fork's session-token protocol is not compatible with upstream npm
  // remixd. Comparing their unrelated versions suggests a breaking "upgrade".
  reportHelperVersion()

  console.log('\x1b[33m%s\x1b[0m', '[WARN] You may now only use IDE at ' + program.remixIde + ' to connect to that instance')

  if (program.sharedFolder) {
    console.log('\x1b[33m%s\x1b[0m', '[WARN] Any application that runs on your computer can potentially read from and write to all files in the directory.')
    console.log('\x1b[33m%s\x1b[0m', '[WARN] Symbolic links are not forwarded to Remix IDE\n')
    try {
      startService('folder', (ws: WS, sharedFolderClient: servicesList.Sharedfolder, error: any) => {
        if (error) {
          errorHandler(error, 'folder')
          return false
        }
        sharedFolderClient.setWebSocket(ws)
        sharedFolderClient.setupNotifications(program.sharedFolder)
        sharedFolderClient.sharedFolder(program.sharedFolder)
      })
      startService('slither', (ws: WS, sharedFolderClient: servicesList.Sharedfolder) => {
        sharedFolderClient.setWebSocket(ws)
        sharedFolderClient.sharedFolder(program.sharedFolder)
      })
      // Run hardhat service if a hardhat project is shared as folder
      const hardhatConfigFilePath = absolutePath('./', program.sharedFolder) + '/hardhat.config.js'
      const isHardhatProject = fs.existsSync(hardhatConfigFilePath)
      if (isHardhatProject) {
        startService('hardhat', (ws: WS, sharedFolderClient: servicesList.Sharedfolder, error: Error) => {
          if (error) {
            errorHandler(error, 'hardhat')
            return false
          }
          sharedFolderClient.setWebSocket(ws)
          sharedFolderClient.sharedFolder(program.sharedFolder)
        })
      }
      /*
      startService('git', (ws: WS, sharedFolderClient: servicesList.Sharedfolder) => {
        sharedFolderClient.setWebSocket(ws)
        sharedFolderClient.sharedFolder(program.sharedFolder)
      })
      */
    } catch (error) {
      throw new Error(error)
    }
  } else {
    console.log('\x1b[31m%s\x1b[0m', '[ERR] No valid shared folder provided.')
  }

  let stopping = false
  let closed = false
  function closeServices () {
    if (closed) return
    closed = true
    for (const callback of killCallBack) {
      try { callback() } catch (error) { console.error(error) }
    }
  }
  async function kill () {
    if (stopping) {
      console.log('[INFO] Still draining accepted file saves. Keep the IDE open; do not close unsaved editor tabs. A forced kill may leave queued edits unsaved.')
      return
    }
    stopping = true
    console.log('[INFO] Stopping: draining accepted file saves before exit. Keep the IDE open until this completes.')
    // Stop accepting new saves, but do not truncate an accepted queued write
    // by exiting before it settles. Repeated signals do not force an exit.
    await stopFileWrites()
    closeServices()
    process.exit(0)
  }
  process.on('SIGINT', kill)
  process.on('SIGTERM', kill)
  process.on('SIGHUP', kill)
  process.on('exit', closeServices)
})()
