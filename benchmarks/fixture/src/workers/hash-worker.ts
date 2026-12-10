import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';

const payload = (workerData as { input: string }).input;
const digest = createHash('sha256').update(payload).digest('hex');
parentPort?.postMessage(digest);
