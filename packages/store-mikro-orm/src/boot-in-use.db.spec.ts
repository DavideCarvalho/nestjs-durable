import { createRequire } from 'node:module';
import { MikroORM } from '@mikro-orm/postgresql';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ENTITIES } from './entities';
import { MikroOrmStateStore } from './mikro-orm-state-store';

interface Connection {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
interface PgClient extends Connection {
  connect(): Promise<void>;
  end(): Promise<void>;
}
interface PgPool extends Connection {
  connect(): Promise<Connection & { release(): void }>;
  end(): Promise<void>;
}
/** The driver MikroORM itself resolves: this package does not depend on `pg` directly. */
const pg = createRequire(createRequire(import.meta.url).resolve('@mikro-orm/postgresql'))('pg') as {
  Client: new (options: { connectionString: string | undefined }) => PgClient;
  Pool: new (options: { connectionString: string; max: number }) => PgPool;
};

/**
 * Boot against a database that is in use, on a real Postgres: checking a current schema takes no lock
 * a running transaction could hold up (or that would hold up the next writes), and an install from
 * before an index gets it built concurrently. Uses `DURABLE_TEST_PG_URL` when set (a dedicated
 * database is created on that server and dropped at the end), else a testcontainers
 * `postgres:16-alpine`. Run with `pnpm test:db`.
 */

const CONTAINER_TIMEOUT = 180_000;
const externalUrl = process.env.DURABLE_TEST_PG_URL;
const skipped = !externalUrl && !!process.env.SKIP_TESTCONTAINERS;
const DATABASE = 'durable_boot_in_use_mikro';
const NEW_INDEXES = [
  'durable_signal_waiters_token_prefix_idx',
  'durable_workflow_runs_created_at_idx',
];

let container: StartedPostgreSqlContainer | undefined;
let baseUrl: string | undefined;
let pool: PgPool;
let url: string;

async function admin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: baseUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Boot the schema check on connections of its own. Resolves the warnings it logged. */
async function boot(options: { lockTimeoutMs?: number } = {}): Promise<string[]> {
  const messages: string[] = [];
  const logger = { warn: (message: string) => void messages.push(message) };
  const lockTimeout = options.lockTimeoutMs ?? 0;
  const own = await MikroORM.init({
    clientUrl: url,
    entities: [...ENTITIES],
    driverOptions: { options: `-c lock_timeout=${lockTimeout}` },
  });
  try {
    await new MikroOrmStateStore(own, { schemaLogger: logger }).ensureSchema();
  } finally {
    await own.close(true);
  }
  return messages;
}

/** Whether each new index exists, and is valid. */
async function indexes(): Promise<Record<string, boolean>> {
  const { rows } = await pool.query(
    'SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = ANY($1) ORDER BY 1',
    [NEW_INDEXES],
  );
  return Object.fromEntries(rows.map((r) => [r.name as string, r.valid as boolean]));
}

describe.skipIf(skipped)('booting on a Postgres database in use', () => {
  beforeAll(async () => {
    if (externalUrl) baseUrl = externalUrl;
    else {
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      baseUrl = container.getConnectionUri();
    }
    await admin(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    await admin(`CREATE DATABASE "${DATABASE}"`);
    const target = new URL(baseUrl);
    target.pathname = `/${DATABASE}`;
    url = target.toString();
    pool = new pg.Pool({ connectionString: url, max: 4 });
  }, CONTAINER_TIMEOUT);

  afterAll(async () => {
    await pool?.end();
    if (baseUrl) await admin(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`).catch(() => {});
    await container?.stop();
  });

  beforeEach(async () => {
    await pool.query('DROP SCHEMA public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await boot();
    await pool.query(
      `INSERT INTO durable_workflow_runs (id, workflow, workflow_version, status, namespace, created_at, updated_at)
       SELECT 'r' || g, 'w', '1', 'suspended', 'default', now(), now() FROM generate_series(1, 50) g`,
    );
  });

  it('a current schema is checked while a transaction holds writes on every durable table', async () => {
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("UPDATE durable_workflow_runs SET status = 'running' WHERE id = 'r1'");
      await writer.query("DELETE FROM durable_step_checkpoints WHERE run_id = 'r1'");
      await writer.query("DELETE FROM durable_signal_waiters WHERE run_id = 'r1'");
      // A lock it cannot get is given up on after two seconds: one wait is over that by itself.
      const started = Date.now();
      expect(await boot({ lockTimeoutMs: 2_000 })).toEqual([]);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
  });

  it('an install from before the indexes gets them, reported once', async () => {
    for (const name of NEW_INDEXES) await pool.query(`DROP INDEX "${name}"`);
    // What an older version recorded: a fingerprint this one does not match.
    await pool.query("UPDATE durable_schema_meta SET fingerprint = 'older'");
    const messages = await boot();
    expect(messages).toHaveLength(1);
    for (const name of NEW_INDEXES) expect(messages[0]).toContain(`created index ${name} on`);
    expect(await indexes()).toEqual(Object.fromEntries(NEW_INDEXES.map((name) => [name, true])));
    expect(await boot()).toEqual([]);
  });

  it('rebuilds an index left invalid by a build that died', async () => {
    const [name] = ['durable_workflow_runs_created_at_idx'];
    await pool.query(`DROP INDEX "${name}"`);
    // A concurrent unique build over duplicate values fails and leaves the index behind, invalid.
    await pool
      .query(`CREATE UNIQUE INDEX CONCURRENTLY "${name}" ON durable_workflow_runs (workflow)`)
      .catch(() => {});
    expect((await indexes())[name as string]).toBe(false);
    // What an older version recorded: a fingerprint this one does not match.
    await pool.query("UPDATE durable_schema_meta SET fingerprint = 'older'");
    await boot();
    expect((await indexes())[name as string]).toBe(true);
    const { rows } = await pool.query('SELECT indexdef FROM pg_indexes WHERE indexname = $1', [
      name,
    ]);
    expect(rows[0]?.indexdef).toContain('(created_at, id)');
  });

  it('two instances booting at once on an install without the indexes both come up', async () => {
    for (const name of NEW_INDEXES) await pool.query(`DROP INDEX "${name}"`);
    // What an older version recorded: a fingerprint this one does not match.
    await pool.query("UPDATE durable_schema_meta SET fingerprint = 'older'");
    await Promise.all([boot(), boot()]);
    await boot();
    expect(await indexes()).toEqual(Object.fromEntries(NEW_INDEXES.map((name) => [name, true])));
  });

  /** An install from before `index`: it is missing, and the recorded fingerprint is an older one. */
  async function before(index: string): Promise<void> {
    await pool.query(`DROP INDEX "${index}"`);
    await pool.query("UPDATE durable_schema_meta SET fingerprint = 'older'");
  }

  it('an index whose build failed is built by the next boot', async () => {
    const name = 'durable_workflow_runs_created_at_idx';
    await before(name);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("UPDATE durable_workflow_runs SET status = 'running' WHERE id = 'r1'");
      // The concurrent build waits for that transaction, gives up, and leaves the index invalid.
      const messages = await boot({ lockTimeoutMs: 300 });
      expect(messages[0]).toContain(`could not create the index ${name}`);
      expect((await indexes())[name]).toBe(false);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    await boot();
    expect((await indexes())[name]).toBe(true);
    expect(await boot()).toEqual([]);
  });

  it('a build that cannot start is left to the next boot, not run as one that blocks writes', async () => {
    const name = 'durable_workflow_runs_created_at_idx';
    await before(name);
    const other = await pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('LOCK TABLE durable_workflow_runs IN SHARE UPDATE EXCLUSIVE MODE');
      // Boot comes up: the plain `create index` of the schema diff would fail on that lock.
      const messages = await boot({ lockTimeoutMs: 300 });
      expect(messages[0]).toContain(`could not create the index ${name}`);
      expect(await indexes()).not.toHaveProperty(name);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
    await boot();
    expect((await indexes())[name]).toBe(true);
  });

  it('an index another instance was building when it died is built by the next boot', async () => {
    for (const [name, table, columns] of [
      [
        'durable_signal_waiters_token_prefix_idx',
        'durable_signal_waiters',
        'token text_pattern_ops',
      ],
      ['durable_workflow_runs_created_at_idx', 'durable_workflow_runs', 'created_at, id'],
    ] as const) {
      await before(name);
      const writer = await pool.connect();
      const peer = await pool.connect();
      try {
        await writer.query('BEGIN');
        await writer.query(`DELETE FROM ${table}`);
        const { rows } = await peer.query('SELECT pg_backend_pid() AS pid');
        const build = peer
          .query(`CREATE INDEX CONCURRENTLY "${name}" ON ${table} (${columns})`)
          .catch(() => undefined);
        await expect.poll(async () => (await indexes())[name]).toBe(false);
        await boot(); // while it builds: neither waits for it nor takes it as done
        expect((await indexes())[name]).toBe(false);
        await pool.query('SELECT pg_cancel_backend($1)', [rows[0]?.pid]);
        await build;
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
        peer.release();
      }
      await boot();
      expect((await indexes())[name]).toBe(true);
    }
  });
});
