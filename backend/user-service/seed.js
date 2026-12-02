import { Client } from 'pg';
import 'dotenv/config';

const sql = `
    CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(255) NOT NUL UNIQUE,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
`;

async function seedUsers() {
  const client = new Client({
    user: process.env.USER_DB_USER || process.env.DB_USER,
    host: process.env.USER_DB_HOST || process.env.DB_HOST || 'localhost',
    database: process.env.USER_DB_NAME || 'user_db',
    password: process.env.USER_DB_PASSWORD || process.env.USER_DB_PASSWORD,
    port: Number(process.env.USER_DB_PORT || process.env.DB_PORT || 5432),
  });

  console.log('Seeding user_db...');
  await client.connect();
  await client.query('BEGIN');
  await client.query(sql);

  try {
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
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error seeding user_db:', err);
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

seedUsers();
