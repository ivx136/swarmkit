import fs from 'node:fs';
import { acquireLock, releaseLock } from '../../src/lock.mjs';

const [lockPath, readyFile, barrierFile, holdMsRaw, id] = process.argv.slice(2);
const holdMs = Number(holdMsRaw || 200);

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

fs.writeFileSync(readyFile, id);
const deadline = Date.now() + 5000;
while (!fs.existsSync(barrierFile) && Date.now() < deadline) await sleep(5);

let acquired = false;
let start = null;
let end = null;
let error = '';
try {
  const info = acquireLock(lockPath, { runId: 'race-' + id });
  acquired = true;
  start = Date.now();
  await sleep(holdMs);
  releaseLock(lockPath, info);
  end = Date.now();
} catch (e) {
  error = e.message;
  end = Date.now();
}
process.stdout.write(JSON.stringify({ id, acquired, start, end, error }));
