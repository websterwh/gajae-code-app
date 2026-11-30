import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ID = /^[0-9a-f-]{36}$/i;

// One atomic, owner-readable snapshot per session. No credentials, pending
// permission callbacks, child handles or launch commands are serialized.
export function createAcpHistory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = (id) => {
    if (!ID.test(id)) throw new Error('Invalid ACP history ID');
    return path.join(directory, id + '.json');
  };
  function atomicWrite(destination, value) {
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, destination);
    } finally {
      try { unlinkSync(temporary); } catch { /* Already renamed. */ }
    }
  }
  const agentsFile = path.join(directory, 'registry-agents.json');
  return {
    readSettings() {
      try {
        const value = JSON.parse(readFileSync(path.join(directory, 'settings.json'), 'utf8'));
        return { enabled: value.enabled === true };
      } catch { return { enabled: false }; }
    },
    saveSettings(settings) {
      atomicWrite(path.join(directory, 'settings.json'), settings);
    },
    binariesDirectory: path.join(directory, 'binaries'),
    listAgents() {
      try {
        const value = JSON.parse(readFileSync(agentsFile, 'utf8'));
        return Array.isArray(value) ? value : [];
      } catch { return []; }
    },
    saveAgents(agents) {
      atomicWrite(agentsFile, agents);
    },
    list() {
      const records = [];
      for (const name of readdirSync(directory)) {
        if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
        try {
          const record = JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
          if (record.id === name.slice(0, -5) && typeof record.owner === 'string' && Array.isArray(record.events)) records.push(record);
        } catch {
          // A damaged snapshot must not prevent other conversations loading.
        }
      }
      return records.sort((a, b) => b.touched - a.touched);
    },
    save(session) {
      const { id, owner, agentId, cwd, remoteId, events, eventBytes, seq, touched } = session;
      atomicWrite(file(id), { id, owner, agentId, cwd, remoteId, events, eventBytes, seq, touched });
    },
    delete(id) {
      try { unlinkSync(file(id)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}
