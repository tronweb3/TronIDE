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

import { workspaceExportUiMessage, workspaceDownloadName } from '../../../lib/workspace-export-notes'
import * as packageJson from '../../../../../../package.json'
import { ViewPlugin } from '@remixproject/engine-web'
import { LEGACY_MIGRATION_ALREADY_CURRENT, LEGACY_MIGRATION_FINGERPRINT_KEY, migrateToWorkspace } from '../../../migrateFileSystem'
import { CompilerImports } from '@remix-project/core-plugin'
import { execution } from '@remix-project/remix-lib'
import JSZip from 'jszip'
import { connectWithGithubOAuth } from '../../../lib/github-oauth'
import * as githubAuth from '../../../lib/github-auth'
import { getGithubInstallations, githubRepositoryRequest, openGithubAppInstallation, revokeSession } from '../../../lib/github-bff'
import { disconnectGithub } from '../../../lib/github-connection'
import { RELEASE_NOTES_URL } from '../../../lib/release-notes-link'
import { getNileEnvironmentReadinessIssue, HOME_AI_TASK_ENTRIES } from '@remix-code-reader/ai-task-entries'
import { HomeActionGate } from './home-action-gate'

const { html: yo, i18nText, bindAttribute } = require('../../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../../libs/remix-ui/helper-tooltip')
const { t, uiMessage } = require('../../../../../../libs/remix-ui/i18n/runtime')
const { uiError, uiErrorMessage, joinUiMessages } = require('../../../../../../libs/remix-ui/i18n/messages')
const { notificationFields, homeActionErrorMessage, projectImportMessage } = require('../../../lib/home-notification')
const { githubResponseError } = require('../../../lib/github-overload')
const loadGithubFileTools = () => import(/* webpackChunkName: "github-file-tools" */ '../../../lib/github-file-url')
const csjs = require('csjs-inject')
const renderGithubSafetyHint = require('./github-safety-hint')
const workspaceBundleError = require('./workspace-bundle-error')
const { importFailureMessage } = require('../../../lib/workspace-storage/workspace-operation-journal')
const { projectCompilerContext } = require('./project-compiler-context')
const { recoveryReviewEntries, acknowledgeRecoveryReview } = require('./workspace-recovery-review')
const globalRegistry = require('../../../global/registry')
const modalDialogCustom = require('../modal-dialog-custom')
const modalDialog = require('../modaldialog')
const tooltip = require('../tooltip')
const GistHandler = require('../../../lib/gist-handler')
const { decodeBase64Utf8, encodeBase64Utf8 } = require('../../../lib/url-base64')
const { workspaceBackupName, populateWorkspaceBackup, addWorkspaceBackupFile } = require('../../../lib/workspace-backup-name')
const _paq = window._paq = window._paq || []
const walletProviderAdapter = execution.walletProviderAdapter
const getInjectedWallet = () => walletProviderAdapter.getInjectedWalletProvider(window)

const saveBlobAs = (blob, name) => {
  const node = document.createElement('a')
  node.download = name
  node.rel = 'noopener'
  node.href = URL.createObjectURL(blob)
  setTimeout(() => URL.revokeObjectURL(node.href), 4E4)
  setTimeout(() => {
    try {
      node.dispatchEvent(new MouseEvent('click'))
    } catch (e) {
      const evt = document.createEvent('MouseEvents')
      evt.initMouseEvent('click', true, true, window, 0, 0, 0, 80, 20, false, false, false, false, 0, null)
      node.dispatchEvent(evt)
    }
  }, 0)
}

const css = csjs`
  .text {
    cursor: pointer;
    font-weight: normal;
    max-width: 300px;
    user-select: none;
  }
  .text:hover {
    cursor: pointer;
    text-decoration: underline;
  }
  .homeContainer {
    --home-bg: #F7F5F5;
    --home-surface: #FFFFFF;
    --home-surface-2: #FBF5F5;
    --home-hero-start: #FFF6F5;
    --home-hero-end: #FCE7E7;
    --home-border: #E2DCDC;
    --home-border-strong: #E8C9C9;
    --home-text: #221B1B;
    --home-muted: #675B5B;
    --home-subtle: #6D6262;
    --home-success: #18712D;
    --home-accent: #C8302D;
    --home-accent-hover: #8E1B19;
    --home-accent-soft: #F7DDDD;
    --home-shadow: rgba(46, 30, 30, .08);
    user-select: none;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-y: hidden;
    background: var(--home-bg);
  }
  .homeContainerDark {
    --home-bg: #171821;
    --home-surface: #202231;
    --home-surface-2: #252739;
    --home-hero-start: #2C1D28;
    --home-hero-end: #211B27;
    --home-border: #383B51;
    --home-border-strong: #663340;
    --home-text: #F1EDF2;
    --home-muted: #B8B1C4;
    --home-subtle: #8F879D;
    --home-success: #58C77A;
    --home-accent: #FF5A62;
    --home-accent-hover: #FF747B;
    --home-accent-soft: #3A2632;
    --home-shadow: rgba(0, 0, 0, .36);
  }
  .mainContent {
    overflow-y: auto;
    flex-grow: 3;
    min-height: 0;
    height: 100%;
    background: var(--home-bg);
    color: var(--home-text);
  }
  .remix220Shell {
    min-height: 100%;
    display: grid;
    grid-template-rows: 1fr auto;
    background: var(--home-bg);
    color: var(--home-text);
  }
  .remix220Content {
    padding: 10px 12px 12px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    align-items: start;
  }
  .remix220Main {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .remix220RightRail {
    position: sticky;
    top: 58px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .homeWrap {
    max-width: 1180px;
    margin: 0 auto;
    padding: 26px 28px 34px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .image {
    height: 1em;
    width: 1em;
    text-align: center;
  }
  .envLogo {
    height: 16px;
  }
  .cursorStyle {
    cursor: pointer;
  }
  .envButton {
    width: 120px;
    height: 70px;
  }
  .migrationBtn {
    width: 100px;
  }
  .textDangerAlert a:hover{
    color: #FF5858;
  }
  .textDanger {
    color: #FF5858;
  }
  .heroPanel {
    position: relative;
    background: linear-gradient(135deg, var(--home-hero-start), var(--home-hero-end));
    border: 1px solid var(--home-border-strong);
    color: var(--home-text);
    padding: 18px 22px 16px;
    overflow: hidden;
    border-radius: 0;
  }
  .heroPanel::before {
    content: '';
    position: absolute;
    width: 320px;
    height: 320px;
    right: -100px;
    top: -140px;
    background: radial-gradient(circle, color-mix(in srgb, var(--home-accent) 18%, transparent), transparent 70%);
    pointer-events: none;
  }
  .heroPanel::after {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 4px;
    background: var(--home-accent);
  }
  .heroEyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    line-height: 1;
    letter-spacing: 2px;
    text-transform: uppercase;
    color: var(--home-accent);
    font-weight: 700;
    margin-bottom: 14px;
  }
  .heroNotesLink {
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .heroNotesLink:hover, .heroNotesLink:focus-visible {
    opacity: 1;
  }
  .heroLogo {
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
    display: block;
    object-fit: contain;
    object-position: center;
    transform: translateY(2px);
  }
  .homeContainerDark .heroLogo {
    transform: none;
  }
  .heroEyebrowSquare {
    width: 8px;
    height: 8px;
    background: var(--home-accent);
    display: inline-block;
  }
  .heroTitle {
    position: relative;
    z-index: 1;
    font-size: 24px;
    margin: 0 0 6px;
    letter-spacing: -.4px;
    color: var(--home-text);
    font-weight: 700;
  }
  .heroSubtitle {
    position: relative;
    z-index: 1;
    margin: 0 0 14px;
    color: var(--home-muted);
    font-size: 13px;
    max-width: 760px;
    line-height: 1.45;
  }
  .kbdKey {
    background: var(--home-surface-2);
    border: 1px solid var(--home-border);
    border-bottom-width: 2px;
    padding: 1px 6px;
    font-family: Consolas, monospace;
    font-size: 11px;
    color: var(--home-text);
  }
  .heroMeta {
    position: relative;
    z-index: 1;
    margin-top: 14px;
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    font-size: 12px;
    color: var(--home-muted);
  }
  .heroMetaItem {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .heroMetaDot {
    width: 6px;
    height: 6px;
    background: var(--home-accent);
    box-shadow: 0 0 0 3px var(--home-accent-soft);
  }
  .quickStartGrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    gap: 12px;
  }
  .primaryActionsPanel {
    background: transparent;
    border: 0;
    box-shadow: none;
    padding: 0;
  }
  .primaryActionsPanel .panelHead {
    border-bottom: 0;
    padding-bottom: 0;
  }
  .primaryActionsGrid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .primaryActionsGrid .quickStartCard {
    min-height: 104px;
  }
  .quickStartCard {
    min-height: 118px;
    text-align: left;
    border: 1px solid var(--home-border);
    background: var(--home-surface);
    color: var(--home-text);
    padding: 12px 12px;
    cursor: pointer;
    transition: border-color .15s ease, box-shadow .15s ease;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-radius: 0;
  }
  .quickStartCard:hover {
    border-color: var(--home-accent);
    box-shadow: 0 8px 20px var(--home-shadow);
  }
  .quickStartCard:disabled,
  .aiTaskCard:disabled,
  .pluginCard:disabled,
  .recipeCard:disabled,
  .statusPill:disabled,
  [aria-busy="true"] {
    cursor: wait;
    opacity: .72;
  }
  .quickStartIcon {
    width: 36px;
    height: 36px;
    background: var(--home-accent-soft);
    color: var(--home-accent);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    font-size: 18px;
    font-weight: 700;
    line-height: 1;
  }
  .quickStartIcon i {
    font-size: 17px;
  }
  .quickStartCardTitle {
    font-size: 14px;
    font-weight: 600;
    color: var(--home-text);
  }
  .quickStartCardDesc {
    font-size: 12px;
    line-height: 1.5;
    white-space: normal;
    color: var(--home-muted);
    flex: 1;
  }
  .aiTaskPanel {
    border-color: var(--home-border-strong);
    background: linear-gradient(135deg, var(--home-surface), var(--home-surface-2));
  }
  .aiTaskGrid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }
  .aiTaskCard {
    min-width: 0;
    min-height: 188px;
    border: 1px solid var(--home-border);
    border-top: 3px solid var(--home-accent);
    background: var(--home-surface);
    color: var(--home-text);
    padding: 12px;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .aiTaskCard:hover,
  .aiTaskCard:focus-visible {
    border-color: var(--home-accent);
    box-shadow: 0 8px 20px var(--home-shadow);
    outline: 1px solid var(--home-accent-soft);
  }
  .aiTaskCardTop {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .aiTaskCardIcon {
    width: 30px;
    height: 30px;
    flex: 0 0 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--home-accent-soft);
    color: var(--home-accent);
    font-size: 13px;
    font-weight: 800;
  }
  .aiTaskMeta {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: auto;
    color: var(--home-muted);
    font-size: 10px;
    line-height: 1.35;
  }
  .aiTaskMetaRow {
    overflow-wrap: anywhere;
  }
  .aiTaskMetaLabel {
    color: var(--home-accent);
    font-weight: 700;
  }
  .aiTaskKnowledge {
    padding-top: 6px;
    border-top: 1px solid var(--home-border);
    color: var(--home-subtle);
    font-size: 10px;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
  .sectionGrid {
    display: grid;
    grid-template-columns: 1.2fr 1fr 1fr;
    gap: 14px;
  }
  .onboardingGrid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 14px;
    align-items: stretch;
  }
  .starterStrip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 12px;
  }
  .workspaceTile {
    background: var(--home-surface-2);
    border: 1px solid var(--home-border);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 100%;
  }
  .workspaceTileTitle {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 700;
    color: var(--home-text);
  }
  .assistantInput {
    min-height: 76px;
    width: 100%;
    border: 1px solid var(--home-border-strong);
    background: var(--home-surface-2);
    color: var(--home-muted);
    padding: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    text-align: left;
  }
  .assistantPrompt {
    color: var(--home-subtle);
    line-height: 1.45;
  }
  .statusDock {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    padding: 10px 18px;
    border-top: 1px solid var(--home-border);
    background: var(--home-surface);
  }
  .statusDockItems {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    color: var(--home-muted);
    font-size: 12px;
  }
  .statusDockActions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .panel {
    background: var(--home-surface);
    border: 1px solid var(--home-border);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: 0 1px 0 var(--home-shadow);
    border-radius: 0;
  }
  .panelHead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--home-border);
  }
  .panelHeadTitle {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: .5px;
    text-transform: uppercase;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--home-text);
  }
  .panelHeadIcon {
    width: 22px;
    height: 22px;
    background: var(--home-accent-soft);
    color: var(--home-accent);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .panelMore {
    font-size: 12px;
    color: var(--home-muted);
    white-space: nowrap;
    flex-shrink: 0;
    /* Most panelMore spans are STATUS LABELS (e.g. "Session token mode",
       "Live status"), not buttons — a pointer cursor made them look clickable
       and users tried clicking them. Only the .panelMoreClickable variant
       (e.g. "Explore all plugins →") is interactive. */
  }
  .panelMoreClickable {
    cursor: pointer;
  }
  .panelMoreClickable:hover {
    color: var(--home-accent);
    opacity: 1;
  }
  .pluginGrid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }
  .verificationLaunchCard {
    min-height: 0;
    padding: 14px;
    gap: 10px;
  }
  .verificationLaunchTop {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .verificationActions {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
    margin-top: 10px;
  }
  .pluginCard {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    border: 1px solid var(--home-border);
    padding: 16px 14px;
    text-align: left;
    cursor: pointer;
    background: var(--home-surface);
    transition: border-color .12s ease;
    color: var(--home-text);
    border-radius: 0;
  }
  .pluginCard:hover {
    border-color: var(--home-accent);
  }
  .pluginCard .pluginIcon {
    margin: 0 0 12px;
    border-radius: 6px;
    font-size: 16px;
  }
  .pluginCard .pluginName {
    font-size: 14px;
    margin-bottom: 2px;
  }
  .pluginCard .quickStartCardDesc {
    margin-top: 8px;
  }
  .pluginCard .loadChips {
    margin-top: auto;
    padding-top: 14px;
    flex-direction: column;
    flex-wrap: nowrap;
    gap: 6px;
  }
  .pluginCard .loadChips .loadChip {
    width: 100%;
    justify-content: center;
  }
  .pluginCardCore {
    position: relative;
    border-color: var(--home-border-strong);
  }
  .pluginCardCore .pluginIcon {
    background: var(--home-accent);
    color: #fff;
  }
  .pluginCardCore .pluginIconImg {
    filter: brightness(0) invert(1);
  }
  .pluginIcon {
    width: 36px;
    height: 36px;
    margin: 0 auto 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--home-accent);
    background: var(--home-accent-soft);
  }
  .pluginIconImg {
    width: 20px;
    height: 20px;
    object-fit: contain;
  }
  .resourceIcon i, .fileIcon i, .pluginIcon i, .quickStartIcon i {
    line-height: 1;
  }
  .resourceIcon img, .pluginIcon img, .quickStartIcon img, .fileIcon img {
    display: block;
  }
  .homeContainerDark .heroLogo,
  .homeContainerDark .pluginIconImg,
  .homeContainerDark .quickStartIcon img,
  .homeContainerDark .fileIcon img,
  .homeContainerDark .resourceIcon img {
    filter: brightness(0) invert(1);
    opacity: .92;
  }
  .pluginName {
    font-size: 12px;
    font-weight: 600;
    color: var(--home-text);
  }
  .pluginTag {
    position: absolute;
    top: 8px;
    right: 8px;
    display: inline-block;
    background: var(--home-accent);
    color: #fff;
    font-size: 10px;
    line-height: 1;
    padding: 3px 5px;
    font-weight: 700;
  }
  .fileRow {
    display: grid;
    grid-template-columns: 26px 1fr auto;
    gap: 8px;
    align-items: center;
    padding: 9px 0;
    border-bottom: 1px solid var(--home-border);
    cursor: pointer;
    color: var(--home-text);
  }
  .fileRow:hover .fileLabel {
    color: var(--home-accent);
  }
  .fileIcon {
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--home-accent-soft);
    color: var(--home-accent);
  }
  .fileLabel {
    font-size: 13px;
    font-weight: 600;
  }
  .fileDesc {
    font-size: 11px;
    color: var(--home-subtle);
  }
  .hiddenFileInput {
    display: none;
  }
  .loadFromLabel {
    margin-top: 6px;
    font-size: 11px;
    letter-spacing: 1.2px;
    color: var(--home-subtle);
  }
  .loadChips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .loadChip {
    border: 1px solid var(--home-border);
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--home-surface);
    color: var(--home-text);
    border-radius: 0;
  }
  .loadChip:hover,
  .loadChip:focus {
    border-color: var(--home-accent);
    color: var(--home-accent);
    outline: 1px solid var(--home-accent-soft);
    outline-offset: 1px;
  }
  .loadChip:disabled {
    cursor: not-allowed;
    opacity: .55;
  }
  .loadChip[aria-busy='true']:disabled {
    cursor: wait;
    opacity: .7;
  }
  .loadChipActive {
    border-color: var(--home-accent);
    background: var(--home-accent-soft);
    color: var(--home-accent);
    font-weight: 700;
  }
  .recipeGrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
  }
  .advancedToolsGrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 14px;
    margin-top: 12px;
  }
  .advancedToolsGrid .panel {
    margin-bottom: 0;
  }
  .recipeCard {
    border: 1px solid var(--home-border);
    background: var(--home-surface-2);
    padding: 9px 10px;
    color: var(--home-muted);
    font-size: 12px;
    line-height: 1.45;
  }
  .recipeTitle {
    color: var(--home-text);
    font-weight: 700;
    margin-bottom: 4px;
  }
  .noticeTag {
    color: var(--home-accent);
    font-weight: 700;
  }
  .notificationList {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .notificationItem {
    border: 1px solid var(--home-border);
    background: var(--home-surface-2);
    padding: 8px 10px;
    color: var(--home-muted);
    font-size: 12px;
    line-height: 1.45;
  }
  .notificationTitle {
    color: var(--home-text);
    font-weight: 700;
    margin-bottom: 2px;
  }
  .securityNote {
    border: 1px solid var(--home-border-strong);
    border-left: 4px solid var(--home-accent);
    background: var(--home-surface-2);
    color: var(--home-muted);
    padding: 8px 10px;
    font-size: 12px;
    line-height: 1.45;
    margin: 8px 0;
  }
  .walletStatusChip {
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .resourceList {
    display: flex;
    flex-direction: column;
  }
  .statusList {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .statusPill {
    border: 1px solid var(--home-border);
    background: var(--home-surface);
    color: var(--home-text);
    padding: 8px 10px;
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    align-items: center;
    font-size: 12px;
    text-align: left;
    text-decoration: none;
  }
  .statusPill:hover {
    border-color: var(--home-accent);
    color: var(--home-accent);
    text-decoration: none;
  }
  .statusBadge {
    color: var(--home-subtle);
    font-size: 11px;
    white-space: nowrap;
  }
  .resourceRow {
    display: grid;
    grid-template-columns: 28px 1fr auto;
    gap: 10px;
    align-items: center;
    padding: 10px 0;
    color: var(--home-text);
    border-bottom: 1px solid var(--home-border);
    text-decoration: none;
  }
  .resourceRow:hover {
    color: var(--home-accent);
    text-decoration: none;
  }
  .resourceButton {
    width: 100%;
    background: transparent;
    border: 0;
    border-bottom: 1px solid var(--home-border);
    text-align: left;
    cursor: pointer;
  }
  .resourceIcon {
    width: 24px;
    height: 24px;
    background: var(--home-accent-soft);
    color: var(--home-accent);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 700;
  }
  .resourceLabel {
    font-size: 13px;
    font-weight: 600;
  }
  .resourceArrow {
    color: var(--home-subtle);
  }
  .tip {
    background: var(--home-hero-start);
    border: 1px solid var(--home-border-strong);
    border-left: 4px solid var(--home-accent);
    padding: 14px 18px;
    display: flex;
    gap: 12px;
    align-items: center;
    color: var(--home-text);
    border-radius: 0;
  }
  .tipIcon {
    width: 22px;
    height: 22px;
    background: var(--home-accent);
    color: #fff;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    flex-shrink: 0;
  }
  .tipBody {
    flex: 1;
    font-size: 13px;
    line-height: 1.55;
  }
  .tipBody b {
    color: var(--home-accent);
  }
  .openSearchButton {
    border: 1px solid var(--home-accent);
    background: var(--home-accent);
    color: #fff;
    padding: 7px 12px;
    font-size: 12px;
    cursor: pointer;
    border-radius: 0;
  }
  .openSearchButton:hover {
    background: var(--home-accent-hover);
    color: #fff;
  }
  @media (max-width: 1180px) {
    .remix220Content {
      grid-template-columns: 1fr;
    }
    .remix220RightRail {
      position: static;
    }
    .quickStartGrid,
    .primaryActionsGrid,
    .aiTaskGrid,
    .starterStrip {
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    }
    .sectionGrid,
    .onboardingGrid {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 640px) {
    .remix220Content {
      padding: 12px;
    }
    .heroPanel {
      padding: 28px 24px 24px;
    }
    .quickStartGrid,
    .primaryActionsGrid,
    .aiTaskGrid,
    .pluginGrid,
    .verificationActions,
    .starterStrip {
      grid-template-columns: 1fr;
    }
  }
}
`

const profile = {
  name: 'home',
  displayName: 'Home',
  methods: ['connectGithub'],
  events: [],
  description: ' - ',
  icon: 'assets/img/tron-ide.svg',
  location: 'mainPanel',
  version: packageJson.version
}

export class LandingPage extends ViewPlugin {
  constructor (appManager, verticalIcons, fileManager, filePanel) {
    super(profile)
    this.profile = profile
    this.fileManager = fileManager
    this.filePanel = filePanel
    this.appManager = appManager
    this.verticalIcons = verticalIcons
    this.gistHandler = new GistHandler()
    this._landingActive = true
    // The Home tab clears fileManager.currentFile (showApp -> unselectCurrentFile),
    // so "Commit current file" — which lives on the Home tab — can't read it. Keep
    // the last selected file so the commit can fall back to it.
    this._lastSelectedFile = ''
    this._fileEventSubscriptions = []
    this._workspacePluginEventSubscriptions = []
    this._themeHandlers = []
    this._workspaceStatusTimers = []
    this._autoMigrateHandler = null
    this._autoMigrateTimers = []
    this._onGithubConnectionChanged = null
    // null means the header has not published an authoritative state yet; only
    // then may the initial render fall back to the injected account snapshot.
    this._walletConnected = null
    this._homeActionGate = new HomeActionGate()
    // Each completed plugin transition advances its action generation.  The
    // generation is part of the Home toggle key so a legitimate
    // deactivate→activate→deactivate sequence is not mistaken for a rapid
    // duplicate click during the cooldown window.
    this._pluginActionEpoch = Object.create(null)
    this._onWindowResize = () => this.adjustMediaPanel()
    this._onWindowClick = (e) => this.hideMediaPanel(e)
    const themeQuality = globalRegistry.get('themeModule').api.currentTheme().quality
    window.addEventListener('resize', this._onWindowResize)
    window.addEventListener('click', this._onWindowClick)
    this.twitterFrame = yo`
      <div class="px-2 ${css.media}">
        <a class="twitter-timeline"
          data-width="350"
          data-theme="${themeQuality}"
          data-chrome="nofooter noheader transparent"
          data-tweet-limit="8"
          href="https://twitter.com/EthereumRemix"
        >
        </a>
        <script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>
      </div>
    `
    this.badgeTwitter = yo`<button
      class="btn-info p-2 m-1 border rounded-circle ${css.mediaBadge} fab fa-twitter"
      id="remixIDEHomeTwitterbtn"
      onclick=${(e) => this.showMediaPanel(e)}
    ></button>`
    this.badgeMedium = yo`<button
      class="btn-danger p-2 m-1 border rounded-circle ${css.mediaBadge} fab fa-medium"
      id="remixIDEHomeMediumbtn"
      onclick=${(e) => this.showMediaPanel(e)}
    ></button>`
    this.twitterPanel = yo`
      <div id="remixIDE_TwitterBlock" class="p-2 mx-0 mb-0 d-none ${css.remixHomeMedia}">
        ${this.twitterFrame}
      </div>
    `
    this.mediumPanel = yo`
      <div id="remixIDE_MediumBlock" class="p-2 mx-0 mb-0 d-none ${css.remixHomeMedia}">
        <div id="medium-widget" class="p-3 ${css.media}">
          <div
            id="retainable-rss-embed"
            data-rss="https://medium.com/feed/remix-ide"
            data-maxcols="1"
            data-layout="grid"
            data-poststyle="external"
            data-readmore="More..."
            data-buttonclass="btn mb-3"
            data-offset="-100"
          >
-        </div>
        </div>
      </div>
    `
    this.adjustMediaPanel()
    this._themeEvents = globalRegistry.get('themeModule').api.events
    const onMediaThemeChanged = (theme) => {
      this.onThemeChanged(theme.quality)
    }
    this._themeHandlers.push(onMediaThemeChanged)
    this._themeEvents.on('themeChanged', onMediaThemeChanged)

    this.fromHttp = window.location.protocol === 'http:' && ['tronide.io', 'www.tronide.io'].includes(window.location.hostname)
    if (this.fromHttp) {
      this.autoMigrate()
      this.httpAlert()
    }
  }

  alertDownloadFiles = async () => {
    try {
      tooltip(uiMessage('Preparing download…'))
      const fileProviders = globalRegistry.get('fileproviders').api
      const zip = new JSZip()
      await fileProviders.browser.copyFolderToJson('/', ({ path, content }) => {
        addWorkspaceBackupFile(zip, `tronideBackup${path}`, content)
      })
      const blob = await zip.generateAsync({ type: 'blob' })
      saveBlobAs(blob, workspaceBackupName('all-workspaces'))
      return true
    } catch (e) {
      tooltip(e.message)
      return false
    }
  }

  autoMigrate () {
    if (!this.appManager || !this.appManager.event || !this.appManager.event.on || this._autoMigrateHandler) return
    const onActivate = async ({ name }) => {
      if (name === 'fileManager') {
        try {
          const migrateFlag = window.localStorage.getItem(
            'tron_migrate_success'
          )

          if (migrateFlag) return

          const migration = await migrateToWorkspace(
            this.fileManager,
            this.filePanel,
            { previousFingerprint: window.localStorage.getItem(LEGACY_MIGRATION_FINGERPRINT_KEY) }
          )
          tooltip(uiMessage('Workspace "{name}" created.', { name: migration.workspaceName }))
          window.localStorage.setItem(LEGACY_MIGRATION_FINGERPRINT_KEY, migration.sourceFingerprint)
          window.localStorage.setItem('tron_migrate_success', true)
        } catch (e) {
          if (e.message === 'No file to migrate' || e.code === LEGACY_MIGRATION_ALREADY_CURRENT) {
            window.localStorage.setItem('tron_migrate_success', true)
          } else {
            const timerId = setTimeout(() => {
              this._autoMigrateTimers = this._autoMigrateTimers.filter((id) => id !== timerId)
              if (this._landingActive) tooltip(e.migrationMessage || e.message)
            }, 1000)
            this._autoMigrateTimers.push(timerId)
          }
        }
      }
    }
    this._autoMigrateHandler = onActivate
    this.appManager.event.on('activate', onActivate)
  }

  httpAlert () {
    modalDialogCustom.alert('Move to HTTPS', yo`<div class="mx-4 align-self-end mb-2 d-flex flex-column ${css.textDangerAlert}">
      <span class="pl-4 text-danger mt-1">${i18nText('The HTTP site is no longer supported. Continue on the')} <a class="${css.textDanger}" target="_blank" rel="noopener noreferrer" href="https://www.tronide.io">${i18nText('HTTPS site')}</a>.</span>
      <span class="pl-4 text-danger mt-1">${i18nText('If you stored code here:')}</span>
      <span class="pl-4 text-danger mt-1">1. <u class="${css.text} text-danger" onclick=${() => this.alertDownloadFiles()}>${i18nText('Download all files')}</u> ${i18nText('as a backup ZIP.')}</span>
      <span class="pl-4 text-danger mt-1">${i18nText('2. Open the')} <a class="${css.textDanger}" target="_blank" rel="noopener noreferrer" href="https://www.tronide.io">${i18nText('HTTPS site')}</a>.</span>
      <span class="pl-4 text-danger mt-1">${i18nText('3. Restore the backup there.')}</span>
    </div>`)
  }

  adjustMediaPanel () {
    this.twitterPanel.style.maxHeight = Math.max(window.innerHeight - 150, 200) + 'px'
    this.mediumPanel.style.maxHeight = Math.max(window.innerHeight - 150, 200) + 'px'
  }

  hideMediaPanel (e) {
    const mediaPanelsTitle = document.getElementById('remixIDEMediaPanelsTitle')
    const mediaPanels = document.getElementById('remixIDEMediaPanels')
    if (!mediaPanelsTitle || !mediaPanels) return
    if (!mediaPanelsTitle.contains(e.target) && !mediaPanels.contains(e.target)) {
      this.mediumPanel.classList.remove('d-block')
      this.mediumPanel.classList.add('d-none')
      this.twitterPanel.classList.remove('d-block')
      this.twitterPanel.classList.add('d-none')
    }
  }

  onThemeChanged (themeQuality) {
    const twitterFrame = yo`
      <div class="px-2 ${css.media}">
        <a class="twitter-timeline"
          data-width="350"
          data-theme="${themeQuality}"
          data-chrome="nofooter noheader transparent"
          data-tweet-limit="8"
          href="https://twitter.com/EthereumRemix"
        >
        </a>
        <script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>
      </div>
    `
    yo.update(this.twitterFrame, twitterFrame)

    const invertNum = (themeQuality === 'dark') ? 1 : 0
    if (this.solEnv.getElementsByTagName('img')[0]) this.solEnv.getElementsByTagName('img')[0].style.filter = `invert(${invertNum})`
    if (this.moreEnv.getElementsByTagName('img')[0]) this.moreEnv.getElementsByTagName('img')[0].style.filter = `invert(${invertNum})`
    // if (this.websiteIcon) this.websiteIcon.style.filter = `invert(${invertNum})`
  }

  showMediaPanel (e) {
    if (e.target.id === 'remixIDEHomeTwitterbtn') {
      this.mediumPanel.classList.remove('d-block')
      this.mediumPanel.classList.add('d-none')
      this.twitterPanel.classList.toggle('d-block')
      _paq.push(['trackEvent', 'pluginManager', 'media', 'twitter'])
    } else {
      this.twitterPanel.classList.remove('d-block')
      this.twitterPanel.classList.add('d-none')
      this.mediumPanel.classList.toggle('d-block')
      _paq.push(['trackEvent', 'pluginManager', 'media', 'medium'])
    }
  }

  render () {
    this._landingActive = true
    if (this.fromHttp && !this._autoMigrateHandler) this.autoMigrate()
    const fileManager = this.fileManager
    const hasInjectedWalletAccount = () => {
      const injected = getInjectedWallet()
      return Boolean(injected.tronWeb && injected.tronWeb.defaultAddress && injected.tronWeb.defaultAddress.base58)
    }
    const isWalletConnected = () => typeof this._walletConnected === 'boolean'
      ? this._walletConnected
      : hasInjectedWalletAccount()
    const runHomeAction = (event, key, action) => {
      return this._homeActionGate.run(key, action, event && event.currentTarget).catch((error) => {
        console.warn(`[home] ${key} failed:`, error)
        tooltip(homeActionErrorMessage(error))
      })
    }
    const load = (service, item, examples, info) => {
      const compilerImport = new CompilerImports()
      const fileProviders = globalRegistry.get('fileproviders').api
      const msg = yo`
        <div class="p-2">
          <span>Enter the ${item} you would like to load.</span>
          <div>${info}</div>
          <div>e.g ${examples.map((url) => { return yo`<div class="p-1"><a>${url}</a></div>` })}</div>
        </div>`

      const title = `Import from ${service}`
      modalDialogCustom.prompt(title, msg, null, (target) => {
        if (target !== '') {
          let mutationContext
          try {
            // Capture before the resolver starts its network request. A later
            // checkout/workspace switch must reject the fetched content rather
            // than write it into whichever branch happens to be active then.
            mutationContext = fileProviders.workspace.captureMutationContext()
          } catch (e) {
            modalDialogCustom.alert(title, e.message || e)
            return
          }
          compilerImport.import(
            target,
            (loadingMsg) => { tooltip(loadingMsg) },
            (error, content, cleanUrl, type, url) => {
              if (error) {
                modalDialogCustom.alert(title, error.message || error)
              } else {
                try {
                  const externalPath = (type + '/' + cleanUrl).replace(/^\/?browser(?:\/|$)/, '')
                  const accepted = fileProviders.workspace.addExternal(externalPath, content, url, mutationContext)
                  if (accepted === false) throw new Error('The workspace changed before the imported file could be written.')
                  this.verticalIcons.select('filePanel')
                } catch (e) {
                  modalDialogCustom.alert(title, e.message || e)
                }
              }
            }
          )
        }
      })
    }

    const startSolidity = async () => {
      try {
        await this.appManager.activatePlugin(['solidity', 'udapp', 'solidityStaticAnalysis', 'solidityUnitTesting'])
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
        return
      }
      this.verticalIcons.select('solidity')
      _paq.push(['trackEvent', 'pluginManager', 'userActivate', 'solidity'])
    }
    const startSolidityAnalyzer = async () => {
      await this.appManager.activatePlugin(['solidity', 'solidityStaticAnalysis'])
      this.verticalIcons.select('solidityStaticAnalysis')
      _paq.push(['trackEvent', 'pluginManager', 'userActivate', 'solidityStaticAnalysis'])
    }
    const startPluginManager = async () => {
      await this.appManager.activatePlugin('pluginManager')
      this.verticalIcons.select('pluginManager')
    }
    const openGitPanel = async () => {
      try {
        await this.appManager.activatePlugin(['gitPanel'])
        this.verticalIcons.select('gitPanel')
      } catch (e) {
        tooltip(e && e.message ? uiErrorMessage(e) : uiMessage('Unable to open the Git panel.'))
      }
    }
    const startRestoreBackupZip = async () => {
      if (await this.appManager.isActive('restorebackupzip')) {
        await this.call('tabs', 'focus', 'restorebackupzip')
      } else {
        await this.appManager.activatePlugin(['restorebackupzip'])
      }
      _paq.push(['trackEvent', 'pluginManager', 'userActivate', 'restorebackupzip'])
    }

    const createNewFile = async () => {
      try {
        await this.appManager.activatePlugin('filePanel')
      } catch (error) {
        console.log(error)
      }
      this.verticalIcons.select('filePanel')
      // This entry point promises a Solidity contract, so seed a useful file
      // name instead of presenting the generic empty file-name editor.
      setTimeout(() => this.call('filePanel', 'createNewFile', 'NewContract.sol'), 0)
    }

    const chooseTemplateFile = async () => {
      const [chooser] = await Promise.all([
        import(/* webpackChunkName: "home-template-files" */ './home-template-files.js'),
        import(/* webpackChunkName: "workspace-template-locales" */ '../../../../../../libs/remix-ui/workspace/src/lib/template-locales.cjs').catch(() => {})
      ])
      return chooser.chooseTemplateFile(this, createNewFile)
    }

    const saveAs = (blob, name) => {
      const node = document.createElement('a')
      node.download = name
      node.rel = 'noopener'
      node.href = URL.createObjectURL(blob)
      setTimeout(function () { URL.revokeObjectURL(node.href) }, 4E4) // 40s
      setTimeout(function () {
        try {
          node.dispatchEvent(new MouseEvent('click'))
        } catch (e) {
          var evt = document.createEvent('MouseEvents')
          evt.initMouseEvent('click', true, true, window, 0, 0, 0, 80,
            20, false, false, false, false, 0, null)
          node.dispatchEvent(evt)
        }
      }, 0) // 40s
    }

    const downloadFiles = async () => {
      try {
        tooltip(uiMessage('Preparing download…'))
        const fileProviders = globalRegistry.get('fileproviders').api
        const workspaceProvider = fileProviders && fileProviders.workspace
        const activeWorkspace = workspaceProvider && typeof workspaceProvider.getWorkspace === 'function'
          ? workspaceProvider.getWorkspace()
          : ''
        if (fileManager.mode === 'localhost' || !activeWorkspace || !workspaceProvider || typeof workspaceProvider.copyFolderToJson !== 'function') {
          throw new Error('Backups are available only for an active browser workspace.')
        }
        const sourceContext = workspaceProvider.captureMutationContext()
        const backup = await fileManager.exportWorkspaceBackup()
        const current = workspaceProvider.captureMutationContext()
        if (JSON.stringify(current) !== JSON.stringify(sourceContext) || JSON.stringify(backup.context) !== JSON.stringify(sourceContext)) {
          throw new Error('The workspace changed during export; no mixed-workspace bundle was created.')
        }
        saveAs(backup.blob, backup.name)
        return true
      } catch (e) {
        tooltip(e.message)
        return false
      }
    }

    const uploadFile = (target) => {
      this.call('filePanel', 'uploadFile', target)
    }

    const importFromGist = () => {
      this.gistHandler.loadFromGist({ gist: '' }, globalRegistry.get('filemanager').api)
      this.verticalIcons.select('filePanel')
    }

    const startInjectedTronWeb = async () => {
      try {
        await this.appManager.activatePlugin(['udapp'])
        this.verticalIcons.select('udapp')
        // connectInjectedTronWeb surfaces EVERY outcome (connected / already
        // connected / locked / unavailable) via its own toast, so we must NOT
        // tooltip the error again here — that produced two identical toasts.
        return await this.call('udapp', 'connectInjectedTronWeb')
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
        return { connected: false, error: error.message || String(error) }
      }
    }

    const startNileDeployChecklist = async () => {
      const connection = await startInjectedTronWeb()
      if (!connection || connection.connected === false) return connection
      try {
        const environment = await this.call('udapp', 'aiGetEnvironment')
        const network = environment && environment.network ? environment.network : {}
        const readinessIssue = getNileEnvironmentReadinessIssue(environment)
        if (readinessIssue) {
          const message = joinUiMessages([uiMessage(readinessIssue.userAction), uiMessage('No transaction was sent.')])
          addNotification('Nile environment not ready', message, 'warning')
          tooltip(message)
          return { ok: false, code: readinessIssue.code, provider: environment && environment.provider, network }
        }
        const account = environment.selectedAccount
        const message = uiMessage('Nile ready{account}. Review feeLimit in Deploy & Run before deploying.', { account: account ? ` · ${account}` : '' })
        addNotification('Nile deploy checklist', message, 'wallet')
        tooltip(message)
        return { ok: true, environment }
      } catch (error) {
        const message = homeActionErrorMessage(error)
        addNotification('Nile checklist unavailable', message, 'warning')
        tooltip(message)
        return { ok: false, error: error.message || String(error) }
      }
    }

    const connectWalletFromHome = async () => {
      if (isWalletConnected()) {
        await this.appManager.activatePlugin(['udapp'])
        this.verticalIcons.select('udapp')
        return
      }
      const headerWalletButton = document.querySelector('[data-id="headerWalletConnect"]')
      if (headerWalletButton && typeof headerWalletButton.click === 'function') {
        headerWalletButton.click()
        return
      }
      await startInjectedTronWeb()
    }

    const onLogoThemeChanged = (theme) => {
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('remixLogo'))
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('solidityLogo'))
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('debuggerLogo'))
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('workshopLogo'))
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('moreLogo'))
      globalRegistry.get('themeModule').api.fixInvert(document.getElementById('solhintLogo'))
    }
    this._themeHandlers.push(onLogoThemeChanged)
    this._themeEvents.on('themeChanged', onLogoThemeChanged)

    const createLargeButton = (imgPath, envID, envText, callback) => {
      return yo`
        <button
          class="btn border-secondary d-flex mr-3 text-nowrap justify-content-center flex-column align-items-center ${css.envButton}"
          data-id="landingPageStartSolidity"
          onclick=${() => callback()}
        >
          <img class="m-2 align-self-center ${css.envLogo}" id=${envID} src="${imgPath}" alt="" aria-hidden="true">
          <label class="text-uppercase text-dark ${css.cursorStyle}">${envText}</label>
        </button>
      `
    }

    // main
    this.solEnv = createLargeButton('assets/img/solidityLogo.webp', 'solidityLogo', 'Solidity', startSolidity)
    // Featured
    this.moreEnv = createLargeButton('assets/img/moreLogo.webp', 'moreLogo', 'More', startPluginManager)
    this.websiteIcon = yo`<img id='remixHhomeWebsite' class="mr-1 ${css.image}" src="${'assets/img/tronLogo.svg' || profile.icon}" alt="TRON"></img>`

    const themeQuality = globalRegistry.get('themeModule').api.currentTheme().quality
    const invertNum = (themeQuality === 'dark') ? 1 : 0
    this.solEnv.getElementsByTagName('img')[0].style.filter = `invert(${invertNum})`
    this.moreEnv.getElementsByTagName('img')[0].style.filter = `invert(${invertNum})`
    // this.websiteIcon.style.filter = `invert(${invertNum})`

    let migrationInProgress = false
    let migrationModal
    const migrate = async ({ downloadFirst = false } = {}) => {
      if (migrationInProgress) {
        tooltip(uiMessage('Workspace migration is already in progress.'))
        return
      }
      migrationInProgress = true
      try {
        if (downloadFirst && !await this.alertDownloadFiles()) return
        if (migrationModal) migrationModal.hide()
        tooltip(uiMessage('Migrating workspace…'))
        const migration = await migrateToWorkspace(this.fileManager, this.filePanel, {
          previousFingerprint: window.localStorage.getItem(LEGACY_MIGRATION_FINGERPRINT_KEY)
        })
        window.localStorage.setItem(LEGACY_MIGRATION_FINGERPRINT_KEY, migration.sourceFingerprint)
        window.localStorage.setItem('tron_migrate_success', 'true')
        tooltip(uiMessage('Workspace "{name}" created.', { name: migration.workspaceName }))
      } catch (e) {
        tooltip(e.code === LEGACY_MIGRATION_ALREADY_CURRENT ? uiMessage('Legacy files are already migrated and unchanged.') : e.migrationMessage || e.message)
      } finally {
        migrationInProgress = false
      }
    }
    const onAcceptDownloadn = () => {
      // The legacy files live in the browser provider root, not necessarily in
      // the currently selected workspace. Use the legacy-root backup helper so
      // this option actually backs up the files that are about to be moved.
      return migrate({ downloadFirst: true })
    }

    const onDownload = () => migrate()

    const onCancel = () => {
      migrationModal.hide()
    }

    const migrateWorkspace = async () => {
      migrationModal = modalDialog(
        'Migrate legacy files',
        yo`
          <span>${i18nText('Back up your legacy files before migrating?')}</span>
          <div class="d-flex justify-content-around pt-3 mt-3 border-top">
            <button class="btn btn-sm btn-primary" onclick=${async () => onAcceptDownloadn()}>${i18nText('Back up and migrate')}</button>
            <button class="btn btn-sm btn-secondary ${css.migrationBtn}" onclick=${() => onDownload()}>${i18nText('Migrate without backup')}</button>
            <button class="btn btn-sm btn-secondary ${css.migrationBtn}" onclick=${() => onCancel()}>${i18nText('Cancel')}</button>
          </div>
        `,
        {
          label: '',
          fn: null
        },
        {
          label: '',
          fn: null
        }
      )
    }

    const img = '' // yo`<img class="m-4 ${css.logoImg}" src="assets/img/guitarRemiCroped.webp" onclick="${() => playRemi()}"></img>`
    const playRemi = async () => { await document.getElementById('remiAudio').play() }
    // to retrieve medium posts
    // document.body.appendChild(yo`<script src="https://www.twilik.com/assets/retainable/rss-embed/retainable-rss-embed.js"></script>`)
    const fileProviders = globalRegistry.get('fileproviders').api
    const workspaceProvider = fileProviders.workspace
    const getCurrentWorkspaceName = () => {
      const workspace = workspaceProvider.getWorkspace ? workspaceProvider.getWorkspace() : ''
      return workspace || ''
    }
    const workspaceStatus = {
      workspace: getCurrentWorkspaceName(),
      files: null,
      contracts: null,
      tests: null,
      readme: false,
      compiled: false,
      recovery: [],
      network: 'JavaScript VM ready'
    }
    const readJsonStorage = (key, fallback) => {
      try {
        const value = window.localStorage.getItem(key)
        if (Array.isArray(fallback)) return value ? JSON.parse(value) : fallback.slice()
        return value ? Object.assign({}, fallback, JSON.parse(value)) : Object.assign({}, fallback)
      } catch (error) {
        return Array.isArray(fallback) ? fallback.slice() : Object.assign({}, fallback)
      }
    }
    const notificationIdentity = (item) => [item && item.title, item && item.message, (item && item.type) || 'info'].map((value) => String(value || '')).join('\u0000')
    const dedupeNotifications = (items) => {
      const seen = new Set()
      return (Array.isArray(items) ? items : []).filter((item) => {
        const key = notificationIdentity(item)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }
    const notificationState = {
      open: false,
      items: dedupeNotifications(readJsonStorage('tronide.home.notifications', [])).slice(0, 8)
    }
    // Only the opaque, origin-bound BFF session lives in this tab. GitHub's
    // access token stays encrypted server-side and is never written by the UI.
    // Defensive: scrub historical browser token copies from older versions.
    try { window.localStorage.removeItem('tronide.github.token') } catch (error) { console.debug('[home] failed to clear legacy github token', error) }
    try { window.localStorage.removeItem('tronide.github.user') } catch (error) { console.debug('[home] failed to clear legacy github user', error) }
    const githubSessionState = {
      get connected () { return githubAuth.isConnected() },
      get user () { return githubAuth.getLogin() ? { login: githubAuth.getLogin() } : null },
      set user (value) { githubAuth.setLogin(value && value.login ? value.login : '') },
      installation: null
    }
    let githubInstallationRefresh = null
    let githubOAuthConnecting = false
    let githubInstallationSession = ''
    let githubAccessReturnPending = false
    const advancedToolsState = {
      open: window.localStorage.getItem('tronide.home.advancedToolsOpen') === 'true'
    }
    const pluginCards = [
      ['landingPluginContractVerification', 'landingPluginToggleContractVerification', 'contractVerification', 'TRON Contract Verification', 'TronIDE', 'Compile locally, compare the deployed runtime bytecode with a TRON FullNode, and keep reproducible evidence.', 'Open Verification', () => openContractVerification()],
      ['landingPluginSolidityAnalyzers', 'landingPluginToggleAnalyzers', 'solidityStaticAnalysis', 'TVM Solidity Analyzers', 'TronIDE', 'Analyze Solidity with Remix, Solhint, Slither-compatible checks, and TRON transaction guardrails.', 'Open Analyzer', () => startSolidityAnalyzer()],
      // Not a plugin (empty pluginName). Distinct from "Use TRON Template" in
      // Start building (which adds a template FILE to the CURRENT workspace):
      // this creates a NEW workspace from a template. Gives Home a
      // workspace-creation entry and removes the duplicate template-file action.
      ['landingPluginCookbook', 'landingPluginToggleCookbook', '', 'New TRON Workspace', 'TronIDE', 'Create a new workspace from a curated TRON template (TRC20, TRC721, and more).', 'New workspace', () => createWorkspaceFromHome()]
    ]
    const saveNotifications = () => {
      try { window.localStorage.setItem('tronide.home.notifications', JSON.stringify(notificationState.items.slice(0, 8))) } catch (error) { console.debug('[home] failed to persist notifications', error) }
      try { window.dispatchEvent(new CustomEvent('tronideHomeNotificationsChanged')) } catch (error) { console.debug('[home] failed to dispatch notifications-changed event', error) }
    }
    const addNotification = (title, message, type = 'info') => {
      const now = new Date()
      const fields = notificationFields(title, message)
      const identity = notificationIdentity({ ...fields, type })
      // Repeated state notifications (for example reconnecting the same
      // GitHub account) update their timestamp instead of flooding the feed.
      notificationState.items = dedupeNotifications(readJsonStorage('tronide.home.notifications', notificationState.items)).filter((item) => notificationIdentity(item) !== identity)
      notificationState.items.unshift({ ...fields, type, createdAt: now.toISOString(), time: now.toLocaleTimeString(), read: false })
      notificationState.items = notificationState.items.slice(0, 8)
      saveNotifications()
    }
    const sanitizeGithubError = (response, payload) => {
      const status = response && typeof response.status === 'number' ? response.status : 0
      const detail = payload && typeof payload.message === 'string' ? payload.message.replace(/(token|Bearer\s+\S+|gh[ops]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+)/gi, '[redacted]') : ''
      return detail ? `GitHub ${status}: ${detail}` : `GitHub request failed (${status || 'network error'})`
    }
    const githubRequest = async (path, options = {}) => {
      if (!githubSessionState.connected) throw uiError('Connect GitHub first.')
      const { raw, ...requestOptions } = options
      let response
      try {
        response = await githubRepositoryRequest(path, requestOptions)
      } catch (error) {
        // Repository-scoped denials cannot replace the account's installation state.
        if (error instanceof TypeError) throw uiError('GitHub could not be reached. Check your connection and file URL, or use the Git panel to clone the repository.')
        throw error
      }
      if (response.ok && raw) return response.arrayBuffer()
      const text = await response.text()
      let payload = {}
      try {
        payload = text ? JSON.parse(text) : {}
      } catch (error) {
        if (response.ok) throw uiError('GitHub returned an invalid response. Check the repository before retrying.')
        console.debug('[home] github response was not JSON', error)
      }
      if (!response.ok) {
        const overload = githubResponseError(response.status, payload, response.headers)
        if (overload) throw overload
        const err = new Error(sanitizeGithubError(response, payload))
        err.status = response.status
        throw err
      }
      return payload
    }
    const clearGithubSession = (silent = false) => {
      disconnectGithub()
      githubSessionState.installation = null
      if (!silent) addNotification('GitHub disconnected', uiMessage('GitHub disconnected in this tab.'))
      refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel)
    }
    const revokeGithubSession = (session) => revokeSession(session).catch((error) => console.debug('[home] GitHub session revocation failed', error))
    // The popup returns an opaque TronIDE session, never a GitHub token.
    const connectGithubOAuth = async () => {
      tooltip(uiMessage('Opening GitHub…'))
      const previousSession = githubAuth.getSession()
      const previousLogin = githubAuth.getLogin()
      const previousInstallation = githubSessionState.installation
      let replacementSession = ''
      let installationWarning = null
      try {
        const { session, login, repositoryInstallationRequired } = await connectWithGithubOAuth()
        replacementSession = session
        // Disconnect supersedes this popup even if authorization already finished.
        if (githubAuth.getSession() !== previousSession) {
          revokeGithubSession(session)
          return
        }
        githubOAuthConnecting = true
        githubAuth.setSession(session, login)
        githubSessionState.user = { login }
        let installation = { required: false, installed: true, installations: [] }
        if (repositoryInstallationRequired) {
          try {
            installation = await getGithubInstallations()
          } catch (error) {
            // OAuth already succeeded. A busy secondary lookup must not revoke
            // the valid new session or resurrect the previous account.
            if (!error || (!(error.status >= 500 || error.status === 429) && !['github_control_overloaded', 'rate_limited'].includes(error.code) && !(error instanceof TypeError))) throw error
            installation = null
            installationWarning = error instanceof TypeError ? uiMessage('GitHub connection service is unavailable. Check your connection and try again.') : uiErrorMessage(error)
          }
        }
        if (previousSession && previousSession !== session) {
          revokeGithubSession(previousSession)
        }
        if (githubAuth.getSession() !== session) return
        githubSessionState.installation = installation
        githubInstallationSession = session
        const name = (githubSessionState.user && githubSessionState.user.login) || 'Connected.'
        addNotification('GitHub connected', name)
        if (githubSessionState.installation && githubSessionState.installation.required && !githubSessionState.installation.installed) {
          addNotification('Repository access needed', uiMessage('Grant TronIDE access to the repositories you want to use.'), 'info')
        }
        refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel)
        if (installationWarning) addNotification('GitHub request failed.', installationWarning, 'error')
        tooltip(installationWarning || uiMessage('GitHub connected as {name}', { name }))
      } catch (error) {
        // A cancelled/failed reconnect must not destroy the still-valid old
        // session. Only roll back if a replacement session was already stored.
        const failedReplacement = githubAuth.getSession()
        if (failedReplacement && failedReplacement === replacementSession) {
          githubAuth.clearSession()
          revokeGithubSession(failedReplacement)
          if (previousSession) {
            githubAuth.setSession(previousSession, previousLogin)
            githubSessionState.installation = previousInstallation
            refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel)
          }
        } else if (replacementSession && replacementSession !== previousSession) {
          revokeGithubSession(replacementSession)
          if (previousSession && !failedReplacement) revokeGithubSession(previousSession)
          if (!error?.sessionInvalidated || failedReplacement) return
        }
        const msg = error ? uiErrorMessage(error) : uiMessage('GitHub authorization failed.')
        addNotification('GitHub connection failed', msg, 'error')
        tooltip(msg)
      } finally {
        githubOAuthConnecting = false
      }
    }
    // The header uses the same gated OAuth flow without navigating the editor.
    this._connectGithubOAuth = () => runHomeAction(null, 'github-oauth-connect', connectGithubOAuth)
    const configureGithubRepositories = async () => {
      const session = githubAuth.getSession()
      try {
        if (!session) throw uiError('Connect GitHub first.')
        const installation = await getGithubInstallations()
        if (!this._landingActive || githubAuth.getSession() !== session) return
        githubSessionState.installation = installation
        githubInstallationSession = session
        refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel)
        if (!installation || !installation.required) {
          tooltip(uiMessage('The current GitHub connection does not require an App installation.'))
          return
        }
        openGithubAppInstallation(installation.installUrl)
        githubAccessReturnPending = true
        tooltip(uiMessage('Choose the GitHub account and repositories TronIDE may access, then return here.'))
      } catch (error) {
        if (githubAuth.getSession() === session || (error?.sessionInvalidated && !githubAuth.isConnected())) showGithubRequestError(error)
      }
    }
    const showGithubRequestError = (error) => {
      const message = error instanceof TypeError ? uiMessage('GitHub connection service is unavailable. Check your connection and try again.') : error ? uiErrorMessage(error) : uiMessage('GitHub request failed.')
      if (error && error.code === 'invalid_session') addNotification('GitHub connection failed', message, 'error')
      const repositoryAccessRequired = error && ['repository_not_selected', 'installation_required'].includes(error.code)
      if (!repositoryAccessRequired) {
        tooltip(message)
        return
      }

      // Keep the denial visible after the transient toast disappears, and put
      // the recovery action directly in the toast so a 404 does not look like
      // an import/commit that silently did nothing.
      addNotification('GitHub repository access required', message, 'error')
      refreshGithubInstallation(true)
      tooltip(message, error.canManageRepositoryAccess ? () => yo`
        <button
          type="button"
          class="btn btn-sm btn-secondary ml-2"
          data-id="githubRepositoryAccessManage"
          onclick=${() => configureGithubRepositories().catch((configureError) => tooltip(uiErrorMessage(configureError)))}
        >${i18nText('Manage repository access')}</button>
      ` : undefined, { time: 12000 })
    }
    const refreshGithubInstallation = (force = false) => {
      const session = githubAuth.getSession()
      if (!session || githubOAuthConnecting) return
      if (githubInstallationRefresh?.session === session) return githubInstallationRefresh
      if (!force && githubSessionState.installation && githubInstallationSession === session) return
      const pending = getGithubInstallations()
        .then((installation) => {
          if (!this._landingActive || githubAuth.getSession() !== session) return
          githubSessionState.installation = installation
          githubInstallationSession = session
          githubAccessReturnPending = false
          refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel)
        })
        .catch((error) => console.debug('[home] GitHub App installation hydration failed', error))
        .finally(() => { if (githubInstallationRefresh === pending) githubInstallationRefresh = null })
      pending.session = session
      githubInstallationRefresh = pending
      return pending
    }
    const importGithubFileWithToken = () => {
      if (!githubSessionState.connected) {
        tooltip(uiMessage('Connect GitHub first.'))
        return
      }
      let mutationContext
      try {
        // Capture before showing the prompt and before the GitHub request. If
        // its response arrives after a branch/workspace switch, writeFile will
        // reject this exact stale context at the provider mutation boundary.
        mutationContext = fileManager.captureWorkspaceMutationContext('/')
      } catch (error) {
        tooltip(homeActionErrorMessage(error))
        return
      }
      modalDialogCustom.prompt('Import private GitHub file', yo`<div>
        <p>${i18nText('Open a file in an authorized GitHub repository, then paste its browser URL here.')}</p>
        <p><a href="https://github.com/dashboard" target="_blank" rel="noopener noreferrer">${i18nText('Choose a file on GitHub')} ↗</a></p>
        <p class="small text-muted">${i18nText('Imported files are saved under github/ in the current workspace.')}</p>
      </div>`, this._githubImportUrl || '', async (url) => {
        url = String(url || '').trim()
        this._githubImportUrl = url
        try {
          const { assertSafeGithubRepoPath, resolveGithubUrl, encodeGithubPath } = await loadGithubFileTools()
          const target = await resolveGithubUrl(url, githubRequest)
          const contentsPath = `/repos/${target.owner}/${target.repo}/contents/${encodeGithubPath(target.path)}?ref=${encodeURIComponent(target.readRef || target.branch)}`
          if (target.contentsError) throw target.contentsError
          const file = target.contents || await githubRequest(contentsPath)
          if (file?.type !== 'file' || !['base64', 'none'].includes(file.encoding)) throw uiError('Only single file imports are supported in this MVP.')
          const assertImportSize = size => {
            if (size > 5 * 1024 * 1024) throw uiError('This GitHub file exceeds the 5 MiB import limit. Use the Git panel to clone the repository.')
          }
          // Reject known oversized files before spending a second BFF request.
          // Metadata is untrusted: verify the actual decoded bytes as well.
          assertImportSize(file.size)
          // GitHub omits inline content for larger files. Fetch bytes through
          // the same authorized BFF route, never a provider-supplied download URL.
          const raw = file.encoding === 'none'
            ? await githubRequest(contentsPath, { raw: true, headers: { Accept: 'application/vnd.github.raw+json' } })
            : null
          if (raw !== null) assertImportSize(raw.byteLength)
          let content
          try {
            if (raw !== null) content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
            else {
              const encoded = file.content.replace(/\s/g, '')
              content = encoded === '' && file.size === 0 ? '' : decodeBase64Utf8(encoded, { fatal: true, ignoreBOM: true })
            }
            if (content.includes('\u0000')) throw new Error('Binary content')
          } catch (_) {
            throw uiError('GitHub import supports UTF-8 text files only. Convert other text encodings to UTF-8, or download binary files directly from GitHub.')
          }
          assertImportSize(new TextEncoder().encode(content).byteLength)
          // Solidity rejects a leading UTF-8 BOM. Normalize only Solidity
          // imports, leave ordinary text byte-preserving, and disclose it.
          const removedBom = /\.sol$/i.test(target.path) && content.startsWith('\ufeff')
          if (removedBom) content = content.slice(1)
          const safeOwner = assertSafeGithubRepoPath(target.owner)
          const safeRepo = assertSafeGithubRepoPath(target.repo)
          const localPath = `github/${safeOwner}/${safeRepo}/${target.path}`
          if (!localPath.startsWith(`github/${safeOwner}/${safeRepo}/`)) throw uiError('Refusing to write outside the github/<owner>/<repo>/ folder.')
          const before = fileManager._workspaceBundleFileState(localPath)
          if (before.exists && (before.saved !== content || (before.buffer !== null && before.buffer !== content))) {
            const replace = await new Promise(resolve => modalDialog('Replace existing file?', yo`<div>
              <p>${i18nText('The local and GitHub versions differ. Replace the local file with the GitHub version?')}</p>
              <code>${localPath}</code>
            </div>`, { label: 'Replace', fn: () => resolve(true) }, { label: 'Cancel', fn: () => resolve(false) }, '#modal-footer-cancel'))
            if (!replace) return
          }
          // Reuse the durable import CAS: edits, new files or a workspace
          // switch after confirmation must not be overwritten by this request.
          await fileManager._applyWorkspaceBundleFile(localPath, content, before, mutationContext)
          await fileManager.open(localPath)
          addNotification('GitHub file imported', removedBom ? uiMessage('Removed the UTF-8 BOM from {path} for Solidity compilation.', { path: localPath }) : localPath)
          if (this._githubImportUrl === url) this._githubImportUrl = ''
        } catch (error) {
          showGithubRequestError(error)
        }
      }, () => { this._githubImportUrl = '' })
    }
    const commitCurrentFileToGithub = async () => {
      const commitSession = githubAuth.getSession()
      if (!githubSessionState.connected || !commitSession) {
        tooltip(uiMessage('Connect GitHub first.'))
        return
      }
      // Bind this intent before the first await. Reconnecting must not send
      // an already-approved file under a different connection's authority.
      const assertCommitSession = () => {
        if (githubAuth.getSession() !== commitSession) throw uiError('GitHub connection changed. This commit was not sent. Confirm the account and try again.')
      }
      const commitRequest = (path, options = {}) => {
        assertCommitSession()
        return githubRequest(path, { ...options, session: commitSession })
      }
      // Viewing the Home tab runs fileManager.unselectCurrentFile() (showApp), so
      // currentFile() reads empty here even with a file tab still open. Fall back
      // to the last selected file (if still open), else the most-recently-opened
      // editor file, so committing from the Home tab actually works.
      let openedFilesAtStart
      try {
        openedFilesAtStart = fileManager.getOpenedFiles ? await fileManager.getOpenedFiles() : {}
        assertCommitSession()
      } catch (error) {
        showGithubRequestError(error)
        return
      }
      let currentFile = (fileManager.currentFile && fileManager.currentFile()) || ''
      if (!currentFile) {
        const opened = Object.keys(openedFilesAtStart || {})
        currentFile = (this._lastSelectedFile && opened.includes(this._lastSelectedFile)) ? this._lastSelectedFile : (opened[opened.length - 1] || '')
      }
      if (!currentFile) return tooltip(uiMessage('Open a file in the editor before committing to GitHub.'))
      let mutationContext
      try {
        // Bind the selected file to the active workspace before the prompt and
        // GitHub requests. A workspace switch must reject the commit instead of
        // reading the same relative path from a different workspace.
        mutationContext = await fileManager.captureWorkspaceMutationContext(currentFile)
      } catch (error) {
        tooltip(homeActionErrorMessage(error))
        return
      }
      // Keep HomeActionGate attached to the user decision and the write, not
      // merely to opening its prompt. An unresolved PUT must not be re-entered.
      return new Promise(resolve => {
        modalDialogCustom.prompt('Commit current file to GitHub', 'Paste destination file URL: https://github.com/owner/repo/blob/branch/path.sol', '', async (url) => {
          try {
            const { resolveGithubUrl, encodeGithubPath } = await loadGithubFileTools()
            assertCommitSession()
            const target = await resolveGithubUrl(url, commitRequest)
            const currentContext = await fileManager.captureWorkspaceMutationContext(currentFile)
            if (!currentContext || currentContext.workspace !== mutationContext.workspace || currentContext.generation !== mutationContext.generation) {
              throw uiError('The workspace changed while the GitHub commit dialog was open. Re-open the file and try again.')
            }
            const selectedFile = (fileManager.currentFile && fileManager.currentFile()) || ''
            if (selectedFile && selectedFile !== currentFile) {
              throw uiError('The selected file changed while the GitHub commit dialog was open. Re-open the intended file and try again.')
            }
            const openedFiles = fileManager.getOpenedFiles ? await fileManager.getOpenedFiles() : null
            if (!openedFiles || !Object.prototype.hasOwnProperty.call(openedFiles, currentFile)) {
              throw uiError('The file is no longer open in the editor. Re-open it and try again.')
            }
            const content = await fileManager.readFile(currentFile)
            let sha = null
            try {
              if (target.contentsError) throw target.contentsError
              const existing = target.contents || await commitRequest(`/repos/${target.owner}/${target.repo}/contents/${encodeGithubPath(target.path)}?ref=${encodeURIComponent(target.readRef || target.branch)}`)
              sha = existing.sha
            } catch (error) {
              // 404 = new file, proceed with sha=null. Anything else (401/403/etc.) must surface so the
              // user is not left with a misleading "commit failed at PUT" message when the real cause is auth.
              if (!error || error.status !== 404 || ['repository_not_selected', 'installation_required'].includes(error.code)) {
                console.debug('[home] existing file lookup failed', error)
                throw error
              }
              console.debug('[home] existing file lookup returned no match', error)
            }
            const committed = await commitRequest(`/repos/${target.owner}/${target.repo}/contents/${encodeGithubPath(target.path)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: `Update ${target.path} from TronIDE`,
                content: encodeBase64Utf8(content),
                branch: target.branch,
                sha
              })
            })
            if (typeof committed?.commit?.sha !== 'string' || !committed.commit.sha.trim()) throw uiError('GitHub returned an invalid response. Check the repository before retrying.')
            addNotification('GitHub commit created', `${target.owner}/${target.repo}:${target.path}`)
          } catch (error) {
            showGithubRequestError(error)
          } finally {
            resolve()
          }
        }, resolve)
      })
    }
    const readWorkspaceDirectory = (directory) => new Promise((resolve, reject) => {
      if (!getCurrentWorkspaceName()) return resolve({})
      workspaceProvider.resolveDirectory(directory, (error, entries) => {
        if (error) return reject(error)
        resolve(entries || {})
      })
    })
    const countWorkspaceFiles = async (directory = '/') => {
      const entries = await readWorkspaceDirectory(directory)
      const paths = Object.keys(entries || {})
      let files = 0
      let contracts = 0
      let tests = 0
      let readme = false
      for (const entryPath of paths) {
        if (String(entryPath).split('/').includes('.git')) continue
        const entry = entries[entryPath]
        if (entry.isDirectory) {
          const child = await countWorkspaceFiles(entryPath)
          files += child.files
          contracts += child.contracts
          tests += child.tests
          readme = readme || child.readme
        } else {
          files += 1
          if (/\.sol$/i.test(entryPath)) contracts += 1
          if (/(^|\/)tests?\//i.test(entryPath) || /\.(test|spec)\.(js|ts)$/i.test(entryPath)) tests += 1
          if (/(^|\/)readme\.(md|txt)$/i.test(entryPath)) readme = true
        }
      }
      return { files, contracts, tests, readme }
    }
    const renderWorkspaceStatus = () => {
      const workspace = workspaceStatus.workspace || 'workspace loading'
      const files = Number.isInteger(workspaceStatus.files) ? `${workspaceStatus.files} files` : 'files loading'
      const contracts = Number.isInteger(workspaceStatus.contracts) ? `${workspaceStatus.contracts} contracts` : 'contracts loading'
      const walletConnected = isWalletConnected()
      return yo`
        <div class=${css.heroMeta} data-id="landingWorkspaceStatus">
          <span class=${css.heroMetaItem}><span class=${css.heroMetaDot}></span> ${i18nText('Workspace:')} ${workspaceStatus.workspace || i18nText('workspace loading')}</span>
          <span class=${css.heroMetaItem}>·</span>
          <span class=${css.heroMetaItem}>${Number.isInteger(workspaceStatus.files) ? i18nText('{count} files', { count: workspaceStatus.files }) : i18nText('files loading')} · ${Number.isInteger(workspaceStatus.contracts) ? i18nText('{count} contracts', { count: workspaceStatus.contracts }) : i18nText('contracts loading')}</span>
          <span class=${css.heroMetaItem}>·</span>
          <span class=${css.heroMetaItem} data-id="landingWalletStatus">${i18nText('Wallet:')} ${walletConnected ? i18nText('TronLink connected') : i18nText('Not connected')}</span>
          <span class=${css.heroMetaItem}>·</span>
          <span class=${css.heroMetaItem}>${i18nText(workspaceStatus.network)}</span>
        </div>
      `
    }
    const walletQuickAction = () => {
      const connected = isWalletConnected()
      return connected
        ? {
          title: 'Open Deploy & Run',
          description: 'Review the active network before deploying or sending a transaction.'
        }
        : {
          title: 'Connect Wallet',
          description: 'Choose a network in TronLink, then select Injected TronWeb in Deploy & Run.'
        }
    }
    const renderExecutionStatus = (environment) => {
      const provider = environment?.provider
      const network = environment?.network || {}
      if (provider === 'vm') return 'JavaScript VM ready'
      if (provider === 'injected') {
        if (network.id === 'nile') return 'Injected TronWeb · Nile'
        if (network.id === 'main') return 'Injected TronWeb · Mainnet'
        if (network.id === 'shasta') return 'Injected TronWeb · Shasta'
        return 'Injected TronWeb · network checking'
      }
      return provider ? uiMessage('{provider} ready', { provider }) : 'Execution environment loading'
    }
    const refreshExecutionStatus = async (environment = null) => {
      try {
        const next = environment || await this.call('udapp', 'aiGetEnvironment')
        if (!this._landingActive || !next) return
        workspaceStatus.network = renderExecutionStatus(next)
        const statusEl = container.querySelector('[data-id="landingWorkspaceStatus"]')
        if (statusEl) yo.update(statusEl, renderWorkspaceStatus())
        refreshHomeSection('landingPrimaryActionsPanel', renderPrimaryActions)
      } catch (error) {
        // Deploy & Run may not be active yet; its environment event refreshes Home later.
      }
    }
    const refreshWorkspaceStatus = async () => {
      if (!this._landingActive) return
      try {
        workspaceStatus.workspace = getCurrentWorkspaceName()
        if (!workspaceStatus.workspace) {
          workspaceStatus.files = null
          workspaceStatus.contracts = null
          workspaceStatus.tests = null
          workspaceStatus.readme = false
          workspaceStatus.recovery = []
          const statusEl = container.querySelector('[data-id="landingWorkspaceStatus"]')
          if (statusEl) yo.update(statusEl, renderWorkspaceStatus())
          refreshHomeSection('landingWorkspaceHealthPanel', renderWorkspaceHealthPanel)
          return
        }
        const counts = await countWorkspaceFiles('/')
        if (!this._landingActive) return
        workspaceStatus.files = counts.files
        workspaceStatus.contracts = counts.contracts
        workspaceStatus.tests = counts.tests
        workspaceStatus.readme = counts.readme
        workspaceStatus.compiled = Boolean(globalRegistry.get('compilersartefacts') && globalRegistry.get('compilersartefacts').api && globalRegistry.get('compilersartefacts').api.get && globalRegistry.get('compilersartefacts').api.get('__last'))
        workspaceStatus.recovery = recoveryReviewEntries(fileManager, workspaceStatus.workspace)
        const statusEl = container.querySelector('[data-id="landingWorkspaceStatus"]')
        if (statusEl) yo.update(statusEl, renderWorkspaceStatus())
        refreshHomeSection('landingWorkspaceHealthPanel', renderWorkspaceHealthPanel)
      } catch (error) {
        console.log('Unable to load landing workspace status', error)
      }
    }
    const scheduleWorkspaceStatusRefresh = () => {
      if (!this._landingActive) return
      if (this._workspaceStatusTimer) window.clearTimeout(this._workspaceStatusTimer)
      this._workspaceStatusTimer = window.setTimeout(() => {
        this._workspaceStatusTimer = null
        refreshWorkspaceStatus()
      }, 120)
    }

    const openGlobalSearch = () => {
      const mainview = globalRegistry.get('mainview') && globalRegistry.get('mainview').api
      if (mainview && typeof mainview.openGlobalSearch === 'function') {
        mainview.openGlobalSearch('home')
      } else {
        this.verticalIcons.select('globalSearch')
      }
      addNotification('Global search', uiMessage('Search panel opened.'))
    }

    const createWorkspaceFromHome = async () => {
      try {
        if (!this._landingActive) return
        await this.appManager.activatePlugin('filePanel')
        if (!this._landingActive) return
        this.verticalIcons.select('filePanel')
        // Open the File Explorer's Create Workspace dialog — it has the TRON
        // template dropdown (Default / SimpleStorage / TRC20 / TRC721 / …) — so
        // the user picks a template, rather than silently getting an auto-named
        // empty workspace. The button appears once the panel has rendered; retry
        // briefly, then fall back to a guiding tooltip.
        let clicked = false
        for (let i = 0; i < 25; i++) {
          if (!this._landingActive) return
          const btn = document.querySelector('[data-id="workspaceCreate"]')
          if (btn) { btn.click(); clicked = true; break }
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        if (!this._landingActive) return
        if (!clicked) tooltip(uiMessage('Open the File Explorer and click the + next to Workspaces to create a new workspace.'))
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
      }
    }

    const openAiAssistant = async () => {
      try {
        await this.appManager.activatePlugin(['aiPanel'])
        const aiPanelEl = document.getElementById('ai-panel')
        const isHidden = aiPanelEl && aiPanelEl.style.display === 'none'
        if (isHidden && this.call) await this.call('aiPanel', 'hide')
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
      }
    }

    const startHomeAiTask = async (entry) => {
      try {
        await this.appManager.activatePlugin(['aiPanel'])
        const result = await this.call('aiPanel', 'startTask', {
          entryId: entry.id,
          source: 'home',
          runtimeContext: {
            tronLinkDetected: Boolean(getInjectedWallet().tronLink)
          }
        })
        if (!result || result.ok === false) {
          const parts = [result && result.summary, result && result.userAction].filter(Boolean)
          const message = parts.length ? joinUiMessages([uiMessage(result.summaryKey || result.summary || '', result.summaryValues || {}), uiMessage(result.userAction || '')]) : null
          tooltip(message || uiMessage('The AI task could not be started.'))
          addNotification('AI task needs attention', message || uiMessage('Open AI Assistant settings and review the task prerequisites.'), 'warning')
          return
        }
        tooltip(uiMessage('{title} started in AI Assistant.', { title: uiMessage(entry.title) }))
        addNotification('AI task started', uiMessage('{title} now uses the shared Task Runtime and approval policy.', { title: uiMessage(entry.title) }))
      } catch (error) {
        const message = error && error.message ? uiErrorMessage(error) : uiMessage('Unable to start the AI task.')
        tooltip(message)
        addNotification('AI task unavailable', message, 'warning')
      }
    }

    const refreshHomeSection = (dataId, renderFn) => {
      const el = container && container.querySelector(`[data-id="${dataId}"]`)
      if (el) yo.update(el, renderFn())
    }

    // A connect/disconnect from ANY surface (the header menu in particular)
    // must refresh this panel too: its own flows call refreshHomeSection
    // directly, but a header-menu Disconnect only dispatched the event — the
    // Home button then kept advertising "Reconnect GitHub" against an empty
    // token store until a full reload.
    if (this._onGithubConnectionChanged) {
      window.removeEventListener('tronideGithubConnectionChanged', this._onGithubConnectionChanged)
    }
    this._onGithubConnectionChanged = () => {
      if (!this._landingActive) return
      if (!githubSessionState.connected) githubSessionState.installation = null
      else refreshGithubInstallation()
      try { refreshHomeSection('landingGithubTokenPanel', renderGithubTokenPanel) } catch (error) { console.debug('[home] github panel refresh failed', error) }
    }
    window.addEventListener('tronideGithubConnectionChanged', this._onGithubConnectionChanged)
    if (this._onGithubAccessReturn) {
      window.removeEventListener('focus', this._onGithubAccessReturn)
      document.removeEventListener('visibilitychange', this._onGithubAccessReturn)
    }
    this._onGithubAccessReturn = () => {
      if (this._landingActive && githubAccessReturnPending && document.visibilityState === 'visible') refreshGithubInstallation(true)
    }
    window.addEventListener('focus', this._onGithubAccessReturn)
    document.addEventListener('visibilitychange', this._onGithubAccessReturn)

    const openAdvancedTools = () => {
      if (advancedToolsState.open) return
      advancedToolsState.open = true
      window.localStorage.setItem('tronide.home.advancedToolsOpen', 'true')
      refreshHomeSection('landingAdvancedToolsPanel', renderAdvancedToolsPanel)
    }

    const toggleAdvancedTools = () => {
      advancedToolsState.open = !advancedToolsState.open
      window.localStorage.setItem('tronide.home.advancedToolsOpen', String(advancedToolsState.open))
      refreshHomeSection('landingAdvancedToolsPanel', renderAdvancedToolsPanel)
    }

    const toggleLayoutControl = (kind) => {
      let button = null
      if (kind === 'side') button = document.querySelector("[data-id='headerToggleSidePanel']")
      if (kind === 'bottom') button = document.querySelector("[data-id='headerToggleBottomPanel']")
      if (kind === 'ai') button = document.querySelector("[data-id='headerToggleAiPanel']")
      if (button) {
        button.click()
        const labels = { side: 'Side panel', bottom: 'Terminal', ai: 'AI panel' }
        addNotification('Layout', uiMessage('{panel} toggled.', { panel: uiMessage(labels[kind] || 'Panel') }))
      }
    }

    const isElementCollapsed = (element) => {
      return element && (element.style.display === 'none' || element.style.height === '0px' || element.offsetWidth === 0 || element.offsetHeight === 0)
    }

    const resetLayoutControls = () => {
      const side = document.getElementById('side-panel')
      const terminalContainer = document.querySelector("[data-id='terminalContainer']")
      const terminalPanel = terminalContainer && terminalContainer.parentElement
      const ai = document.getElementById('ai-panel')
      if (isElementCollapsed(side)) toggleLayoutControl('side')
      if (isElementCollapsed(terminalPanel)) toggleLayoutControl('bottom')
      if (isElementCollapsed(ai)) toggleLayoutControl('ai')
      // Layout reset restores the PANELS only. It intentionally does not touch
      // the active workspace — say so, since "default workspace view" wrongly
      // read as "switch back to the default workspace". To change workspace,
      // use the Workspaces dropdown.
      const message = uiMessage('Default panel layout restored. Workspace unchanged.')
      tooltip(message)
      addNotification('Layout reset', message, 'info')
    }

    const exportWorkspaceForGit = async () => {
      const exported = await downloadFiles()
      if (exported) {
        addNotification('Workspace exported', uiMessage('Workspace ZIP downloaded.'), 'info')
      }
    }

    const exportWorkspaceBundle = async () => {
      try {
        if (typeof fileManager.exportWorkspaceBundle !== 'function') throw new Error('Portable workspace hand-off is unavailable in this build.')
        const bundle = await fileManager.exportWorkspaceBundle()
        const safeName = workspaceDownloadName(bundle?.manifest?.workspaceName)
        const payload = JSON.stringify({ manifest: bundle.manifest, files: bundle.files }, null, 2)
        saveBlobAs(new Blob([payload], { type: 'application/json;charset=utf-8' }), `tronide-workspace-${safeName}.json`)
        const skipped = Array.isArray(bundle.warnings) ? bundle.warnings.length : 0
        const message = workspaceExportUiMessage(bundle, uiMessage('Workspace backup downloaded: {count} text file(s), {skipped} excluded item(s).', { count: bundle.manifest.fileCount, skipped }))
        tooltip(message)
        addNotification('Workspace hand-off exported', message, 'info')
      } catch (error) {
        const message = homeActionErrorMessage(error)
        tooltip(message)
        addNotification('Workspace hand-off unavailable', message, 'warning')
      }
    }

    // Keep the complete project hand-off opt-in and explicit.  The source-only
    // hand-off above remains the fast path; this dialog lets users decide if
    // generated outputs or local replay state should travel with the project.
    // Optional payloads are still data-only: export never runs scripts, signs,
    // broadcasts, or uploads anything.
    const getLastCompilationCompiler = () => {
      try {
        const artefacts = globalRegistry.get('compilersartefacts')?.api
        return projectCompilerContext(artefacts?.get?.('__last'))
      } catch (error) {
        return null
      }
    }

    const exportProjectBundle = async () => {
      if (typeof fileManager.exportProjectBundle !== 'function') {
        tooltip(uiMessage('Complete project hand-off is unavailable in this build.'))
        return
      }
      const includeArtifacts = yo`<input type="checkbox" data-id="landingProjectBundleIncludeArtifacts" checked />`
      const includeVmSnapshot = yo`<input type="checkbox" data-id="landingProjectBundleIncludeVmSnapshot" />`
      const includeRecorder = yo`<input type="checkbox" data-id="landingProjectBundleIncludeRecorder" />`
      const includeDelivery = yo`<input type="checkbox" data-id="landingProjectBundleIncludeDelivery" />`
      const includeVerification = yo`<input type="checkbox" data-id="landingProjectBundleIncludeVerification" />`
      const body = yo`
        <div data-id="landingProjectBundleExportOptions">
          <div>${i18nText('The complete project hand-off keeps source and build context together for local reproduction.')}</div>
          <div class="small text-muted mt-1">${i18nText('Nothing is uploaded or executed. Generated files and replay data remain data-only until you explicitly use them.')}</div>
          <label class="d-block mt-3"><span class="mr-2">${includeArtifacts}</span>${i18nText('Include generated artifacts (optional)')}</label>
          <label class="d-block"><span class="mr-2">${includeVmSnapshot}</span>${i18nText('Include the latest VM snapshot (optional)')}</label>
          <label class="d-block"><span class="mr-2">${includeRecorder}</span>${i18nText('Include the current Recorder journal (optional)')}</label>
          <label class="d-block"><span class="mr-2">${includeDelivery}</span>${i18nText('Include the local DApp delivery index (optional)')}</label>
          <label class="d-block"><span class="mr-2">${includeVerification}</span>${i18nText('Include verification history from this browser (all projects)')}</label>
        </div>`
      modalDialog('Export complete project hand-off', body, {
        label: 'Export',
        fn: async () => {
          const missing = []
          const reproduction = []
          const options = {
            includeArtifacts: Boolean(includeArtifacts.checked),
            compiler: getLastCompilationCompiler()
          }
          if (!options.compiler) reproduction.push('Compile the source with the matching Solidity version before reproducing the project.')
          try {
            if (includeVmSnapshot.checked) {
              const result = await this.call('udapp', 'aiExportVMSnapshot')
              if (result?.snapshot) options.vmSnapshot = result.snapshot
              else missing.push('VM snapshot (none available)')
            }
          } catch (error) {
            missing.push('VM snapshot (could not be read)')
            reproduction.push('Open Deploy & Run and export a local VM snapshot separately if needed.')
          }
          try {
            if (includeRecorder.checked) {
              const result = await this.call('udapp', 'aiRecordingInfo')
              if (result?.recordingSnapshot) options.recorder = result.recordingSnapshot
              else missing.push('Recorder journal (none available)')
            }
          } catch (error) {
            missing.push('Recorder journal (could not be read)')
            reproduction.push('Open Deploy & Run and save the Recorder scenario before reproducing the project.')
          }
          try {
            if (includeDelivery.checked) {
              const result = await this.call('udapp', 'aiInspectDappProject', { all: true })
              if (result?.projects?.some(project => project.ok)) {
                const projects = result.projects.filter(project => project.ok).map(({ dir, summary, delivery }) => ({ dir, summary, delivery }))
                options.delivery = { kind: 'tronide-dapp-delivery-index', ...projects[0], projects }
                if (!result.ok) missing.push('DApp delivery index (some projects are invalid)')
              } else missing.push('DApp delivery index (not available)')
            }
          } catch (error) {
            missing.push('DApp delivery index (could not be read)')
            reproduction.push('Open Deploy & Run and inspect the generated DApp before reproducing the project.')
          }
          try {
            if (includeVerification.checked) {
              const result = await this.call('contractVerification', 'aiListVerificationHistory', { limit: 50 })
              if (result?.ok) options.verification = { kind: 'tronide-verification-index', scope: 'local-history', requiresRecheck: true, entries: result.entries || [] }
              else missing.push('Verification index (not available)')
            }
          } catch (error) {
            missing.push('Verification index (could not be read)')
            reproduction.push('Open Contract Verification and save a local verification task before reproducing the project.')
          }
          options.missing = missing
          options.reproduction = reproduction
          try {
            const bundle = await fileManager.exportProjectBundle(options)
            const safeName = workspaceDownloadName(bundle?.manifest?.workspaceName)
            const payload = JSON.stringify(bundle, null, 2)
            saveBlobAs(new Blob([payload], { type: 'application/json;charset=utf-8' }), `tronide-project-${safeName}.json`)
            const manifest = bundle.manifest || {}
            const completeness = uiMessage(manifest.completeness === 'complete' ? 'complete' : 'incomplete')
            const artifactCount = Array.isArray(manifest.artifacts) ? manifest.artifacts.length : 0
            const componentCount = Object.values(manifest.components || {}).filter((item) => item?.present).length
            // notificationFields serializes nested descriptors as stable English
            // keys and values; the saved notification can retranslate later.
            const message = workspaceExportUiMessage(bundle, uiMessage('Project hand-off downloaded ({completeness}; {files} source file(s), {artifacts} artifact(s), {components} optional component(s)).', { completeness, files: manifest.source?.fileCount || 0, artifacts: artifactCount, components: componentCount }))
            tooltip(message)
            addNotification('Project hand-off exported', message, 'info')
          } catch (error) {
            const message = homeActionErrorMessage(error)
            tooltip(message)
            addNotification('Project hand-off unavailable', message, 'warning')
          }
        }
      }, { label: 'Cancel', fn: () => {} })
    }

    const importProjectBundle = async () => {
      try {
        if (typeof fileManager.previewProjectBundle !== 'function' || typeof fileManager.importProjectBundle !== 'function') throw new Error('Complete project hand-off is unavailable in this build.')
        if (typeof fileManager._getReviewModeState === 'function' && fileManager._getReviewModeState()?.enabled) throw new Error('Review mode is enabled. Import into a workspace copy or disable Review mode first.')
      } catch (error) {
        tooltip(homeActionErrorMessage(error))
        return
      }

      const fileInput = document.createElement('input')
      fileInput.type = 'file'
      fileInput.accept = 'application/json,.json'
      fileInput.setAttribute('data-id', 'landingProjectBundleFileInput')
      fileInput.style.display = 'none'
      document.body.appendChild(fileInput)
      const cleanup = () => { fileInput.remove() }
      fileInput.onchange = () => {
        const file = fileInput.files && fileInput.files[0]
        if (!file) return cleanup()
        if (Number(file.size) > 64 * 1024 * 1024) {
          cleanup()
          return modalDialogCustom.alert('Project hand-off is too large', 'Choose a JSON bundle no larger than 64 MB.')
        }
        const reader = new FileReader()
        reader.onerror = () => {
          cleanup()
          modalDialogCustom.alert('Project hand-off import failed', 'The selected file could not be read.')
        }
        reader.onload = async () => {
          cleanup()
          let bundle
          try { bundle = JSON.parse(String(reader.result || '')) } catch (error) {
            return modalDialogCustom.alert('Project hand-off import failed', 'The selected file is not valid JSON.')
          }
          let preview
          try { preview = await fileManager.previewProjectBundle(bundle) } catch (error) {
            return modalDialogCustom.alert('Project hand-off import failed', i18nText(uiErrorMessage(error)))
          }
          if (!preview?.ok) return modalDialogCustom.alert('Project hand-off is not importable', (preview.errors || []).join(' ') || 'The bundle failed validation.')

          const destinationSelect = yo`
            <select class="form-control form-control-sm" data-id="landingProjectBundleDestination" aria-label="Import destination">
              <option value="new-workspace">${i18nText('New workspace (recommended)')}</option>
              <option value="active">${i18nText('Import into active workspace')}</option>
            </select>`
          const conflictSelect = yo`
            <select class="form-control form-control-sm" id="landingProjectBundleConflict" data-id="landingProjectBundleConflict">
              <option value="skip">${i18nText('Skip existing files')}</option>
              <option value="replace">${i18nText('Replace existing files')}</option>
            </select>`
          const restoreArtifacts = yo`<input type="checkbox" data-id="landingProjectBundleRestoreArtifacts" />`
          const restoreComponents = yo`<input type="checkbox" data-id="landingProjectBundleRestoreComponents" />`
          const workspaceNameInput = yo`<input class="form-control form-control-sm mt-1" id="landingProjectBundleWorkspaceName" data-id="landingProjectBundleWorkspaceName" data-i18n-placeholder="Optional workspace name" placeholder="Optional workspace name" maxlength="80" />`
          const fileCount = preview.summary?.fileCount || preview.source?.summary?.fileCount || 0
          const artifactCount = preview.summary?.artifactCount || 0
          const componentNames = Array.isArray(preview.components) ? preview.components : []
          const missing = Array.isArray(preview.missing) ? preview.missing : []
          const reproduction = Array.isArray(preview.reproduction) ? preview.reproduction : []
          const fileLines = (preview.source?.files || []).slice(0, 80).map((item) => yo`
            <div class="small text-truncate" title="${item.targetPath}">+ ${item.targetPath} · ${i18nText('{count} characters', { count: item.chars })}</div>`)
          const body = yo`
            <div data-id="landingProjectBundlePreview">
              <div>${i18nText('Project hand-off from workspace "{value}".', { value: preview.manifest?.workspaceName || 'unknown' })}</div>
              <div class="small text-muted mt-1">${i18nText('{files} source file(s), {artifacts} generated artifact(s); status: {status}.', { files: fileCount, artifacts: artifactCount, status: uiMessage(preview.complete ? 'complete' : 'incomplete') })}</div>
              <div class="border rounded p-2 mt-2">
                <div><strong>${i18nText('Destination')}</strong></div>
                ${destinationSelect}
                <label class="small font-weight-bold mt-2 d-block" for="landingProjectBundleWorkspaceName">${i18nText('Workspace name (optional)')}</label>
                ${workspaceNameInput}
                <label class="small font-weight-bold mt-2 d-block" for="landingProjectBundleConflict">${i18nText('Conflict policy for active workspace')}</label>
                ${conflictSelect}
                <label class="small d-block mt-2"><span class="mr-2">${restoreArtifacts}</span>${i18nText('Persist generated artifacts in the safe hand-off layer (optional)')}</label>
                <label class="small d-block"><span class="mr-2">${restoreComponents}</span>${i18nText('Persist VM, Recorder, delivery, and verification metadata (optional)')}</label>
              </div>
              ${fileLines.length ? yo`<div class="border rounded p-2 mt-2" style="max-height: 180px; overflow-y: auto;">${fileLines}</div>` : ''}
              ${preview.warnings?.length ? yo`<div class="small text-warning mt-2" data-id="landingProjectBundleWarnings" style="max-height: 120px; overflow-y: auto; overflow-wrap: anywhere;">${preview.warnings.map(message => yo`<div>${workspaceBundleError(message)}</div>`)}</div>` : ''}
              ${missing.length ? yo`<div class="small text-warning mt-2"><strong>${i18nText('Missing:')}</strong> ${missing.map(message => yo`<div>${workspaceBundleError(message)}</div>`)}</div>` : ''}
              ${reproduction.length ? yo`<div class="small text-muted mt-1"><strong>${i18nText('Reproduction notes:')}</strong> ${reproduction.join(' ')}</div>` : ''}
              ${componentNames.length ? yo`<div class="small text-muted mt-1"><strong>${i18nText('Optional components:')}</strong> ${componentNames.join(', ')}</div>` : ''}
              <div class="small text-warning mt-2">${i18nText('Only validated source files and explicitly selected safe layer files are written. Artifacts, snapshots, and Recorder data remain data-only; scripts are not executed and wallet/API credentials are not included.')}</div>
            </div>`
          modalDialog('Import complete project hand-off', body, {
            label: 'Import',
            fn: async () => {
              const destination = destinationSelect.value
              const options = {
                destination,
                conflict: conflictSelect.value,
                previewId: preview.previewId
              }
              if (restoreArtifacts.checked || restoreComponents.checked) options.restoreLayers = { artifacts: Boolean(restoreArtifacts.checked), components: Boolean(restoreComponents.checked) }
              if (destination === 'new-workspace') options.workspaceName = workspaceNameInput.value
              try {
                const imported = await fileManager.importProjectBundle(bundle, options)
                if (!imported?.ok) return modalDialogCustom.alert('Project hand-off import failed', imported?.storageFull ? i18nText(importFailureMessage(imported)) : imported?.message || (imported?.errors || []).join(' ') || 'No source files were imported.')
                await fileManager.refresh(imported.written || [])
                this.verticalIcons.select('filePanel')
                const message = projectImportMessage(imported)
                tooltip(message)
                addNotification('Project hand-off imported', message, 'info')
              } catch (error) {
                modalDialogCustom.alert('Project hand-off import failed', i18nText(uiErrorMessage(error)))
              } finally {
                scheduleWorkspaceStatusRefresh()
              }
            }
          }, { label: 'Cancel', fn: () => {} })
        }
        reader.readAsText(file)
      }
      fileInput.click()
    }

    const importWorkspaceBundle = async () => {
      try {
        const review = typeof fileManager._getReviewModeState === 'function' ? fileManager._getReviewModeState() : null
        if (review?.enabled) throw new Error('Review mode is enabled. Import into a workspace copy or disable Review mode first.')
        if (typeof fileManager.previewWorkspaceBundle !== 'function' || typeof fileManager.importWorkspaceBundle !== 'function') throw new Error('Portable workspace hand-off is unavailable in this build.')
      } catch (error) {
        tooltip(homeActionErrorMessage(error))
        return
      }

      const fileInput = document.createElement('input')
      fileInput.type = 'file'
      fileInput.accept = 'application/json,.json'
      fileInput.setAttribute('data-id', 'landingWorkspaceBundleFileInput')
      fileInput.style.display = 'none'
      document.body.appendChild(fileInput)
      const cleanup = () => { fileInput.remove() }
      fileInput.onchange = () => {
        const file = fileInput.files && fileInput.files[0]
        if (!file) return cleanup()
        if (Number(file.size) > 16 * 1024 * 1024) {
          cleanup()
          return modalDialogCustom.alert('Workspace hand-off is too large', 'Choose a source-only JSON bundle no larger than 16 MB.')
        }
        const reader = new FileReader()
        reader.onerror = () => {
          cleanup()
          modalDialogCustom.alert('Workspace hand-off import failed', 'The selected file could not be read.')
        }
        reader.onload = async () => {
          cleanup()
          let bundle
          try { bundle = JSON.parse(String(reader.result || '')) } catch (error) {
            return modalDialogCustom.alert('Workspace hand-off import failed', 'The selected file is not valid JSON.')
          }
          let preview
          try { preview = await fileManager.previewWorkspaceBundle(bundle) } catch (error) {
            return modalDialogCustom.alert('Workspace hand-off import failed', i18nText(uiErrorMessage(error)))
          }
          if (!preview?.ok) return modalDialogCustom.alert('Workspace hand-off is not importable', yo`<div>${(preview.errors?.length ? preview.errors : ['The bundle failed validation.']).map(message => yo`<div>${workspaceBundleError(message)}</div>`)}</div>`)

          const conflictSelect = yo`
            <select class="form-control form-control-sm" data-id="landingWorkspaceBundleConflict" data-i18n-aria-label="Conflict policy" aria-label="Conflict policy">
              <option value="skip">${i18nText('Skip existing files')}</option>
              <option value="replace">${i18nText('Replace existing files')}</option>
            </select>`
          const fileLines = (preview.files || []).slice(0, 80).map((item) => yo`
            <div class="small text-truncate" title="${item.targetPath}">${item.conflict ? '↺' : '+'} ${item.targetPath} · ${i18nText('{count} characters', { count: item.chars })}</div>`)
          const body = yo`
            <div data-id="landingWorkspaceBundlePreview">
              <div>${i18nText('Bundle from workspace "{name}".', { name: preview.manifest?.workspaceName || 'unknown' })}</div>
              <div class="small text-muted mt-1">${i18nText('{count} file(s): {additions} addition(s), {replacements} replacement(s).', { count: preview.summary?.fileCount || 0, additions: preview.summary?.additions || 0, replacements: preview.summary?.replacements || 0 })}</div>
              <label class="small font-weight-bold mt-2 d-block" for="landingWorkspaceBundleConflict">${i18nText('Conflict policy')}</label>
              ${conflictSelect}
              <div class="border rounded p-2 mt-2" style="max-height: 220px; overflow-y: auto;">${fileLines.length ? fileLines : i18nText('No files to import.')}</div>
              ${preview.files?.length > 80 ? yo`<div class="small text-muted mt-1">${i18nText('File list truncated.')}</div>` : ''}
              ${preview.warnings?.length ? yo`<div class="small text-warning mt-2" data-id="landingWorkspaceBundleWarnings" style="max-height: 120px; overflow-y: auto; overflow-wrap: anywhere;">${preview.warnings.map(message => yo`<div>${workspaceBundleError(message)}</div>`)}</div>` : ''}
              <div class="small text-warning mt-2">${i18nText('Only validated text files are imported. Scripts are not executed. Detected credential files are excluded.')}</div>
            </div>`
          modalDialog('Import portable workspace hand-off', body, {
            label: 'Import',
            fn: async () => {
              const conflict = conflictSelect.value
              try {
                const imported = await fileManager.importWorkspaceBundle(bundle, { conflict, previewId: preview.previewId })
                if (!imported?.ok) {
                  const message = imported?.message || (imported?.errors || []).join(' ') || 'No files were imported.'
                  if (imported?.storageFull) return modalDialogCustom.alert('Workspace hand-off import failed', i18nText(importFailureMessage(imported)))
                  return modalDialogCustom.alert('Workspace hand-off import failed', imported?.journalError
                    ? yo`<div>${i18nText(message)}<div class="mt-2">${i18nText('Last error:')} ${imported.error}</div><div class="mt-2">${i18nText('The recovery journal could not be updated:')} ${imported.journalError}</div></div>`
                    : message)
                }
                await fileManager.refresh(imported.written || [])
                this.verticalIcons.select('filePanel')
                const message = uiMessage('Imported {count} file(s).', { count: imported.written?.length || 0 })
                tooltip(message)
                addNotification('Workspace hand-off imported', message, 'info')
              } catch (error) {
                modalDialogCustom.alert('Workspace hand-off import failed', i18nText(uiErrorMessage(error)))
              } finally {
                scheduleWorkspaceStatusRefresh()
              }
            }
          }, { label: 'Cancel', fn: () => {} })
        }
        reader.readAsText(file)
      }
      fileInput.click()
    }

    let recoveryReviewOpen = false
    const openWorkspaceRecovery = async () => {
      if (recoveryReviewOpen) return
      let entries
      const reviewedWorkspace = getCurrentWorkspaceName()
      try {
        // A stale acknowledgement asks the user to reopen this review. Read
        // the journal again rather than showing the same cached revision.
        entries = recoveryReviewEntries(fileManager, reviewedWorkspace)
      } catch (error) { return tooltip(uiErrorMessage(error)) }
      workspaceStatus.recovery = entries
      if (!entries.length) {
        tooltip(uiMessage('No interrupted workspace operations were found.'))
        return
      }
      let copy
      try { copy = await import(/* webpackChunkName: "workspace-recovery-copy" */ './workspace-recovery-copy') } catch (error) { return tooltip(homeActionErrorMessage(error)) }
      // The lazy handler may resolve after another click already opened a review.
      if (recoveryReviewOpen) return
      if (getCurrentWorkspaceName() !== reviewedWorkspace) return tooltip(uiMessage('The recovery record or workspace changed. Close and reopen the recovery review.'))
      const rows = entries.map((entry) => {
        const paths = Array.isArray(entry.paths) && entry.paths.length ? entry.paths.slice(0, 12).join(', ') : i18nText('No path metadata')
        const suffix = entry.paths?.length > 12 ? i18nText(uiMessage(' (+{count} more)', { count: entry.paths.length - 12 })) : ''
        const last = Array.isArray(entry.history) && entry.history.length ? entry.history[entry.history.length - 1] : null
        const errorLine = yo`<div class="small text-danger mt-1" role="alert" data-id="landingWorkspaceRecoveryError"></div>`
        const acknowledge = yo`<button class="btn btn-sm btn-outline-secondary mt-2" data-id="landingWorkspaceRecoveryAcknowledge" onclick=${async () => {
          acknowledge.disabled = true
          try {
            acknowledgeRecoveryReview(fileManager, entry, reviewedWorkspace)
            row.remove()
            await refreshWorkspaceStatus()
            if (!body.querySelector('[data-id="landingWorkspaceRecoveryEntry"]')) body.appendChild(yo`<div>${i18nText('No interrupted workspace operations were found.')}</div>`)
          } catch (error) {
            errorLine.replaceChildren(i18nText(uiErrorMessage(error)))
            acknowledge.disabled = false
          }
        }}>${i18nText('Mark as handled')}</button>`
        const row = yo`
          <div class="border rounded p-2 mb-2" data-id="landingWorkspaceRecoveryEntry">
            <div><strong>${i18nText(copy.recoveryOperation(entry))}</strong> · ${i18nText(copy.recoveryStage(entry.state || 'pending'))} / ${i18nText(entry.stage ? copy.recoveryStage(entry.stage) : uiMessage('Unknown'))}</div>
            ${!copy.hasOwnedOperation(entry) ? yo`<div class="small text-muted">${i18nText('Original operation metadata:')} ${entry.operation || ''}</div>` : ''}
            <div class="small text-muted">${i18nText('Workspace:')} ${entry.workspace || i18nText('Unknown')} · ${entry.updatedAt ? new Date(entry.updatedAt).toLocaleString() : i18nText('time unavailable')}</div>
            ${entry.destinationMissing ? yo`<div class="small text-warning mt-1" data-id="landingWorkspaceRecoveryMissing">${i18nText('Destination workspace is missing. Review this record without recreating or deleting files.')} <code>${entry.id}</code></div>` : ''}
            ${entry.workspace !== reviewedWorkspace && !entry.destinationMissing ? yo`<div class="small text-warning mt-1">${i18nText('Destination workspace was retained for recovery. Inspect it before removing files.')}</div>` : ''}
            <div class="small mt-1" data-id="landingWorkspaceRecoveryPaths">${i18nText('Paths:')} ${paths}${suffix}</div>
            ${last?.error ? yo`<div class="small text-danger mt-1">${i18nText(copy.hasOwnedError(last) ? 'Last error:' : 'Original diagnostic:')} ${i18nText(copy.recoveryError(last))}</div>` : ''}
            ${Array.isArray(last?.rollbackErrors) && last.rollbackErrors.length ? yo`<div class="small text-danger mt-1" style="overflow-wrap: anywhere;">${i18nText('Paths not rolled back:')} ${last.rollbackErrors.join(', ')}</div>` : ''}
            ${acknowledge}${errorLine}
          </div>`
        return row
      })
      const body = yo`
        <div data-id="landingWorkspaceRecoveryPreview">
          <div class="small text-warning mb-2">${i18nText('An interrupted operation is not replayed automatically. Inspect the listed files before continuing. Do not delete existing files or workspaces based only on this record.')}</div>
          <div class="small text-muted mb-2">${i18nText('Mark as handled removes only this recovery record, not files. Do this only after inspecting the listed paths.')}</div>
          ${rows}
        </div>`
      // Guard the dialog lifetime instead of a click cooldown. Home status
      // refreshes can replace its trigger while the shared cooldown is active,
      // making a visible, enabled Reopen click silently do nothing.
      recoveryReviewOpen = true
      const close = () => { recoveryReviewOpen = false }
      try { modalDialog('Workspace recovery review', body, { label: 'Close', fn: close }, { label: '', fn: close }) } catch (error) {
        close()
        tooltip(uiErrorMessage(error))
      }
    }

    const checkTronLinkReadiness = async () => {
      const injected = getInjectedWallet()
      if (!injected.tronLink) {
        const message = uiMessage('TronLink was not detected. Install or enable it, then reload.')
        addNotification('TronLink check', message, 'wallet')
        return tooltip(message)
      }
      const account = injected.tronWeb && injected.tronWeb.defaultAddress && injected.tronWeb.defaultAddress.base58
      const host = injected.tronWeb && injected.tronWeb.fullNode && injected.tronWeb.fullNode.host
      const network = /nile/i.test(host || '') ? 'Nile' : (/shasta/i.test(host || '') ? 'Shasta' : (/trongrid|api\.tronstack|api\.trongrid/i.test(host || '') ? 'Mainnet' : 'Custom node'))
      const message = account
        ? uiMessage('TronLink ready: {account} · {network}', { account, network: uiMessage(network) })
        : uiMessage('TronLink was detected, but no account is available. Unlock it and approve this site.')
      addNotification('TronLink readiness', message, 'wallet')
      // Also show a visible toast: the locked/unauthorized case only added a
      // (silent) bell notification, so an explicit "check" click looked like
      // nothing happened.
      tooltip(message)
    }

    const isPluginActive = (pluginName) => pluginName ? this.appManager.actives.includes(pluginName) : false

    const togglePluginCard = async (pluginName, title) => {
      if (!pluginName) return
      try {
        if (isPluginActive(pluginName)) {
          await this.appManager.deactivatePlugin(pluginName)
          this._pluginActionEpoch[pluginName] = (this._pluginActionEpoch[pluginName] || 0) + 1
          addNotification('Plugin deactivated', uiMessage(title))
        } else {
          await this.appManager.activatePlugin(pluginName)
          this._pluginActionEpoch[pluginName] = (this._pluginActionEpoch[pluginName] || 0) + 1
          addNotification('Plugin activated', uiMessage(title))
        }
        refreshHomeSection('landingMostUsedPlugins', renderMostUsedPlugins)
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
      }
    }

    const openContractVerification = async (showChecklist = false) => {
      try {
        openAdvancedTools()
        const alreadyOpen = isPluginActive('contractVerification')
        // Activating an already-active plugin does not reliably settle for every
        // plugin implementation. The Home action gate stays busy until this
        // promise resolves, so an unnecessary second activation can leave the
        // whole card aria-disabled indefinitely. Activate only when necessary,
        // then always select the existing instance. A reactivated plugin can
        // remain measurable in the detached side-panel stack even while File
        // Explorer is selected, so DOM dimensions cannot prove it is open.
        if (!alreadyOpen) {
          await this.appManager.activatePlugin('contractVerification')
        }
        // App-manager activation can publish its active/icon state one turn
        // before the side-panel host has linked the re-created view. Retry the
        // idempotent selection for a few bounded turns so Home never looks
        // clickable yet silently leaves File Explorer selected.
        for (const delay of [0, 50, 150, 300]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
          this.verticalIcons.select('contractVerification')
          const view = document.querySelector('[data-id="contractVerificationPlugin"]')
          if (view && view.parentElement && view.parentElement.style.display === 'flex') break
        }
        if (showChecklist) await this.call('contractVerification', 'showChecklist')
        else if (alreadyOpen) tooltip(uiMessage('Contract Verification is already open.'))
        else addNotification('Contract verification', uiMessage('Verification panel opened.'))
      } catch (error) {
        console.log(error)
        tooltip(homeActionErrorMessage(error))
      }
    }

    const renderOnboarding = () => yo`
      <section class=${css.onboardingGrid} data-id="landingRemix220Onboarding">
        <div class=${css.panel}>
          <div class=${css.panelHead}>
            <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>${projectLogo}</span> ${i18nText('Learn. Explore. Create.')}</h3>
            <span class=${css.panelMore}>${i18nText('First Time? Start Here!')}</span>
          </div>
          <div class=${css.resourceList}>
            <a class=${css.resourceRow} data-id="landingDocumentationButton" target="_blank" rel="noopener noreferrer" href="https://developers.tron.network/">
              <span class=${css.resourceIcon}>📘</span><span class=${css.resourceLabel}>${i18nText('Documentation')}</span><span class=${css.resourceArrow}>→</span>
            </a>
            <a class=${css.resourceRow} data-id="landingWebsiteButton" target="_blank" rel="noopener noreferrer" href="https://tronide.io/">
              <span class=${css.resourceIcon}>🌐</span><span class=${css.resourceLabel}>${i18nText('Website')}</span><span class=${css.resourceArrow}>→</span>
            </a>
            <a class=${css.resourceRow} data-id="landingDesktopDownloadButton" target="_blank" rel="noopener noreferrer" href="https://github.com/tronweb3/TronIDE">
              <span class=${css.resourceIcon}>⬇</span><span class=${css.resourceLabel}>${i18nText('Download TronIDE Desktop / source builds')}</span><span class=${css.resourceArrow}>→</span>
            </a>
          </div>
          <div class=${css.starterStrip}>
            <button class=${css.quickStartCard} data-id="landingCreateWorkspaceButton" onclick=${(event) => runHomeAction(event, 'create-workspace', createWorkspaceFromHome)}>
              <div class=${css.quickStartIcon}>${renderPlusIcon()}</div>
              <div class=${css.quickStartCardTitle}>${i18nText('Prepare Workspace')}</div>
              <div class=${css.quickStartCardDesc}>${i18nText('Create a clean workspace before compiling, testing, and deploying TRON contracts.')}</div>
            </button>
            <button class=${css.quickStartCard} data-id="landingDappStarterCard" onclick=${(event) => runHomeAction(event, 'choose-template', chooseTemplateFile)}>
              <div class=${css.quickStartIcon}>⌁</div>
              <div class=${css.quickStartCardTitle}>${i18nText('Start building a TRON DApp')}</div>
              <div class=${css.quickStartCardDesc}>${i18nText('Start from TVM-safe TRON templates for deployment, transactions, and local bytecode verification.')}</div>
            </button>
          </div>
        </div>
        <div class=${css.workspaceTile} data-id="landingFirstTimeStartHere">
          <div class=${css.workspaceTileTitle}><span class=${css.panelHeadIcon}>?</span> ${i18nText('First Time? Start Here!')}</div>
          <div class=${css.fileDesc}>${i18nText('Start with TRON docs, a clean workspace, and TVM-safe templates.')}</div>
          <button class=${css.loadChip} data-i18n-aria-label="Create workspace" aria-label="Create workspace" onclick=${(event) => runHomeAction(event, 'create-workspace', createWorkspaceFromHome)}>${i18nText('Prepare workspace')}</button>
          <button class=${css.loadChip} data-i18n-aria-label="Open TRON DApp template" aria-label="Open TRON DApp template" onclick=${(event) => runHomeAction(event, 'choose-template', chooseTemplateFile)}>${i18nText('Open TRON DApp template')}</button>
        </div>
      </section>
    `

    const pluginCardIcons = {
      contractVerification: 'fas fa-shield-alt',
      solidityStaticAnalysis: 'fas fa-microscope',
      pluginManager: 'fas fa-book'
    }
    const renderPluginCard = (dataId, toggleId, pluginName, title, maintainer, description, actionLabel, action) => {
      // No pluginName => this card isn't a plugin (e.g. the template picker):
      // don't show an "ON" badge or an Activate/Deactivate toggle for it.
      const active = pluginName ? isPluginActive(pluginName) : false
      const iconClass = pluginCardIcons[pluginName] || 'fas fa-cube'
      const openActionKey = `plugin-open:${dataId}:${pluginName ? (this._pluginActionEpoch[pluginName] || 0) : 0}`
      return yo`
      <div class=${css.pluginCard} data-id=${dataId} onclick=${(event) => runHomeAction(event, openActionKey, action)}>
        ${active ? yo`<span class=${css.pluginTag} data-id=${toggleId}>${i18nText('ON')}</span>` : null}
        <div class=${css.pluginIcon}><i class=${iconClass}></i></div>
        <div class=${css.pluginName}>${i18nText(title)}</div>
        <div class=${css.fileDesc}>${i18nText('Maintained by {name}', { name: maintainer })}</div>
        <div class=${css.quickStartCardDesc}>${i18nText(description)}</div>
        <div class=${css.loadChips}>
          <button type="button" class=${css.loadChip} data-i18n-aria-label=${actionLabel} aria-label=${actionLabel} onclick=${(event) => { event.stopPropagation(); return runHomeAction(event, openActionKey, action) }}>${i18nText(actionLabel)}</button>
          ${pluginName ? yo`<button type="button" class=${css.loadChip} onclick=${(event) => { event.stopPropagation(); return runHomeAction(event, `plugin-toggle:${pluginName}:${active ? 'deactivate' : 'activate'}:${this._pluginActionEpoch[pluginName] || 0}`, () => togglePluginCard(pluginName, title)) }} onkeydown=${(event) => event.stopPropagation()}>${active ? i18nText('Deactivate') : i18nText('Activate')}</button>` : ''}
        </div>
      </div>
      `
    }

    const renderMostUsedPlugins = () => yo`
      <section class=${css.panel} data-id="landingMostUsedPlugins">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>🔥</span> ${i18nText('Most used plugins')}</h3>
          <span class="${css.panelMore} ${css.panelMoreClickable}" data-id="landingExploreAllPluginsButton" role="button" tabindex="0" data-i18n-aria-label="Open all plugins" aria-label="Open all plugins" onclick=${(event) => runHomeAction(event, 'plugin-manager', startPluginManager)} onkeydown=${(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            return runHomeAction(event, 'plugin-manager', startPluginManager)
          }}>${i18nText('Explore all plugins →')}</span>
        </div>
        <div class=${css.pluginGrid}>
          ${pluginCards.map((card) => renderPluginCard(...card))}
        </div>
      </section>
    `

    const renderAiTaskCardsPanel = () => yo`
      <section class="${css.panel} ${css.aiTaskPanel}" data-id="landingAiTaskCards">
        <div class=${css.panelHead}>
          <div>
            <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>✦</span> ${i18nText('TRON AI tasks')}${helpTooltip('Run guided AI workflows with the same approvals and local history as AI chat.', { dataId: 'homeAITasksHelp' })}</h3>
          </div>
        </div>
        <div class=${css.aiTaskGrid} data-i18n-aria-label="TRON AI task cards" aria-label="TRON AI task cards">
          ${HOME_AI_TASK_ENTRIES.map((entry) => {
            const card = yo`
            <button class=${css.aiTaskCard} data-id=${entry.dataId} aria-label=${entry.title} onclick=${(event) => runHomeAction(event, `ai-task:${entry.id}`, () => startHomeAiTask(entry))}>
              <div class=${css.aiTaskCardTop}>
                <span class=${css.aiTaskCardIcon} aria-hidden="true">${entry.iconClass ? yo`<i class=${entry.iconClass}></i>` : entry.icon}</span>
                <span class=${css.quickStartCardTitle}>${i18nText(entry.title)}</span>
              </div>
              <div class=${css.quickStartCardDesc}>${i18nText(entry.description)}</div>
              <div class=${css.aiTaskMeta}>
                <div class=${css.aiTaskMetaRow}><span class=${css.aiTaskMetaLabel}>${i18nText('Network:')}</span> ${i18nText(entry.network)}</div>
                <div class=${css.aiTaskMetaRow}><span class=${css.aiTaskMetaLabel}>${i18nText('Side effects:')}</span> ${i18nText(entry.sideEffects)}</div>
                <div class=${css.aiTaskMetaRow}><span class=${css.aiTaskMetaLabel}>${i18nText('TronLink:')}</span> ${entry.requiresTronLink ? i18nText('Required') : i18nText('Not required to start')}</div>
              </div>
            </button>
          `
            bindAttribute(card, 'aria-label', uiMessage('Start AI task: {task}', { task: uiMessage(entry.title) }))
            return card
          })}
        </div>
        <details class=${css.fileDesc} data-id="landingAiWorkflowDetails">
          <summary>${i18nText('Workflow references')}</summary>
          <ul>${HOME_AI_TASK_ENTRIES.map(entry => yo`<li>${i18nText(entry.title)} — ${i18nText('Skill:')} ${entry.skillId}${entry.checklistIds.length ? i18nText(' · Checklist: {value0}', { value0: entry.checklistIds.join(', ') }) : ''}</li>`)}</ul>
        </details>
      </section>
    `

    const renderCookbookPanel = () => {
      const recipes = [
        ['TronLink readiness', 'Check the wallet, account, and network before deployment.', checkTronLinkReadiness, 'landingRecipeTronLink'],
        ['Nile deploy checklist', 'Connect TronLink, confirm Nile and feeLimit, then deploy.', startNileDeployChecklist, 'landingRecipeNileDeploy'],
        ['Contract verification', 'Compile, flatten the main contract, and prepare a local verification package.', openContractVerification, 'landingRecipeVerification']
      ]
      return yo`
        <section class=${css.panel} data-id="landingCookbookPanel">
          <div class=${css.panelHead}>
            <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>▣</span> ${i18nText('TRON cookbook')}</h3>
            <span class=${css.panelMore}>${i18nText('Static recipes')}</span>
          </div>
          <div class=${css.recipeGrid}>
            ${recipes.map((recipe) => yo`
              <button class=${css.recipeCard} data-id=${recipe[3]} onclick=${(event) => runHomeAction(event, `recipe:${recipe[3]}`, recipe[2])}>
                <div class=${css.recipeTitle}>${i18nText(recipe[0])}</div>
                <div>${i18nText(recipe[1])}</div>
              </button>
            `)}
          </div>
        </section>
      `
    }

    const renderGithubAccountStatus = () => {
      const login = githubSessionState.user && githubSessionState.user.login
      const status = yo`<span class=${css.panelMore} data-id="landingGithubAccountStatus">${login || i18nText('Not connected')}</span>`
      bindAttribute(status, 'title', login
        ? uiMessage('Connected as {login}', { login })
        : 'Not connected. GitHub credentials remain encrypted in the TronIDE BFF.')
      return status
    }

    const renderGithubTokenPanel = () => yo`
      <section class=${css.panel} data-id="landingGithubTokenPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon} data-id="landingGithubAccessIcon">${renderGithubIcon()}</span> ${i18nText('GitHub access')} ${renderGithubSafetyHint()}</h3>
          ${renderGithubAccountStatus()}
        </div>
        <div class=${css.securityNote}>${i18nText('Server-managed session')}${helpTooltip('GitHub authorization is handled by the TronIDE BFF. This browser receives only a revocable TronIDE session; it never receives or stores the GitHub access token.', { dataId: 'githubSessionHelp' })}</div>
        ${!githubSessionState.connected ? yo`<div class=${css.fileDesc} data-id="landingGithubConnectionHint">${i18nText('Connect GitHub to import or commit repository files.')}</div>` : ''}
        <div class=${css.loadChips}>
          <button class=${css.loadChip} data-id="landingGithubOAuthConnect" onclick=${(event) => runHomeAction(event, 'github-oauth-connect', connectGithubOAuth)}>${githubSessionState.connected ? i18nText('Reconnect GitHub') : i18nText('Connect to GitHub')}</button>
          ${githubSessionState.connected && (!githubSessionState.installation || githubSessionState.installation.required) ? yo`<button class=${css.loadChip} data-id="landingGithubAppInstall" onclick=${(event) => runHomeAction(event, 'github-app-install', configureGithubRepositories)}>${!githubSessionState.installation ? i18nText('Check repository access') : githubSessionState.installation.installed ? i18nText('Manage repository access') : i18nText('Grant repository access')}</button>` : ''}
          <button class=${css.loadChip} data-id="landingGithubTokenImport" disabled=${!githubSessionState.connected} data-i18n-title=${githubSessionState.connected ? 'Import a file from an authorized GitHub repository.' : 'Connect GitHub first.'} onclick=${(event) => runHomeAction(event, 'github-token-import', importGithubFileWithToken)}>${i18nText('Import private file')}</button>
          <button class=${css.loadChip} data-id="landingGithubTokenCommit" disabled=${!githubSessionState.connected} data-i18n-title=${githubSessionState.connected ? 'Commit the open file to an authorized GitHub repository.' : 'Connect GitHub first.'} onclick=${(event) => runHomeAction(event, 'github-token-commit', commitCurrentFileToGithub)}>${i18nText('Commit current file')}</button>
          ${githubSessionState.connected ? yo`<button class=${css.loadChip} data-id="landingGithubTokenDisconnect" onclick=${(event) => runHomeAction(event, 'github-token-disconnect', clearGithubSession)}>${i18nText('Disconnect')}</button>` : ''}
        </div>
      </section>
    `

    const renderLayoutControlsPanel = () => yo`
      <section class=${css.panel} data-id="landingLayoutControlsPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>📐</span> ${i18nText('Layout controls')}</h3>
          <button class=${css.loadChip} data-id="landingLayoutReset" onclick=${(event) => runHomeAction(event, 'layout-reset', resetLayoutControls)}>${i18nText('Reset')}</button>
        </div>
        <div class=${css.loadChips}>
          <button class=${css.loadChip} data-id="landingLayoutToggleSidePanel" onclick=${(event) => runHomeAction(event, 'layout-toggle-side', () => toggleLayoutControl('side'))}>${i18nText('Toggle Side Panel')}</button>
          <button class=${css.loadChip} data-id="landingLayoutToggleTerminal" onclick=${(event) => runHomeAction(event, 'layout-toggle-bottom', () => toggleLayoutControl('bottom'))}>${i18nText('Toggle Terminal')}</button>
          <button class=${css.loadChip} data-id="landingLayoutToggleAiPanel" onclick=${(event) => runHomeAction(event, 'layout-toggle-ai', () => toggleLayoutControl('ai'))}>${i18nText('Toggle AI Panel')}</button>
        </div>
      </section>
    `

    const renderWorkspaceHealthPanel = () => yo`
      <section class=${css.panel} data-id="landingWorkspaceHealthPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>💚</span> ${i18nText('Workspace health')}</h3>
          <span class=${css.panelMore}>${i18nText('Live status')}</span>
        </div>
        <div class=${css.resourceList}>
          <div class=${css.resourceRow}>
            <span class=${css.resourceIcon}>📄</span>
            <span class=${css.resourceLabel}>${i18nText('Files:')}</span>
            <span class=${css.resourceArrow} style="font-weight:700; color:var(--text);">${Number.isInteger(workspaceStatus.files) ? workspaceStatus.files : 0}</span>
          </div>
          <div class=${css.resourceRow}>
            <span class=${css.resourceIcon}>⚖</span>
            <span class=${css.resourceLabel} data-id="landingHealthContracts">${i18nText('Solidity contracts:')}</span>
            <span class=${css.resourceArrow} style="font-weight:700; color:${workspaceStatus.contracts > 0 ? 'var(--home-success)' : 'var(--text)'};">
              ${Number.isInteger(workspaceStatus.contracts) ? workspaceStatus.contracts : 0} ${workspaceStatus.contracts > 0 ? '✓' : '✗'}
            </span>
          </div>
          <div class=${css.resourceRow}>
            <span class=${css.resourceIcon}>📝</span>
            <span class=${css.resourceLabel} data-id="landingHealthReadme">${i18nText('README:')}</span>
            <span class=${css.resourceArrow} style="font-weight:700; color:${workspaceStatus.readme ? 'var(--home-success)' : 'var(--text)'};">
              ${workspaceStatus.readme ? i18nText('Present ✓') : i18nText('Missing ✗')}
            </span>
          </div>
          <div class=${css.resourceRow}>
            <span class=${css.resourceIcon}>↻</span>
            <span class=${css.resourceLabel} data-id="landingHealthRecovery">${i18nText('Interrupted operations:')}</span>
            ${workspaceStatus.recovery.length
              ? yo`<button class=${css.statusPill} data-id="landingWorkspaceRecoveryReview" onclick=${openWorkspaceRecovery}>${i18nText('{count} review needed', { count: workspaceStatus.recovery.length })}</button>`
              : yo`<span class=${css.resourceArrow} style="font-weight:700; color:var(--home-success);" data-id="landingWorkspaceRecoveryNone">${i18nText('None ✓')}</span>`}
          </div>
        </div>
      </section>
    `

    const renderMigrationPanel = () => yo`
      <section class=${css.panel} data-id="landingMigrationPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>⇄</span> ${i18nText('Legacy workspace migration')}</h3>
          <span class=${css.panelMore}>${i18nText('Compatibility')}</span>
        </div>
        <div class=${css.fileDesc}>${i18nText('Move legacy browser files into a new active workspace. No transaction is sent.')}</div>
        <div class=${css.loadChips}>
          <button class=${css.loadChip} data-id="landingMigrateWorkspace" onclick=${(event) => runHomeAction(event, 'workspace-migration', migrateWorkspace)}>${i18nText('Migrate legacy files')}</button>
        </div>
      </section>
    `

    const renderGitWorkflowPanel = () => yo`
      <section class=${css.panel} data-id="landingGitWorkflowPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>🔀</span> ${i18nText('Git workflow')}</h3>
          <span class=${css.panelMore}>${i18nText('Beta')}</span>
        </div>
        <div class=${css.fileDesc}>${i18nText('Initialize, commit, branch, sync with GitHub, or export a source-only or complete project hand-off.')}</div>
        <div class=${css.loadChips}>
          <button class=${css.loadChip} data-id="landingGitPrepare" onclick=${(event) => runHomeAction(event, 'git-export', exportWorkspaceForGit)}>${i18nText('Export workspace ZIP')}</button>
          <button class=${css.loadChip} data-id="landingWorkspaceBundleExport" onclick=${(event) => runHomeAction(event, 'workspace-bundle-export', exportWorkspaceBundle)}>${i18nText('Export portable hand-off')}</button>
          <button class=${css.loadChip} data-id="landingWorkspaceBundleImport" onclick=${(event) => runHomeAction(event, 'workspace-bundle-import', importWorkspaceBundle)}>${i18nText('Import portable hand-off')}</button>
          <button class=${css.loadChip} data-id="landingProjectBundleExport" onclick=${(event) => runHomeAction(event, 'project-bundle-export', exportProjectBundle)}>${i18nText('Export complete project')}</button>
          <button class=${css.loadChip} data-id="landingProjectBundleImport" onclick=${(event) => runHomeAction(event, 'project-bundle-import', importProjectBundle)}>${i18nText('Import complete project')}</button>
          <button class=${css.loadChip} data-id="landingGitOpenPanel" onclick=${(event) => runHomeAction(event, 'git-open', openGitPanel)}>${i18nText('Open Git Panel')}</button>
        </div>
      </section>
    `

    const renderAdvancedToolsPanel = () => yo`
      <section class=${css.panel} data-id="landingAdvancedToolsPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>⋯</span> ${i18nText('Advanced tools')}</h3>
          <button class=${css.loadChip} data-id="landingAdvancedToolsToggle" onclick=${(event) => runHomeAction(event, 'advanced-tools-toggle', toggleAdvancedTools)} aria-expanded=${advancedToolsState.open ? 'true' : 'false'}>${i18nText(advancedToolsState.open ? 'Hide tools' : 'Show tools')}</button>
        </div>
        <div class=${css.fileDesc}>${i18nText('Open verification, GitHub, layout, workspace, and TRON utilities.')}</div>
        ${advancedToolsState.open ? yo`
          <div class=${css.advancedToolsGrid} data-id="landingAdvancedToolsContent">
            ${renderVerificationPanel()}
            ${renderGithubTokenPanel()}
            ${renderCookbookPanel()}
            ${renderLayoutControlsPanel()}
            ${renderWorkspaceHealthPanel()}
            ${renderMigrationPanel()}
            ${renderGitWorkflowPanel()}
          </div>
        ` : ''}
      </section>
    `

    const renderPrimaryActions = () => {
      const wallet = walletQuickAction()
      return yo`<section class="${css.panel} ${css.primaryActionsPanel}" data-id="landingPrimaryActionsPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>▣</span> ${i18nText('Start building')}</h3>
        </div>
        <div class="${css.quickStartGrid} ${css.primaryActionsGrid}" data-i18n-aria-label="Quick actions" aria-label="Quick actions">
          <button class=${css.quickStartCard} data-id="quickStartCreateContract" onclick=${(event) => runHomeAction(event, 'create-contract', createNewFile)}>
            <div class=${css.quickStartIcon}>${renderPlusIcon()}</div>
            <div class=${css.quickStartCardTitle}>${i18nText('Create Contract')}</div>
            <div class=${css.quickStartCardDesc}>${i18nText('Create a Solidity file in this workspace.')}</div>
          </button>
          <button class=${css.quickStartCard} data-id="landingDappStarterCard" onclick=${(event) => runHomeAction(event, 'choose-template', chooseTemplateFile)}>
            <div class=${css.quickStartIcon}><i class="fas fa-file-code" aria-hidden="true"></i></div>
            <div class=${css.quickStartCardTitle}>${i18nText('Use TRON Template')}</div>
            <div class=${css.quickStartCardDesc}>${i18nText('Add a TRON starter contract to this workspace.')}</div>
          </button>
          <button class=${css.quickStartCard} data-id="landingOpenGlobalSearchButton" onclick=${(event) => runHomeAction(event, 'workspace-search', openGlobalSearch)}>
            <div class=${css.quickStartIcon}><i class="fas fa-search" aria-hidden="true"></i></div>
            <div class=${css.quickStartCardTitle}>${i18nText('Search Workspace')}</div>
            <div class=${css.quickStartCardDesc}>${i18nText('Find code and notes across this workspace.')}</div>
          </button>
          <button class=${css.quickStartCard} data-id="landingWalletConnectEntry" data-i18n-aria-label=${wallet.title} aria-label=${wallet.title} onclick=${(event) => runHomeAction(event, 'wallet-connect', connectWalletFromHome)}>
            <div class=${css.quickStartIcon}>↔</div>
            <div class=${css.quickStartCardTitle} data-id="landingWalletQuickActionTitle">${i18nText(wallet.title)}</div>
            <div class=${css.quickStartCardDesc}>${i18nText(wallet.description)}</div>
          </button>
        </div>
      </section>
      `
    }

    const renderVerificationPanel = () => yo`
      <section class=${css.panel} data-id="landingVerificationPanel">
        <div class=${css.panelHead}>
          <h3 class=${css.panelHeadTitle}><span class=${css.panelHeadIcon}>✓</span> ${i18nText('Contract Verification')}</h3>
          <span class=${css.panelMore}>${i18nText('Plugin')}</span>
        </div>
        <button class="${css.quickStartCard} ${css.verificationLaunchCard}" data-id="landingVerificationOpenPlugin" onclick=${(event) => runHomeAction(event, 'contract-verification', openContractVerification)}>
          <div class=${css.verificationLaunchTop}>
            <div class=${css.quickStartCardTitle}>${i18nText('Open verification')}</div>
            <span class=${css.resourceArrow}>→</span>
          </div>
          <div class=${css.quickStartCardDesc}>${i18nText('Prepare flattened source, compare FullNode bytecode, and review compiler settings.')}</div>
        </button>
        <div class=${css.verificationActions} data-i18n-aria-label="Contract verification links" aria-label="Contract verification links">
          <span class=${css.statusPill} data-id="landingVerificationTabLookup"><span>${i18nText('Verify against a TRON FullNode')}</span><span class=${css.statusBadge}>${i18nText('Local')}</span></span>
          <button class=${css.statusPill} data-id="landingVerificationTabVerify" onclick=${(event) => runHomeAction(event, 'contract-verification', () => openContractVerification(true))}><span>${i18nText('Verification checklist')}</span><span class=${css.statusBadge}>${i18nText('Plugin')}</span></button>
        </div>
      </section>
    `

    const renderHiddenAiHooks = () => yo`
      <div hidden aria-hidden="true">
        <span data-id="landingAiAssistantPanel">${i18nText('AI panel is provided by the outer TRON IDE AI Assistant.')}</span>
        <span data-id="landingAiPromptInput">${i18nText('Outer AI prompt is available in the AI Assistant panel.')}</span>
        <span data-id="landingAiNewChat">${i18nText('New chat opens in the outer AI Assistant panel.')}</span>
        <span data-id="landingAiActionFile">${i18nText('File action is available from Home quick actions.')}</span>
        <span data-id="landingAiActionNewWorkspace">${i18nText('Workspace action is available from Home quick actions.')}</span>
        <span data-id="landingAiActionCreateDapp">${i18nText('Create a DApp remains available from Home.')}</span>

        <span data-id="landingParityTextFeedback">${i18nText('FullNode bytecode comparison and source checklist are verified here.')}</span>
      </div>
    `

    const projectLogo = yo`<img class=${css.heroLogo} src="assets/img/tron-ide-icon.svg" alt="TRON IDE" />`
    // Return a fresh SVG node for every card render. Reusing one DOM node in
    // multiple yo templates moves it out of the first card and leaves that
    // icon container empty after a refresh (for example, when wallet state
    // changes on Home).
    const renderPlusIcon = () => yo`
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path>
      </svg>
    `
    const fileIcon = yo`
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M3 1h6l3 3v9H3V1zM9 1v3h3" stroke="currentColor" stroke-width="1.4"></path>
      </svg>
    `
    const folderIcon = yo`
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M2 3h4l1 1h5v8H2V3z" stroke="currentColor" stroke-width="1.4"></path>
      </svg>
    `
    const importProjectIcon = yo`<i class="fas fa-level-up-alt" aria-hidden="true"></i>`
    // The GitHub panel is refreshed in place after connect/disconnect. Return a
    // new node each time so yo.update cannot move the already-mounted SVG out
    // of the current panel while constructing its replacement.
    const renderGithubIcon = () => yo`
      <svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d="M10 2a8 8 0 0 0-2.5 15.6c.4.1.5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.2 1.9.9 2.4.7 0-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.5 1.1.2 1.9.1 2.1.5.5.8 1.2.8 2.1 0 3.1-1.8 3.8-3.6 4 .3.2.5.7.5 1.4v2.1c0 .2.1.5.5.4A8 8 0 0 0 10 2z"></path>
      </svg>
    `
    const pluginGridIcon = yo`
      <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M3 3h3v3H3V3zm5 0h3v3H8V3zM3 8h3v3H3V8zm5 0h3v3H8V8z" stroke="currentColor" stroke-width="1.4"></path>
      </svg>
    `
    const solidityIcon = yo`
      <img class=${css.pluginIconImg} src="assets/img/solidityLogo.webp" alt="Solidity" />
    `
    const remixdIcon = yo`<img class=${css.pluginIconImg} src="assets/img/fileManager.webp" data-i18n-alt="Remixd" alt="Remixd" />`
    const openFilesIcon = yo`<i class="far fa-folder-open" aria-hidden="true"></i>`
    const resourcesIcon = yo`<i class="far fa-file-alt" aria-hidden="true"></i>`
    const developerHubIcon = yo`<i class="fas fa-book-open" aria-hidden="true"></i>`
    const moreIcon = yo`
      <img class=${css.pluginIconImg} src="assets/img/moreLogo.webp" data-i18n-alt="More" alt="More" />
    `

    const container = yo`
      <div class="${css.homeContainer} ${themeQuality === 'dark' ? css.homeContainerDark : ''}" data-id="landingPageHomeContainer">
          <div class=${css.mainContent}>
          <div class=${css.remix220Shell} data-id="landingRemix220Shell">
            <div class=${css.remix220Content}>
              <main class=${css.remix220Main} data-id="landingRemix220Main">
                <section class=${css.heroPanel} data-id="landingRemix220Hero">
                  <div class=${css.heroEyebrow}>${projectLogo} TRON IDE · v${packageJson.version} <a class=${css.heroNotesLink} data-id="landingReleaseNotesLink" href=${RELEASE_NOTES_URL} target="_blank" rel="noopener noreferrer" data-i18n-title="Open release notes in a new tab" title="Open release notes in a new tab">${i18nText('Release Notes')}</a> · <a class=${css.heroNotesLink} data-id="landingReportIssueLink" href="https://github.com/tronweb3/TronIDE/issues" target="_blank" rel="noopener noreferrer" data-i18n-title="Report a bug or request a feature on GitHub" title="Report a bug or request a feature on GitHub">${i18nText('Report an issue')}</a></div>
                  <h1 data-id="landingHeroTitle" class=${css.heroTitle}>${i18nText('TRON Native Smart Contract IDE')}</h1>
                  <p class=${css.heroSubtitle}> ${i18nText('Compile, deploy, debug, and manage TRON smart contracts from one workspace with JavaScript VM (Tron), Injected TronWeb, and TRON-focused examples.')} </p>
                  ${renderWorkspaceStatus()}
                </section>
                ${renderPrimaryActions()}
                ${renderAiTaskCardsPanel()}
                ${renderMostUsedPlugins()}

                ${renderAdvancedToolsPanel()}
                ${renderHiddenAiHooks()}
              </main>
            </div>
          </div>
        </div>
      </div>
    `

    ;['fileAdded', 'fileRemoved', 'fileRenamed', 'fileSaved'].forEach((eventName) => {
      if (this.fileManager.events) {
        this.fileManager.events.on(eventName, scheduleWorkspaceStatusRefresh)
        this._fileEventSubscriptions.push({ emitter: this.fileManager.events, eventName, handler: scheduleWorkspaceStatusRefresh })
      }
      if (this.fileManager.on) {
        this.fileManager.on(eventName, scheduleWorkspaceStatusRefresh)
        this._fileEventSubscriptions.push({ emitter: this.fileManager, eventName, handler: scheduleWorkspaceStatusRefresh })
      }
    })
    ;['fileAdded', 'fileRemoved', 'fileRenamed', 'folderAdded'].forEach((eventName) => {
      if (workspaceProvider.event) {
        workspaceProvider.event.on(eventName, scheduleWorkspaceStatusRefresh)
        this._fileEventSubscriptions.push({ emitter: workspaceProvider.event, eventName, handler: scheduleWorkspaceStatusRefresh })
      }
    })
    // Remember the file the user last had selected. The Home tab clears
    // fileManager.currentFile, so the on-Home "Commit current file" relies on this.
    const trackSelectedFile = (file) => { if (file) this._lastSelectedFile = file }
    if (this.fileManager.events) {
      this.fileManager.events.on('currentFileChanged', trackSelectedFile)
      this._fileEventSubscriptions.push({ emitter: this.fileManager.events, eventName: 'currentFileChanged', handler: trackSelectedFile })
    }

    // Keep the "Most used plugins" cards in sync with the real plugin state.
    // Opening a plugin (e.g. "Open Verification") activates it via a path that did
    // not refresh the card, so the toggle stayed at "Activate"; clicking it then
    // deactivated the now-active plugin and left an empty side panel. Refresh the
    // cards whenever any plugin is activated/deactivated so the toggle is correct.
    if (this.appManager && this.appManager.event && this.appManager.event.on) {
      const refreshPluginCards = () => {
        if (!this._landingActive) return
        refreshHomeSection('landingMostUsedPlugins', renderMostUsedPlugins)
      }
      ;['activate', 'deactivate'].forEach((eventName) => {
        this.appManager.event.on(eventName, refreshPluginCards)
        this._fileEventSubscriptions.push({ emitter: this.appManager.event, eventName, handler: refreshPluginCards })
      })
    }

    if (this.on) {
      const handleWorkspaceChanged = () => {
        scheduleWorkspaceStatusRefresh()
      }
      ;['setWorkspace', 'createWorkspace', 'renameWorkspace', 'deleteWorkspace'].forEach((eventName) => {
        this.on('filePanel', eventName, handleWorkspaceChanged)
        // Track so onDeactivation can unsubscribe; otherwise each render()/onDeactivation cycle
        // would leak another listener and re-trigger the workspace status refresh N times.
        this._workspacePluginEventSubscriptions.push({ profile: 'filePanel', eventName })
      })
      this.on('udapp', 'environmentChanged', refreshExecutionStatus)
      this._workspacePluginEventSubscriptions.push({ profile: 'udapp', eventName: 'environmentChanged' })
    }

    const refreshWalletAction = (event) => {
      const publishedState = event && event.detail && event.detail.connected
      this._walletConnected = typeof publishedState === 'boolean' ? publishedState : hasInjectedWalletAccount()
      if (this._landingActive) {
        refreshHomeSection('landingPrimaryActionsPanel', renderPrimaryActions)
        refreshHomeSection('landingWorkspaceStatus', renderWorkspaceStatus)
      }
    }
    window.addEventListener('tronideWalletConnectionChanged', refreshWalletAction)
    this._fileEventSubscriptions.push({ emitter: window, eventName: 'tronideWalletConnectionChanged', handler: refreshWalletAction })

    const onContainerThemeChanged = (theme) => {
      if (!this._landingActive) return
      if (theme.quality === 'dark') {
        container.classList.add(css.homeContainerDark)
      } else {
        container.classList.remove(css.homeContainerDark)
      }
    }
    this._themeHandlers.push(onContainerThemeChanged)
    this._themeEvents.on('themeChanged', onContainerThemeChanged)
    refreshWorkspaceStatus()
    refreshExecutionStatus()
    refreshGithubInstallation()
    this._workspaceStatusTimers.push(setTimeout(refreshWorkspaceStatus, 500))
    this._workspaceStatusTimers.push(setTimeout(refreshWorkspaceStatus, 1200))

    return container
  }

  connectGithub () {
    if (!this._connectGithubOAuth) throw new Error('Home is still loading. Try again.')
    // Acknowledge starting the gated flow, not a completed connection. Home
    // owns its eventual feedback; the plugin queue must not time out while
    // the user is still choosing an account in the OAuth popup.
    this._connectGithubOAuth()
    return { started: true }
  }

  onDeactivation () {
    this._connectGithubOAuth = null
    this._landingActive = false
    this._homeActionGate.clear()
    if (this._autoMigrateHandler && this.appManager && this.appManager.event) {
      if (this.appManager.event.removeListener) this.appManager.event.removeListener('activate', this._autoMigrateHandler)
      else if (this.appManager.event.off) this.appManager.event.off('activate', this._autoMigrateHandler)
    }
    this._autoMigrateHandler = null
    this._autoMigrateTimers.forEach((timerId) => clearTimeout(timerId))
    this._autoMigrateTimers = []
    if (this._onGithubConnectionChanged) {
      window.removeEventListener('tronideGithubConnectionChanged', this._onGithubConnectionChanged)
      this._onGithubConnectionChanged = null
    }
    if (this._onGithubAccessReturn) {
      window.removeEventListener('focus', this._onGithubAccessReturn)
      document.removeEventListener('visibilitychange', this._onGithubAccessReturn)
      this._onGithubAccessReturn = null
    }
    window.removeEventListener('resize', this._onWindowResize)
    window.removeEventListener('click', this._onWindowClick)
    if (this._workspaceStatusTimer) {
      clearTimeout(this._workspaceStatusTimer)
      this._workspaceStatusTimer = null
    }
    this._workspaceStatusTimers.forEach((timerId) => clearTimeout(timerId))
    this._workspaceStatusTimers = []
    if (this._themeEvents && this._themeEvents.removeListener) {
      this._themeHandlers.forEach((handler) => this._themeEvents.removeListener('themeChanged', handler))
    }
    this._themeHandlers = []
    this._fileEventSubscriptions.forEach(({ emitter, eventName, handler }) => {
      if (emitter.removeListener) emitter.removeListener(eventName, handler)
      else if (emitter.off) emitter.off(eventName, handler)
      else if (emitter.removeEventListener) emitter.removeEventListener(eventName, handler)
    })
    this._fileEventSubscriptions = []
    if (this.off) {
      this._workspacePluginEventSubscriptions.forEach(({ profile, eventName }) => this.off(profile, eventName))
    }
    this._workspacePluginEventSubscriptions = []
  }
}
