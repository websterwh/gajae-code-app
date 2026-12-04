#!/usr/bin/env node
// Keep each interactive runtime scoped to its own execution folder. A picker
// request is acted on only after the previous runtime finishes graceful exit.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readResumeTitles } from './gjc-resume-titles.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bun = path.join(app, 'dist-native', 'bun');
const cli = path.join(app, 'node_modules', '@gajae-code', 'coding-agent', 'bin', 'gjc.js');
let args = process.argv.slice(2);
let cwd = process.cwd();
let child;
let stopping = false;
const interrupt = () => {}; // The foreground process group already delivers Ctrl+C to the child.
const terminate = () => { stopping = true; child?.kill('SIGTERM'); };
const hangup = () => { stopping = true; child?.kill('SIGHUP'); };
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
process.on('SIGHUP', hangup);
try {
  while (true) {
    let resume;
    const code = await new Promise((resolve, reject) => {
      child = spawn(bun, [cli, ...args], {
        cwd, env: { ...process.env, GJC_APP_PATCHED_CLI: '1' }, stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      });
      child.on('message', message => {
        if (message?.type === 'gajae-app.resume-titles' && typeof message.requestId === 'string') {
          const titles = readResumeTitles(process.env.DATABASE_PATH, message.ids);
          child.send({ type: 'gajae-app.resume-titles', requestId: message.requestId, titles }, () => {});
          return;
        }
        if (resume || !message || message.type !== 'gajae-app.resume-worktree'
          || typeof message.cwd !== 'string' || !path.isAbsolute(message.cwd)
          || typeof message.sessionPath !== 'string' || !path.isAbsolute(message.sessionPath)
          || !message.sessionPath.endsWith('.jsonl')) return;
        resume = { cwd: message.cwd, sessionPath: message.sessionPath };
      });
      child.once('error', reject);
      child.once('exit', (status, signal) => resolve(status ?? (signal === 'SIGINT' ? 130 : 1)));
    });
    child = undefined;
    if (stopping || code !== 0 || !resume) {
      process.exitCode = code;
      break;
    }
    cwd = resume.cwd;
    args = ['--resume', resume.sessionPath];
  }
} catch (error) {
  console.error(`GJC could not start: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
  process.off('SIGHUP', hangup);
}
