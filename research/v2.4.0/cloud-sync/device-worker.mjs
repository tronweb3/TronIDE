// Independent device process. Only IPC carries the temporary token/key; neither is logged.
import { CloudClient, importProjectKey } from './protocol.mjs';
process.once('message', async options => {
  try {
    const client = new CloudClient({ ...options, key: await importProjectKey(options.rawKey) });
    const project = await client.pull();
    process.send({ project, revision: client.revision });
  } catch (error) { process.send({ error: error.message }); }
  finally { process.disconnect(); }
});
