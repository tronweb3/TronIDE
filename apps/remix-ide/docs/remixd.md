# Access local files with the TronIDE authenticated helper

Use the authenticated helper from [the matching TronIDE source checkout](../../../libs/remixd/README.md). The upstream `remixd` and `@remix-project/remixd` packages are not compatible.

Keep the helper running. In File Explorers choose **Connect to localhost**, then
**Connect**. Allow the site's Local Network Access permission when asked. The
configured origin must match the IDE's scheme, hostname and port. Only then will
TronIDE obtain an origin-scoped token and establish `ws://127.0.0.1:65520`.
There is no unauthenticated fallback for an old daemon.

Share only the folder you intend to expose, preferably a dedicated test copy.
The helper grants the IDE read/write access to that folder. Symbolic links are
not forwarded. Use `--read-only` where writes are unnecessary. Stop the helper
when finished; deploying the website does not upgrade a running local helper.

If connection fails, the message explains that daemons lacking
`/remixd-token` are incompatible and asks you to check that the matching helper
is running and the site has Local Network Access permission. A generic network
failure alone cannot prove which daemon version is running.
