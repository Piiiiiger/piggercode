import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** A relay started with `dbProvider: 'sqlite'`. */
type SqliteRelay = Readonly<{ dataDir: string }>;

function useDatabase<T>(relay: SqliteRelay, use: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(join(relay.dataDir, 'happier-server-light.sqlite'));
  try {
    // The running relay writes to it too.
    database.exec('PRAGMA busy_timeout = 5000');
    return use(database);
  } finally {
    database.close();
  }
}

/** How many rows `rows` names, written like what follows `from` in a query: `Account where publicKey is null`. */
export function countInRelayDatabase(relay: SqliteRelay, rows: string): number {
  return useDatabase(relay, (database) => (database.prepare(`select count(1) as n from ${rows}`).get() as { n: number }).n);
}

/** Changes what the relay stored, for a state a test cannot wait for. */
export function changeRelayDatabase(relay: SqliteRelay, sql: string): void {
  useDatabase(relay, (database) => database.exec(sql));
}
