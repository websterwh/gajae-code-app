import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Own every pipe until FFmpeg exits; malformed input must not escape as EPIPE. */
export async function transcriptionAudio(input, { spawnImpl = spawn, timeoutMs = 30_000, maxOutputBytes = 32 * 1024 * 1024 } = {}) {
  try {
    const bytes = await new Promise((resolve, reject) => {
      const child = spawnImpl('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = [];
      let size = 0;
      let failure;
      const fail = (error) => { failure ??= error; child.kill('SIGKILL'); };
      const timer = setTimeout(() => fail(new Error('Audio conversion timed out.')), timeoutMs);
      child.stdout.on('data', chunk => {
        size += chunk.length;
        if (size > maxOutputBytes) { fail(new Error('Converted audio exceeds the size limit.')); return; }
        chunks.push(chunk);
      });
      child.stdout.on('error', fail);
      child.stderr.on('error', fail);
      child.stderr.resume();
      child.once('error', error => { failure ??= error; });
      child.once('close', code => {
        clearTimeout(timer);
        if (failure || code !== 0) reject(failure ?? new Error('Audio conversion failed.'));
        else resolve(Buffer.concat(chunks));
      });
      void pipeline(Readable.from([input]), child.stdin).catch(fail);
    });
    return { bytes, type: 'audio/wav', filename: 'recording.wav' };
  } catch {
    return { bytes: input, type: 'audio/webm', filename: 'recording.webm' };
  }
}
