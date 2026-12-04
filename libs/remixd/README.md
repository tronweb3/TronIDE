# TronIDE authenticated RemixD helper

This helper connects a folder on your computer to TronIDE's **localhost**
workspace. Use the helper included with the same TronIDE release: it requires
an origin-scoped session token before opening the WebSocket connection.

**The upstream `@remix-project/remixd` npm package is not compatible.** Installing
its latest version is not an upgrade for this helper. An unauthenticated older
daemon cannot connect, even for read-only operations. The IDE does not fall back
to an unauthenticated connection.

`-u` / `--remix-ide` is required. It must be an explicit HTTP(S) URL without
embedded credentials; only that origin (including its port) is authorized.
A page path is normalized to its origin. Missing or invalid URLs fail before
listeners start. There is no default third-party origin allowlist, and startup
does not contact npm or a remote origin registry, so the helper can run offline.

If the helper stops or restarts, the IDE disconnects the local workspace
rather than silently resuming writes to a potentially different shared folder.
Copy any unsaved editor text, confirm the shared directory, then explicitly
connect again; the new connection obtains a fresh session token.

## Start from a matching source checkout

Use the Node.js and pnpm versions required by the checkout's root `package.json`.
With its dependencies installed, run this command from the repository root,
replacing the folder path and IDE origin with your own:

```sh
pnpm nx serve remixd --folder="/absolute/path/to/shared-folder" --remixide=https://tronide.io
```

This builds and starts the bundled helper. Keep it running, select **Connect to
localhost** in TronIDE, and click **Connect**. If the browser requests Local
Network Access, choose **Allow**. If permission was previously denied, enable it
for this site in the browser's site settings before retrying.

The source command requires a compatible checkout; it does not install one.
To create the same standalone artifact from that checkout, run
`pnpm package:remixd --output /absolute/path/to/new-release-directory`.
Packaging refuses both tracked and untracked checkout changes, so the source
commit label cannot silently include an uncommitted helper module.
Do not substitute an unrelated upstream package or a source version that lacks
`/remixd-token` support. If you do not have the matching checkout, import your
files into a browser workspace instead. Deploying the website does not upgrade
an already running local helper.

## Shared-folder safety

- Share only the folder you intend to expose, and keep a backup. The IDE can
  read and modify its contents; edits are saved to your local files.
- The helper listens on loopback. The folder service uses port 65520; optional
  local tooling uses its own ports. The `--remixide` origin and session token
  restrict which IDE can connect.
- The current user needs read/write permission for the shared folder.
- Symbolic links are not forwarded to the IDE.
- Stop the helper when you no longer need the connection.

## Interrupted saves

Saves stage a complete file beside the destination, sync it, then replace the
original atomically. Ctrl+C/SIGTERM/SIGHUP stops accepting new saves and drains
already accepted saves before exiting. The terminal reports draining immediately;
repeated signals report that it is still waiting rather than silently discarding
accepted saves. Keep the IDE and its unsaved editor tabs open. If a queue is stuck,
back up editor drafts before considering a forced kill: queued edits may not have
reached disk.

A forced kill cannot run cleanup. Each staged inode therefore has two reserved
`.env.tronide-write-<32 hex>` names (hard links, not two content copies) and a
mode-0600 inode record in a mode-0700 per-user OS temporary registry. The next
helper sharing that same root removes only registered staging whose process is
proven dead and whose root, parent and both inode links still match. Startup
cleanup removes only empty files or byte-for-byte duplicates of a current regular
destination. Unique/partial new drafts and manually changed staging are retained
with a terminal warning for manual recovery, never discarded to free space.
Startup does not remove deny-delete ACLs. It never
replays content or deletes files merely by name/age. If a rename already committed,
only its extra anchor link is removed; destination permissions are not changed.
Staging names are excluded from tree/list/watch APIs and direct IDE access, as
well as the AI/source-export credential-path policy. Old unregistered leftovers,
changed objects, live processes/PID reuse and uncertain ownership are retained;
back up and inspect those manually. Removing OS temporary data may remove recovery
proof and therefore requires manual inspection instead of automatic cleanup.
On filesystems without hard-link support (for example FAT/exFAT), atomic saving
remains available with one staging name, but crash remnants require manual review
because the helper cannot safely pin their ownership across process death.

Existing file permissions, ownership and native metadata must be preserved.
On macOS this uses `/bin/cp -p`; on Linux it requires a `cp` implementation
supporting `--preserve=mode,ownership,xattr` (GNU coreutils). If metadata cannot
be copied, saving fails without replacing the original. Do not remove this
check or use a direct-write fallback. Windows uses its native file-copy path.
Files with multiple hard links are refused rather than silently separating
aliases; symbolic links remain unsupported. Replacing a file also requires
write access to its parent directory. A deny-delete ACL can forbid atomic
replacement even when in-place writing would be allowed. The helper refuses such
saves without changing the original ACL or file, removes only its own disposable
staging ACL/copies, and the IDE keeps the draft with a visible save warning.
Update/install the matching helper package; deploying the website does not update
an already installed local helper.

Staging is synchronous in the separate helper process, so very large saves can
delay other helper requests. These protections cover process interruption, not
an operating-system crash, power loss or every network filesystem. Keep backups.

## Safe formatting

The IDE's **Format code** action also requires the bundled daemon's
`getMutationContext` and `setIfUnchanged` capabilities. It checks the
connection/root token and saved contents before writing; concurrent daemon
writes are serialized. Edits made while formatting are preserved. If a file
changed, review it and run **Format code** again; nothing is retried
automatically.

A token-capable helper missing those formatting methods reports a compatibility
notice without an unconditional write fallback. Alternatively, import the file
into a browser workspace and format the copy.
