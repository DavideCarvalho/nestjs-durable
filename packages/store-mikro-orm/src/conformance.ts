import type { StateStoreContext } from '@dudousxd/nestjs-durable-testing';
import type { MikroORM, Options } from '@mikro-orm/core';
import { durableEntities, ENTITIES } from './entities';
import { MikroOrmStateStore } from './mikro-orm-state-store';

/** Init a MikroORM instance from `options` using the supplied driver's `MikroORM.init`. Kept generic
 *  so the SQLite spec and the PG/MySQL db spec each pass their own driver package's `MikroORM`. */
type MikroOrmInit = (options: Options) => Promise<MikroORM>;

/**
 * Build a {@link StateStoreFactory} for the cross-store contract over any MikroORM driver. Each call
 * inits a fresh ORM, provisions the durable schema via `ensureSchema()` (the production
 * `updateSchema({ safe: true })` path), and truncates so a shared container DB starts clean. `cleanup`
 * truncates again and closes the ORM.
 */
export function makeMikroOrmStoreFactory(
  init: MikroOrmInit,
  options: Options,
  durable: { schema?: string } = {},
  /**
   * `logQueries: false`: no MikroORM query log (which keeps the SQLite store off its hot path);
   * statements are counted on better-sqlite3 instead, and there is no statement log.
   */
  counting: { logQueries?: boolean } = {},
): () => Promise<StateStoreContext> {
  const entities = durable.schema === undefined ? ENTITIES : durableEntities(durable);
  const logQueries = counting.logQueries ?? true;
  return async () => {
    let statements = 0;
    const log: string[] = [];
    const orm = await init({
      ...options,
      entities: [...entities],
      allowGlobalContext: true,
      ...(logQueries
        ? {
            debug: ['query', 'query-params'],
            logger: (message: string) => {
              statements += 1;
              log.push(message);
            },
          }
        : {}),
    });
    if (!logQueries) countNativeStatements(orm, () => statements++);
    const store = new MikroOrmStateStore(orm, { schema: durable.schema });
    await store.ensureSchema();
    await truncateAll(orm, durable.schema);
    return {
      store,
      peerStore: new MikroOrmStateStore(orm, { schema: durable.schema }),
      statements: () => statements,
      ...(logQueries ? { statementLog: () => log } : {}),
      cleanup: async () => {
        await truncateAll(orm, durable.schema);
        await orm.close(true);
      },
    };
  };
}

const TABLES = [
  'durable_run_attributes',
  'durable_step_checkpoints',
  'durable_signal_waiters',
  'durable_buffered_signals',
  'durable_buffered_events',
  'durable_signal_ids',
  'durable_schedules',
  'durable_workflow_runs',
];

async function truncateAll(orm: MikroORM, schema?: string): Promise<void> {
  const em = orm.em.fork();
  const platform = String(em.getPlatform().constructor.name).toLowerCase();
  const ch = platform.includes('mysql') || platform.includes('mariadb') ? '`' : '"';
  for (const t of TABLES) {
    await em
      .getConnection()
      .execute(`DELETE FROM ${schema === undefined ? '' : `${ch}${schema}${ch}.`}${ch}${t}${ch}`)
      .catch(() => undefined);
  }
}

/** Count every statement better-sqlite3 executes for `orm` (SQLite only; a no-op elsewhere). */
function countNativeStatements(orm: MikroORM, count: () => void): void {
  const connection = orm.em.getConnection() as unknown as {
    database?: { prepare(sql: string): Record<string, unknown> };
  };
  const db = connection.database;
  if (!db) return;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        if (prop === 'run' || prop === 'all' || prop === 'get' || prop === 'iterate') {
          return (...args: unknown[]) => {
            count();
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    });
  };
}
