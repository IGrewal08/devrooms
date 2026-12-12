import { Client } from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { ensureDatabase } from '../db.config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const sql = `
    CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(255) NOT NULL UNIQUE,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
`;

// Creates the users table if needed and inserts or updates default seed users
async function seedUsers() {
  await ensureDatabase({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.USER_DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT),
  });

  const client = new Client({
    user: process.env.USER_DB_USER || process.env.DB_USER,
    host: process.env.USER_DB_HOST || process.env.DB_HOST || 'localhost',
    database: process.env.USER_DB_NAME || 'user_db',
    password: process.env.USER_DB_PASSWORD || 'password',
    port: Number(process.env.USER_DB_PORT || process.env.DB_PORT || 5432),
  });

  const ignoreCloseError = () => {};

  try {
    console.log('Seeding user_db...');
    await client.connect();
    await client.query('BEGIN');
    await client.query(sql);

    const res1 = await client.query(
      `INSERT INTO users (username, password)
       VALUES ($1, $2)
       ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username
       RETURNING id, username;`,
      [
        'test_user_one',
        '$2b$10$examplehashforseeduserone0000000000000000000000000001',
      ],
    );

    const res2 = await client.query(
      `INSERT INTO users (username, password)
       VALUES ($1, $2)
       ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username
       RETURNING id, username;`,
      [
        'test_user_two',
        '$2b$10$examplehashforseedusertwo0000000000000000000000000002',
      ],
    );

    await client.query('COMMIT');
    console.log('Seeded users:', {
      userOneId: res1.rows[0].id,
      userTwoId: res2.rows[0].id,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(ignoreCloseError);
    console.error('Error seeding user_db:', err);
    throw err;
  } finally {
    await client.end().catch(ignoreCloseError);
  }
}

// Queries and returns the UUIDs of the two seeded test accounts for downstream seed scripts
export async function fetchSeedUsers() {
  const userDBClient = new Client({
    user: process.env.DB_USER,
    host: process.env.DB_HOST || 'localhost',
    database: process.env.USER_DB_NAME || 'user_db',
    password: process.env.DB_PASSWORD || 'password',
    port: Number(process.env.DB_PORT || 5432),
  });

  const ignoreCloseError = () => {};

  try {
    await userDBClient.connect();
    const res = await userDBClient.query(
      `SELECT id, username FROM users WHERE username = ANY($1::text[])`,
      [['test_user_one', 'test_user_two']],
    );

    // Finds test_user_one in query results
    const userOne = res.rows.find((row) => row.username === 'test_user_one');
    // Finds test_user_two in query results
    const userTwo = res.rows.find((row) => row.username === 'test_user_two');

    if (!userOne?.id || !userTwo?.id) {
      throw new Error(
        'Missing test_user_one or test_user_two in user_db.users. Run user-service/seed.js first',
      );
    }

    return { userOneId: userOne.id, userTwoId: userTwo.id };
  } finally {
    await userDBClient.end().catch(ignoreCloseError);
  }
}

seedUsers();
