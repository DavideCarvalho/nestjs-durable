// Every store × dialect the repo ships, opened on a fresh database, with a statement counter that
// does not see the bench's own queries. Imported by the matrix benches; not part of the suite.
//
//   BENCH_STORE: drizzle | typeorm | prisma | mikro
//   BENCH_DB:    postgres | mysql | sqlite   (drizzle: postgres | sqlite)
//   BENCH_ROOT:  the checkout to measure (default: this one), built (`pnpm build`)
//   BENCH_PG_URL    (default postgres://postgres:p@127.0.0.1:55911/postgres)
//   BENCH_MYSQL_URL (default mysql://root:p@127.0.0.1:33911/mysql)
//
// Statements are counted on the SERVER for Postgres (pg_stat_statements: every statement the
// engine's connections ran, BEGIN/COMMIT included, whichever driver sent it — Prisma's adapter
// included) and MySQL (the `Questions` status counter: every statement a client sent, prepared
// executions included). The bench reads those counters on a connection of its own and subtracts its
// own queries. SQLite has no server: its statements are counted on better-sqlite3's Statement
// (`run`/`get`/`all`/`iterate`) and `exec`, which every store's SQLite driver goes through
// (drizzle, TypeORM, MikroORM and Prisma's better-sqlite3 adapter).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = (
  process.env.BENCH_ROOT
    ? resolve(process.env.BENCH_ROOT)
    : fileURLToPath(new URL('../../', import.meta.url))
).replace(/\/?$/, '/');
export const STORE = process.env.BENCH_STORE ?? 'drizzle';
export const DB = process.env.BENCH_DB ?? 'postgres';
const PG_URL = process.env.BENCH_PG_URL ?? 'postgres://postgres:p@127.0.0.1:55911/postgres';
const MYSQL_URL = process.env.BENCH_MYSQL_URL ?? 'mysql://root:p@127.0.0.1:33911/mysql';
const SQLITE_DIR = process.env.BENCH_SQLITE_DIR ?? '/tmp/nestjs-durable-perf-sqlite';
// The bench's helpers (drivers for the admin connection) come from THIS checkout, so a baseline
// checkout without the bench still works.
const here = fileURLToPath(new URL('../../', import.meta.url));
const reqFrom = (pkg) => createRequire(`${ROOT}packages/${pkg}/package.json`);
const helperReq = (pkg) => createRequire(`${here}packages/${pkg}/package.json`);

export const dbName = `bench_${STORE}`;
const withDb = (url, name) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
export const pgUrl = withDb(PG_URL, dbName);
export const mysqlUrl = withDb(MYSQL_URL, dbName);
export const sqliteFile = `${SQLITE_DIR}/${STORE}.db`;

export const core = () => import(`${ROOT}packages/core/dist/index.js`);

// --- admin connections (the bench's own, never counted) ---------------------------------------
async function pgAdmin(url = PG_URL) {
  const pg = helperReq('store-drizzle')('pg');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
}
async function mysqlAdmin(url = MYSQL_URL) {
  const mysql = helperReq('store-typeorm')('mysql2/promise');
  return mysql.createConnection({ uri: url, multipleStatements: true });
}

/** Drop and recreate the store's database (or SQLite file). */
export async function resetDb() {
  if (DB === 'postgres') {
    const a = await pgAdmin();
    const { rows } = await a.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (rows.length === 0) await a.query(`CREATE DATABASE ${dbName}`);
    await a.end();
    const b = await pgAdmin(pgUrl);
    await b.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await b.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
    await b.end();
  } else if (DB === 'mysql') {
    const a = await mysqlAdmin();
    await a.query(`DROP DATABASE IF EXISTS ${dbName}; CREATE DATABASE ${dbName};`);
    await a.end();
  } else if (DB === 'sqlite') {
    mkdirSync(SQLITE_DIR, { recursive: true });
    for (const s of ['', '-wal', '-shm', '-journal']) rmSync(`${sqliteFile}${s}`, { force: true });
  } else throw new Error(`unknown BENCH_DB ${DB}`);
}

// --- statement counters -----------------------------------------------------------------------
let sqliteStatements = 0;
/** With BENCH_SQL_LOG=1: SQLite statements by text. */
export const sqliteTally = new Map();
const tallySqlite = (text) => {
  if (!process.env.BENCH_SQL_LOG) return;
  const key = String(text).replace(/\s+/g, ' ').slice(0, 160);
  sqliteTally.set(key, (sqliteTally.get(key) ?? 0) + 1);
};
const patchedSqlite = new Set();
/** Count every statement better-sqlite3 runs in this process (each copy the stores resolve). */
function patchSqlite(Database) {
  if (patchedSqlite.has(Database)) return;
  patchedSqlite.add(Database);
  const probe = new Database(':memory:');
  const proto = Object.getPrototypeOf(probe.prepare('select 1'));
  probe.close();
  for (const m of ['run', 'get', 'all', 'iterate', 'raw'].filter((k) => k !== 'raw')) {
    const orig = proto[m];
    proto[m] = function (...args) {
      sqliteStatements += 1;
      tallySqlite(this.source);
      return orig.apply(this, args);
    };
  }
  const exec = Database.prototype.exec;
  Database.prototype.exec = function (...args) {
    sqliteStatements += 1;
    tallySqlite(args[0]);
    return exec.apply(this, args);
  };
}

/**
 * A counter of the statements the engine's connections ran since `reset()`. Server-side on
 * Postgres/MySQL (see the header), so it sees every process on the database: a multi-process bench
 * reads it once, in the parent.
 */
export async function statementCounter() {
  if (DB === 'postgres') {
    const a = await pgAdmin(pgUrl);
    const read = async () => {
      const { rows } = await a.query(
        `SELECT coalesce(sum(calls), 0)::bigint AS n FROM pg_stat_statements
          WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND query NOT ILIKE '%pg_stat_statements%'`,
      );
      return Number(rows[0].n);
    };
    let base = 0;
    return {
      async reset() {
        await a.query('SELECT pg_stat_statements_reset()');
        base = await read();
      },
      async count() {
        return (await read()) - base;
      },
      close: () => a.end(),
    };
  }
  if (DB === 'mysql') {
    const a = await mysqlAdmin();
    const read = async () => {
      const [rows] = await a.query("SHOW GLOBAL STATUS LIKE 'Questions'");
      return Number(rows[0].Value);
    };
    let base = 0;
    return {
      async reset() {
        base = await read();
      },
      // Each read is a statement of its own: the one that read `base` and this one.
      async count() {
        return (await read()) - base - 1;
      },
      close: () => a.end(),
    };
  }
  let base = 0;
  return {
    async reset() {
      base = sqliteStatements;
    },
    async count() {
      return sqliteStatements - base;
    },
    close: async () => undefined,
  };
}

/** The Drizzle SQLite DDL the store's own spec creates its tables with (the store ships none). */
function drizzleSqliteDdl() {
  const src = readFileSync(`${ROOT}packages/store-drizzle/src/drizzle-state-store.spec.ts`, 'utf8');
  const m = src.match(/const DDL = `([\s\S]*?)`;/);
  if (!m) throw new Error('drizzle SQLite DDL not found');
  return m[1];
}

/**
 * Open the store on the (already reset) database, its tables created. `pool` caps the connections.
 * Resolves `{ store, close }`.
 */
export async function openStore(pool = 10) {
  if (STORE === 'drizzle') {
    const req = reqFrom('store-drizzle');
    if (DB === 'postgres') {
      const pg = req('pg');
      const { drizzle } = req('drizzle-orm/node-postgres');
      const { DrizzlePgStateStore } = await import(
        `${ROOT}packages/store-drizzle/dist/pg/index.js`
      );
      const p = new pg.Pool({ connectionString: pgUrl, max: pool });
      const store = new DrizzlePgStateStore(drizzle(p));
      await store.ensureSchema();
      return { store, close: () => p.end() };
    }
    if (DB === 'sqlite') {
      const Database = req('better-sqlite3');
      patchSqlite(Database);
      const { drizzle } = req('drizzle-orm/better-sqlite3');
      const { DrizzleStateStore } = await import(`${ROOT}packages/store-drizzle/dist/index.js`);
      const fresh = !existsSync(sqliteFile);
      const sqlite = new Database(sqliteFile);
      sqlite.pragma('journal_mode = WAL');
      sqlite.pragma('busy_timeout = 5000');
      if (fresh) sqlite.exec(drizzleSqliteDdl());
      return { store: new DrizzleStateStore(drizzle(sqlite)), close: async () => sqlite.close() };
    }
  }
  if (STORE === 'typeorm') {
    const req = reqFrom('store-typeorm');
    const { DataSource } = req('typeorm');
    const { ENTITIES, TypeOrmStateStore } = await import(
      `${ROOT}packages/store-typeorm/dist/index.js`
    );
    let options;
    if (DB === 'postgres') options = { type: 'postgres', url: pgUrl, extra: { max: pool } };
    else if (DB === 'mysql')
      options = { type: 'mysql', url: mysqlUrl, extra: { connectionLimit: pool } };
    else {
      patchSqlite(req('better-sqlite3'));
      options = {
        type: 'better-sqlite3',
        database: sqliteFile,
        enableWAL: true,
        prepareDatabase: (db) => db.pragma('busy_timeout = 5000'),
      };
    }
    const ds = new DataSource({ ...options, entities: [...ENTITIES] });
    await ds.initialize();
    const store = new TypeOrmStateStore(ds);
    await store.ensureSchema();
    return { store, close: () => ds.destroy() };
  }
  if (STORE === 'mikro') {
    const req = reqFrom('store-mikro-orm');
    const { ENTITIES, MikroOrmStateStore } = await import(
      `${ROOT}packages/store-mikro-orm/dist/index.js`
    );
    let orm;
    if (DB === 'postgres') {
      const { MikroORM } = req('@mikro-orm/postgresql');
      orm = await MikroORM.init({ clientUrl: pgUrl, entities: [...ENTITIES], pool: { max: pool } });
    } else if (DB === 'mysql') {
      const { MikroORM } = req('@mikro-orm/mysql');
      orm = await MikroORM.init({
        clientUrl: mysqlUrl,
        entities: [...ENTITIES],
        pool: { max: pool },
      });
    } else {
      const sqliteReq = createRequire(req.resolve('@mikro-orm/sqlite'));
      try {
        patchSqlite(sqliteReq('better-sqlite3'));
      } catch {
        /* a driver without better-sqlite3: statements are not counted */
      }
      const { MikroORM } = req('@mikro-orm/sqlite');
      orm = await MikroORM.init({ dbName: sqliteFile, entities: [...ENTITIES] });
      await orm.em.getConnection().execute('PRAGMA journal_mode = WAL');
      await orm.em.getConnection().execute('PRAGMA busy_timeout = 5000');
    }
    const store = new MikroOrmStateStore(orm);
    await store.ensureSchema();
    return { store, close: () => orm.close() };
  }
  if (STORE === 'prisma') {
    // The client each dialect's DB spec generates (gitignored), from this checkout's schemas: the
    // persisted layout is the same on both builds.
    const dir = `${here}packages/store-prisma`;
    const req = createRequire(`${dir}/package.json`);
    const { PrismaStateStore } = await import(`${ROOT}packages/store-prisma/dist/index.js`);
    const variant = {
      postgres: ['prisma/test.pg.prisma', 'pg-client', 'PRISMA_PG_URL', pgUrl],
      mysql: ['prisma/test.mysql.prisma', 'mysql-client', 'PRISMA_MYSQL_URL', mysqlUrl],
      // prisma.config.ts reads the URL from PRISMA_PG_URL first, whatever the provider.
      sqlite: ['prisma/test.prisma', 'client', 'PRISMA_PG_URL', `file:${sqliteFile}`],
    }[DB];
    const [schema, client, envName, url] = variant;
    const env = {
      ...process.env,
      PRISMA_PG_URL: undefined,
      PRISMA_MYSQL_URL: undefined,
      [envName]: url,
    };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    if (!existsSync(`${dir}/generated/${client}/index.js`) || process.env.BENCH_PRISMA_GENERATE) {
      execFileSync('npx', ['prisma', 'generate', '--schema', schema], {
        cwd: dir,
        env,
        stdio: 'ignore',
      });
    }
    execFileSync(
      'npx',
      // Onto the freshly dropped database (see resetDb): nothing to lose, so no data-loss flag.
      ['prisma', 'db', 'push', '--schema', schema],
      { cwd: dir, env, stdio: 'ignore' },
    );
    const { PrismaClient } = req(`${dir}/generated/${client}/index.js`);
    let adapter;
    if (DB === 'postgres') {
      const { PrismaPg } = req('@prisma/adapter-pg');
      adapter = new PrismaPg({ connectionString: url, max: pool });
    } else if (DB === 'mysql') {
      const { PrismaMariaDb } = req('@prisma/adapter-mariadb');
      const u = new URL(url);
      adapter = new PrismaMariaDb({
        host: u.hostname,
        port: Number(u.port),
        user: u.username,
        password: u.password,
        database: u.pathname.slice(1),
        connectionLimit: pool,
        allowPublicKeyRetrieval: true,
      });
    } else {
      const adapterReq = createRequire(req.resolve('@prisma/adapter-better-sqlite3'));
      patchSqlite(adapterReq('better-sqlite3'));
      const { PrismaBetterSqlite3 } = req('@prisma/adapter-better-sqlite3');
      adapter = new PrismaBetterSqlite3({ url });
    }
    const prisma = new PrismaClient({ adapter });
    await prisma.$connect();
    if (DB === 'sqlite') {
      await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
      await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
    }
    return { store: new PrismaStateStore(prisma), close: () => prisma.$disconnect() };
  }
  throw new Error(`unsupported BENCH_STORE=${STORE} BENCH_DB=${DB}`);
}
