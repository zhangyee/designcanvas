import { pathToFileURL } from 'node:url';
const { prepareRuntime } = await import(pathToFileURL(process.argv[2]).href);
const options = JSON.parse(process.argv[3]);
if (process.argv[4] === 'kill') options.afterCopy = async () => { process.kill(process.pid, 'SIGKILL'); };
const result = await prepareRuntime(options);
process.stdout.write(JSON.stringify(result) + '\n');
