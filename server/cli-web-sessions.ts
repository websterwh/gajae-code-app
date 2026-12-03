import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export type WebCliSession = { id: string; nativeId: string; title: string; workspace: string; file: string };
const query = `import sqlite3,json,pathlib,sys,os
con=sqlite3.connect(pathlib.Path(sys.argv[1]).resolve().as_uri()+'?mode=ro',uri=True)
con.row_factory=sqlite3.Row
rows=con.execute("SELECT session_id,provider_session_id,custom_name,project_path,jsonl_path FROM sessions WHERE provider='gjc' AND isArchived=0 AND provider_session_id IS NOT NULL AND jsonl_path IS NOT NULL ORDER BY updated_at DESC LIMIT 1000").fetchall()
print(json.dumps([dict(row) for row in rows if os.path.isfile(row['jsonl_path'])]))
con.close()
`;

/** App metadata only, opened read-only. Never opens an agent or repairs a transcript. */
export async function listWebCliSessions(database = process.env.DATABASE_PATH || '/data/auth.db'): Promise<WebCliSession[]> {
  const { stdout } = await execute('python3', ['-c', query, database], { timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
  const rows: unknown = JSON.parse(stdout);
  if (!Array.isArray(rows)) throw new Error('Web conversation index is invalid.');
  return rows.flatMap((row: Record<string, unknown>) => typeof row.session_id === 'string' && typeof row.provider_session_id === 'string' && typeof row.jsonl_path === 'string' && typeof row.project_path === 'string' ? [{
    id: row.session_id, nativeId: row.provider_session_id, file: row.jsonl_path,
    title: typeof row.custom_name === 'string' && row.custom_name.trim() ? row.custom_name.trim() : row.provider_session_id,
    workspace: basename(row.project_path) || row.project_path,
  }] : []);
}
