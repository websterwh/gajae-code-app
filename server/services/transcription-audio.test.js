import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';

import { transcriptionAudio } from './transcription-audio.js';

const fixture = script => () => spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
test('early converter exit handles a broken stdin pipe without escaping the fallback', async () => {
  const input = Buffer.alloc(25 * 1024 * 1024);
  const result = await transcriptionAudio(input, { spawnImpl: fixture('process.exit(1)') });
  assert.equal(result.bytes, input);
  assert.equal(result.type, 'audio/webm');
});
test('converter timeout and oversized output are reaped before returning the source', async () => {
  for (const options of [
    { spawnImpl: fixture('setInterval(()=>{},1000)'), timeoutMs: 100 },
    { spawnImpl: fixture('process.stdin.resume();process.stdout.write(Buffer.alloc(8192))'), maxOutputBytes: 100 },
  ]) {
    const input = Buffer.from('fixture');
    assert.equal((await transcriptionAudio(input, options)).bytes, input);
  }
});
test('successful conversion returns the exact converted bytes', async () => {
  const result = await transcriptionAudio(Buffer.from('source'), { spawnImpl: fixture('process.stdin.resume();process.stdin.on("end",()=>process.stdout.write("wav"))') });
  assert.equal(result.bytes.toString(), 'wav');
  assert.equal(result.type, 'audio/wav');
});
