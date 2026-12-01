import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/core/postgres/schema.ts',
  out: './drizzle-pg',
  dialect: 'postgresql',
  dbCredentials: {
    url:
      process.env.SOCIALSCOUT_PG_MIGRATION_URL ||
      process.env.DATABASE_URL ||
      'postgresql://socialscout_migrator@127.0.0.1:5432/socialscout',
  },
});
