import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

/** Display-only aliases: never rewrite native transcripts to match web names. */
export function readResumeTitles(databasePath, ids) {
  if (!databasePath || !Array.isArray(ids)) return [];
  const wanted = new Set(ids.filter(id => typeof id === 'string').slice(0, 2000));
  if (!wanted.size) return [];
  let database;
  try {
    const Database = require('better-sqlite3');
    database = new Database(databasePath, { readonly: true, fileMustExist: true });
    const rows = database.prepare("SELECT provider_session_id AS id, custom_name AS title FROM sessions WHERE provider = 'gjc' AND custom_name IS NOT NULL ORDER BY updated_at DESC").all();
    const titles = new Map();
    for (const row of rows) if (wanted.has(row.id) && !titles.has(row.id) && typeof row.title === 'string' && row.title.trim()) {
      titles.set(row.id, row.title.slice(0, 500));
    }
    return [...titles].map(([id, title]) => ({ id, title }));
  } catch { return []; } // CLI use without an app database keeps native titles.
  finally { database?.close(); }
}
