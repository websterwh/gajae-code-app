import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionManager } from '@gajae-code/coding-agent/session/session-manager';

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) Object.assign(files, await snapshot(file));
    else files[file] = (await readFile(file)).toString('base64');
  }
  return files;
}

test('native resume discovers sibling web worktrees without rewriting or copying transcripts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'gjc-worktree-picker-'));
  try {
    const agentDir = path.join(root, 'agent');
    const workspace = path.join(root, 'morphe-lsposed');
    const cwds = [workspace, path.join(workspace, '.gjc-worktrees', 'gmail'),
      path.join(workspace, '.gjc-worktrees', 'aeroweather'),
      path.join(root, 'highway', '.gjc-worktrees', 'hwyrdr'),
      path.join(workspace, '.gjc-worktrees-unrelated', 'excluded')];
    const managers = [];
    for (const cwd of cwds) {
      await mkdir(cwd, { recursive: true });
      const manager = SessionManager.create(cwd, SessionManager.managedDestination(cwd, agentDir), undefined, { mode: 'off' });
      const appended = await manager.appendMessageDurably({ role: 'user', content: [{ type: 'text', text: path.basename(cwd) }], timestamp: Date.now() });
      expect(appended.kind).toBe('committed');
      managers.push(manager);
    }
    const before = await snapshot(agentDir);
    const wanted = managers.slice(0, 3).map(manager => manager.getSessionId()).sort();
    for (const manager of managers.slice(0, 3)) {
      const listed = await manager.listForResumePickerReadOnly();
      expect(listed.map(session => session.id).sort()).toEqual(wanted);
      for (const session of listed) {
        expect(session.path).toBe(managers.find(candidate => candidate.getSessionId() === session.id)!.getSessionFile()!);
      }
    }
    for (const cwd of [workspace, cwds[1], path.join(root, 'temp')]) {
      await mkdir(cwd, { recursive: true });
      const barePicker = await SessionManager.listWorkspaceForResumePickerReadOnly(cwd, agentDir);
      const expected = cwd.endsWith('/temp') ? [] : wanted;
      expect(barePicker.map(session => session.id).sort()).toEqual(expected);
    }
    const originalSend = process.send;
    const originalFlag = process.env.GJC_APP_PATCHED_CLI;
    try {
      process.env.GJC_APP_PATCHED_CLI = '1';
      process.send = ((message: { requestId: string }, callback: (error: Error | null) => void) => {
        queueMicrotask(() => process.emit('message', {
          type: 'gajae-app.resume-titles', requestId: message.requestId,
          titles: [{ id: managers[1].getSessionId(), title: 'Gmail' }, { id: 'foreign', title: 'Not an inventory candidate' }],
        }));
        callback(null);
        return true;
      }) as typeof process.send;
      const named = await SessionManager.listWorkspaceForResumePickerReadOnly(workspace, agentDir);
      expect(named.find(session => session.id === managers[1].getSessionId())?.title).toBe('Gmail');
      expect(named.some(session => session.id === 'foreign')).toBe(false);
      process.send = (() => { throw new Error('Disconnected test channel'); }) as typeof process.send;
      expect((await SessionManager.listWorkspaceForResumePickerReadOnly(workspace, agentDir)).map(session => session.id).sort()).toEqual(wanted);
    } finally {
      process.send = originalSend;
      if (originalFlag === undefined) delete process.env.GJC_APP_PATCHED_CLI;
      else process.env.GJC_APP_PATCHED_CLI = originalFlag;
    }
    expect(await snapshot(agentDir)).toEqual(before);
    // Static scope APIs stay narrow; only the interactive manager picker broadens.
    expect((await SessionManager.listManagedForResumePickerReadOnly(workspace, agentDir)).map(session => session.id)).toEqual([managers[0].getSessionId()]);
    const explicit = SessionManager.create(workspace, path.join(root, 'explicit'), undefined, { mode: 'off' });
    expect(await explicit.listForResumePickerReadOnly()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
