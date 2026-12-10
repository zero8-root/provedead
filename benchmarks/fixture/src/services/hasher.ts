import { Worker } from 'node:worker_threads';

export function computeHash(input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/hash-worker.js', import.meta.url), {
      workerData: { input }
    });
    worker.once('message', (digest: string) => resolve(digest));
    worker.once('error', (err: Error) => reject(err));
    worker.once('exit', (code: number) => {
      if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
    });
  });
}
