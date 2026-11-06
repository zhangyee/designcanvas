// Fault injection belongs only to this test process, never the shipped CLI.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const open = fs.open;
fs.open = async (path, ...args) => {
  const handle = await open(path, ...args);
  if (process.env.PROJECT_TEST_CRASH === 'writing' && /\/project\.json(?:\..*\.tmp)?$/.test(String(path)) && (args[0] & 1)) {
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async () => { await writeFile('{partial'); process.kill(process.pid, 'SIGKILL'); };
  }
  return handle;
};
const rename = fs.rename;
fs.rename = async (from, to, ...args) => {
  const result = await rename(from, to, ...args);
  if (process.env.PROJECT_TEST_CRASH === 'published' && String(to).endsWith('/project.json')) process.kill(process.pid, 'SIGKILL');
  return result;
};
syncBuiltinESMExports();
