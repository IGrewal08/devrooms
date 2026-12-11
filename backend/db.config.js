import { Pool, Client } from 'pg';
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

/**
 * Ensure a db for this service already exists, if not create a new db before seeding tables
 */
export async function ensureDatabase({
  user,
  host = 'localhost',
  password,
  port = 5432,
  database,
}) {
  if (!database) {
    throw new Error(`Invalid database name: ${database}`);
  }

  const adminClient = new Client({
    user,
    host,
    password,
    port: Number(port),
    database: 'postgres', // connect to default
  });

  try {
    await adminClient.connect();
    const exists = await adminClient.query(
      'SELECT * FROM pg_database WHERE datname = $1',
      [database],
    );

    if (exists.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${database}"`);
      console.log(`Created PostgreSQL database "${database}"`);
    }
  } catch (err) {
    throw new Error(
      'An issued occurred while trying to connect to postgres with adminClient.',
    );
  } finally {
    await adminClient.end().catch(() => {});
  }
}
