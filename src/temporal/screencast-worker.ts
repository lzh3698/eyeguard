import { parentPort, workerData } from 'node:worker_threads';
import { decodeFrame, type FrameDecodeOptions } from './frame-decode.js';

interface DecodeTask {
  data: string;
  t: number;
}

const options = workerData as FrameDecodeOptions;

parentPort?.on('message', (message: DecodeTask | { type: 'close' }) => {
  if ((message as { type?: string }).type === 'close') {
    parentPort?.close();
    return;
  }
  const task = message as DecodeTask;
  try {
    const record = decodeFrame({ ...options, data: task.data, t: task.t });
    parentPort?.postMessage({ ok: true, record });
  } catch (error) {
    parentPort?.postMessage({ ok: false, error: (error as Error).message ?? String(error) });
  }
});
