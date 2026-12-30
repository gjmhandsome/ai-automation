import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runFormatter } from './formatter.ts';

type State = 'waiting' | 'approved' | 'rejected' | 'completed';
export interface Snapshot {
  readonly id: string;
  readonly state: State;
  readonly prepared: string;
  readonly draft: string | null;
  readonly history: readonly string[];
}

const version = 1;
const name = 'release.sqlite';
const event = (db: DatabaseSync, kind: string) =>
  db.prepare('INSERT INTO history (kind) VALUES (?)').run(kind);

function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** One directory holds one immutable set of prepared inputs and one local draft. */
export function stage(directory: string, prepared: string): string {
  if (!prepared.trim() || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(prepared)
      || Buffer.from(prepared).toString('utf8') !== prepared ||
      Buffer.byteLength(prepared) > 60 * 1024 || prepared.split('\n').length > 1024) {
    throw new Error('Expected at most 60 KiB and 1,024 prepared lines');
  }
  const id = randomUUID();
  mkdirSync(directory, { mode:0o700 });
  const db = new DatabaseSync(join(directory,name));
  try {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE release (
          singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          id TEXT UNIQUE NOT NULL,
          prepared TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('waiting','approved','rejected','completed')),
          draft TEXT,
          CHECK ((state='completed') = (draft IS NOT NULL))
        ) STRICT;
        CREATE TABLE history (
          seq INTEGER PRIMARY KEY,
          kind TEXT UNIQUE NOT NULL CHECK(kind IN ('prepared','approved','rejected','draft_saved'))
        ) STRICT;
        PRAGMA user_version = 1;
      `);
      db.prepare("INSERT INTO release VALUES (1, ?, ?, 'waiting', NULL)").run(id,prepared);
      event(db,'prepared');
    });
    return id;
  } finally { db.close(); }
}

function connect(directory: string): DatabaseSync {
  const file = join(directory,name);
  if (!lstatSync(directory).isDirectory() || !lstatSync(file).isFile()) throw new Error('Expected a local checkpoint');
  const db = new DatabaseSync(file,{timeout:5000});
  try {
    if (db.prepare('PRAGMA user_version').get()?.user_version !== version) throw new Error('Unknown checkpoint version');
    return db;
  } catch (error) { db.close(); throw error; }
}

function read(db: DatabaseSync): Snapshot {
  // One statement observes the draft and its ordered history in the same snapshot.
  const row = db.prepare(`SELECT id,state,prepared,draft,
    (SELECT group_concat(kind, ',') FROM (SELECT kind FROM history ORDER BY seq)) AS events
    FROM release WHERE singleton=1`).get();
  if (!row || typeof row.id !== 'string' || typeof row.prepared !== 'string'
      || (row.draft !== null && typeof row.draft !== 'string')) throw new Error('Unexpected checkpoint');
  const expected = new Map([
    ['waiting','prepared'], ['approved','prepared,approved'], ['rejected','prepared,rejected'],
    ['completed','prepared,approved,draft_saved'],
  ]);
  if (typeof row.state !== 'string' || typeof row.events !== 'string' || row.events !== expected.get(row.state)
      || (row.state === 'completed') !== (row.draft !== null)) throw new Error('Unexpected checkpoint history');
  return {id:row.id,state:row.state as State,prepared:row.prepared,draft:row.draft,history:row.events.split(',')};
}

export function inspect(directory: string): Snapshot {
  const db = connect(directory);
  try { return read(db); } finally { db.close(); }
}

/** The explicit run ID prevents a stale decision from approving a different prepared run. */
export function decide(directory: string, id: string, accept: boolean) {
  if (typeof accept !== 'boolean') throw new Error('Expected an explicit decision');
  const db = connect(directory);
  try {
    return transaction(db, () => {
      const row = read(db);
      if (row.id !== id || row.state !== 'waiting') throw new Error('Decision does not match the waiting run');
      const state = accept ? 'approved' : 'rejected';
      db.prepare('UPDATE release SET state = ? WHERE singleton = 1').run(state);
      event(db,state);
      return read(db);
    });
  } finally { db.close(); }
}

/**
 * The subprocess is pure and may run twice. Only the local result is committed once.
 * No lock is held while the formatter runs. A stale writer must reread under a write lock.
 */
export async function materialize(directory: string, observe?: (phase: 'before-commit' | 'after-commit') => void) {
  const initial = inspect(directory);
  if (initial.state === 'completed') return { saved:false, snapshot:initial };
  if (initial.state !== 'approved') throw new Error('Only an approved run can be formatted');
  const draft = await runFormatter(initial.prepared);
  const db = connect(directory);
  try {
    const result = transaction(db, () => {
      const row = read(db);
      if (row.id !== initial.id || row.prepared !== initial.prepared) throw new Error('Checkpoint changed');
      if (row.state === 'completed') return { saved:false, snapshot:row };
      if (row.state !== 'approved') throw new Error('Approval is no longer valid');
      db.prepare("UPDATE release SET state = 'completed', draft = ? WHERE singleton=1").run(draft);
      event(db,'draft_saved');
      observe?.('before-commit');
      return { saved:true, snapshot:read(db) };
    });
    if (result.saved) observe?.('after-commit');
    return result;
  } finally { db.close(); }
}
