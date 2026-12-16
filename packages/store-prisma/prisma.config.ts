import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const here = dirname(fileURLToPath(import.meta.url));

// The test schemas target SQLite, Postgres and MySQL; the CLI resolves the connection with the
// env var of the schema under test, falling back to the committed SQLite test database.
const databaseUrl =
  process.env.PRISMA_PG_URL ??
  process.env.PRISMA_MYSQL_URL ??
  `file:${resolve(here, 'prisma/test.db')}`;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: { url: databaseUrl },
});
