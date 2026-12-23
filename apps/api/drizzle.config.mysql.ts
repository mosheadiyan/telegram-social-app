import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  dialect: 'mysql',
  schema: './src/db/schema.mysql.ts',
  out: './drizzle-mysql',
  dbCredentials: { url: process.env.MYSQL_URL || process.env.DATABASE_URL || 'mysql://root:rootpass@127.0.0.1:3306/tgsocial' },
});
