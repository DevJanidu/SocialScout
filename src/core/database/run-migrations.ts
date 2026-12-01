import { createDatabase } from './client';

async function main() {
  const ctx = await createDatabase();
  await ctx.runMigrations();
  const health = await ctx.checkHealth();
  console.log('PostgreSQL SocialScout initialized and migrated:', JSON.stringify(health, null, 2));
  await ctx.close();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
