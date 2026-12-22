import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { ENTITIES } from './entities';
import { TypeOrmStateStore } from './typeorm-state-store';

/**
 * The peer range starts at TypeORM 0.3.0, and `And` came with 0.3.11: this TypeORM is without it, so
 * importing or calling it fails here as it would there.
 */
vi.mock('typeorm', async (importOriginal) => {
  const { And: _and, ...rest } = await importOriginal<typeof import('typeorm')>();
  return rest;
});

it('finds waiters by token prefix on SQLite without the And operator', async () => {
  await expect(async () => (await import('typeorm')).And).rejects.toThrow(/And/);
  const dataSource = new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    entities: [...ENTITIES],
  });
  await dataSource.initialize();
  try {
    const store = new TypeOrmStateStore(dataSource);
    await store.ensureSchema();
    for (const [seq, token] of ['a#1', 'a#2', 'A#3', 'a$', 'b#1'].entries()) {
      await store.putSignalWaiter({ token, runId: 'r', seq });
    }
    expect((await store.listSignalWaiters('a#')).map((w) => w.token).sort()).toEqual([
      'a#1',
      'a#2',
    ]);
  } finally {
    await dataSource.destroy();
  }
});
