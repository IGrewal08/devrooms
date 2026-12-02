import { Pool } from 'pg';
import 'dotenv/config';

/**
 * Manage DB connections my limiting active users to 10, ideal users are kicked out of connection after 60 seconds.
 * export as function to create/open a pool per microservice that needs it.
 * Automatic opening and closing new connections.
 */
export function createDbPool(overrides = {}) {
  return new Pool({
    user: overrides.user ?? process.env.DB_USER,
    host: overrides.host ?? process.env.DB_HOST ?? 'localhost',
    database: overrides.database ?? process.env.DB_NAME,
    password: overrides.password ?? process.env.DB_PASSWORD,
    port: Number(overrides.port ?? process.env.DB_PORT ?? 5432),
    max: 10,
    idleTimeoutMillis: 60000,
  });
}
