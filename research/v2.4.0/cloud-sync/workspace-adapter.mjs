// Apache-2.0. Research bridge: reuse the real TronIDE source-only bundle validator.
// The wrapper keeps compiler metadata and integrity manifest inside encrypted data.
import { createWorkspaceBundle, validateWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js';
import { LIMITS, validateProject } from './protocol.mjs';
function sourceOnlyBundle(bundle) {
  const checked = validateWorkspaceBundle(bundle);
  if (!checked.ok) throw new Error('INVALID_WORKSPACE_BUNDLE');
  if (Object.keys(checked.files).length > LIMITS.files) throw new Error('TOO_MANY_CLOUD_FILES');
  // Validation covers file integrity, not arbitrary extension metadata. Rebuild
  // through the production allowlist rather than encrypting unknown fields.
  return createWorkspaceBundle({ workspaceName: checked.manifest.workspaceName,
    files: checked.files, metadata: checked.manifest.metadata, createdAt: checked.manifest.createdAt });
}
export function bundleToProject(input) {
  const bundle = sourceOnlyBundle(input);
  return validateProject({ name: bundle.manifest.workspaceName, files: [{ path: 'workspace.bundle.json', content: JSON.stringify(bundle) }] });
}
export function projectToBundle(project) {
  validateProject(project);
  if (project.files.length !== 1 || project.files[0].path !== 'workspace.bundle.json') throw new Error('INVALID_BUNDLE_CONTAINER');
  const bundle = JSON.parse(project.files[0].content);
  return sourceOnlyBundle(bundle);
}
