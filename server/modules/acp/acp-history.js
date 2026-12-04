import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ID = /^[0-9a-f-]{36}$/i;

// Small settings stay synchronous. Conversation journals are lazy and asynchronous.
export function createAcpHistory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = id => {
    if (!ID.test(id)) throw new Error('Invalid ACP history ID');
    return path.join(directory, id + '.json');
  };
  function atomicWrite(destination, value) {
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, destination);
    } finally { try { unlinkSync(temporary); } catch { /* Already renamed. */ } }
  }
  async function atomicText(destination, text) {
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try { await writeFile(temporary, text, { mode: 0o600, flag: 'wx' }); await rename(temporary, destination); }
    finally { await rm(temporary, { force: true }); }
  }
  const writes = new Map();
  const cursors = new Map();
  function serial(id, action) {
    const next = (writes.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    writes.set(id, next);
    void next.finally(() => { if (writes.get(id) === next) writes.delete(id); }).catch(() => {});
    return next;
  }
  const agentsFile = path.join(directory, 'registry-agents.json');
  return {
    readSettings() {
      try { return { enabled: JSON.parse(readFileSync(path.join(directory, 'settings.json'), 'utf8')).enabled === true }; }
      catch { return { enabled: false }; }
    },
    saveSettings(settings) { atomicWrite(path.join(directory, 'settings.json'), settings); },
    binariesDirectory: path.join(directory, 'binaries'),
    listAgents() {
      try { const value = JSON.parse(readFileSync(agentsFile, 'utf8')); return Array.isArray(value) ? value : []; }
      catch { return []; }
    },
    saveAgents(agents) { atomicWrite(agentsFile, agents); },
    async list() {
      const records = [];
      for (const name of await readdir(directory)) {
        if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
        try {
          const record = JSON.parse(await readFile(path.join(directory, name), 'utf8'));
          if (record.id !== name.slice(0, -5) || typeof record.owner !== 'string') continue;
          const { events: _events, ...summary } = record;
          records.push(summary);
        } catch { /* One damaged record must not block other conversations. */ }
      }
      return records.sort((a, b) => b.touched - a.touched);
    },
    async read(id) {
      await writes.get(id)?.catch(() => {});
      const record = JSON.parse(await readFile(file(id), 'utf8'));
      if (Array.isArray(record.events)) return record; // Legacy snapshot, migrated on next save.
      const events = [];
      const text = await readFile(file(id) + '.events', 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { const event = JSON.parse(line); if (event.item?.seq >= record.firstSeq && event.item.seq <= record.seq) events.push(event); }
        catch { /* Ignore an incomplete final append after an interrupted process. */ }
      }
      return { ...record, events };
    },
    save(session) {
      // Capture before queuing: later events belong to a later atomic metadata commit.
      const { id, owner, agentId, cwd, remoteId, eventBytes, seq, touched, title, customTitle, hidden, isStarred, projectId } = session;
      const events = [...session.events];
      const firstSeq = events[0]?.item.seq ?? seq + 1;
      return serial(id, async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const journal = file(id) + '.events';
        const cursor = cursors.get(id);
        if (!cursor) {
          const previous = await readFile(file(id), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          if (previous && Array.isArray(JSON.parse(previous).events)) {
            await writeFile(file(id) + '.legacy', previous, { mode: 0o600, flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
          }
        }
        if (!cursor || cursor.bytes > 8 * 1024 * 1024 || seq < cursor.seq) {
          const text = events.map(event => JSON.stringify(event) + '\n').join('');
          await atomicText(journal, text);
          cursors.set(id, { seq, bytes: Buffer.byteLength(text) });
        } else {
          const text = events.filter(event => event.item.seq > cursor.seq).map(event => JSON.stringify(event) + '\n').join('');
          if (text) await appendFile(journal, text, { mode: 0o600 });
          cursors.set(id, { seq, bytes: cursor.bytes + Buffer.byteLength(text) });
        }
        await atomicText(file(id), JSON.stringify({ id, owner, agentId, cwd, remoteId, eventBytes, seq, touched, title, customTitle, hidden, isStarred, projectId, firstSeq }));
      });
    },
    delete(id) {
      return serial(id, async () => {
        await rm(file(id), { force: true });
        await rm(file(id) + '.events', { force: true });
        cursors.delete(id);
      });
    },
  };
}
