import { Client } from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { ensureDatabase } from '../db.config.js';
import { fetchSeedUsers } from '../user-service/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const sql = `
  CREATE EXTENSION IF NOT EXISTS pgcrypto;

  DO $$ BEGIN
    CREATE TYPE room_role AS ENUM ('OWNER', 'MEMBER');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;

  CREATE TABLE IF NOT EXISTS rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL,
    title VARCHAR(255) NOT NULL,
    description VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT rooms_owner_title_unique UNIQUE (owner_id, title)
  );

  CREATE INDEX IF NOT EXISTS rooms_owner_id_idx ON rooms (owner_id);

  CREATE TABLE IF NOT EXISTS room_users (
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id UUID NOT NULL,
    role room_role NOT NULL DEFAULT 'MEMBER',
    joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (room_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS room_users_user_id_idx ON room_users (user_id);

  CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    poster_id UUID NOT NULL,
    message TEXT,
    client_message_id VARCHAR(255) UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS messages_room_created_idx ON messages (room_id, created_at);

  CREATE TABLE IF NOT EXISTS invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    code VARCHAR(64) NOT NULL UNIQUE,
    created_by UUID NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,
    CHECK (expires_at > created_at)
  );

  CREATE INDEX IF NOT EXISTS invites_expires_at_idx ON invites (expires_at);
`;

// Creates room_db tables and seeds initial rooms, memberships, messages, and invite codes
async function seedRooms() {
  await ensureDatabase({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.ROOM_DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT),
  });

  const { userOneId, userTwoId } = await fetchSeedUsers();

  if (!userOneId || !userTwoId) {
    throw new Error(
      'Set SEED_USER_ONE_ID and SEED_USER_TWO_ID before seeding room_db.',
    );
  }

  if (!UUID_RE.test(userOneId) || !UUID_RE.test(userTwoId)) {
    throw new Error(
      'SEED_USER_ONE_ID and SEED_USER_TWO_ID must be valid UUIDs.',
    );
  }

  const client = new Client({
    user: process.env.ROOM_DB_USER || process.env.DB_USER,
    host: process.env.ROOM_DB_HOST || process.env.DB_HOST || 'localhost',
    database: process.env.ROOM_DB_NAME || 'room_db',
    password: process.env.ROOM_DB_PASSWORD || process.env.DB_PASSWORD,
    port: Number(process.env.ROOM_DB_PORT || process.env.DB_PORT || 5432),
  });

  // Swallows rollback or connection close errors during cleanup
  const ignoreCloseError = () => {};

  try {
    console.log('Seeding room_db...');
    await client.connect();
    await client.query('BEGIN');
    await client.query(sql);

    const room1 = await client.query(
      `INSERT INTO rooms (owner_id, title, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, title) DO UPDATE
        SET description = EXCLUDED.description,
          updated_at = CURRENT_TIMESTAMP
       RETURNING id;`,
      [
        userOneId,
        'Initial Room',
        'Sample room description for the initial room.',
      ],
    );

    const room2 = await client.query(
      `INSERT INTO rooms (owner_id, title, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, title) DO UPDATE
       SET description = EXCLUDED.description,
        updated_at = CURRENT_TIMESTAMP
       RETURNING id;`,
      [
        userTwoId,
        'Frontend',
        'Frontend system design notes, sequences, and API contracts.',
      ],
    );

    const initialRoomId = room1.rows[0].id;
    const frontendRoomId = room2.rows[0].id;

    await client.query(
      `INSERT INTO room_users (room_id, user_id, role)
       VALUES
         ($1, $2, 'OWNER'),
         ($1, $3, 'MEMBER'),
         ($4, $3, 'OWNER'),
         ($4, $2, 'MEMBER')
       ON CONFLICT (room_id, user_id) DO UPDATE
        SET role = EXCLUDED.role;`,
      [initialRoomId, userOneId, userTwoId, frontendRoomId],
    );

    const msg1 = await client.query(
      `INSERT INTO messages (room_id, poster_id, message, client_message_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (client_message_id) DO UPDATE SET message = EXCLUDED.message
       RETURNING id;`,
      [
        initialRoomId,
        userOneId,
        'Initial message posted in room.',
        'client-msg-001',
      ],
    );

    const msg2 = await client.query(
      `INSERT INTO messages (room_id, poster_id, message, client_message_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (client_message_id) DO UPDATE SET message = EXCLUDED.message
       RETURNING id;`,
      [
        initialRoomId,
        userTwoId,
        "Hey! let's test the AI generated summaries!",
        'client-msg-002',
      ],
    );

    await client.query(
      `INSERT INTO messages (room_id, poster_id, message, client_message_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (client_message_id) DO UPDATE SET message = EXCLUDED.message
       RETURNING id;`,
      [
        frontendRoomId,
        userTwoId,
        "Let's map out our APIs for the users schema.",
        'client-msg-003',
      ],
    );

    await client.query(
      `INSERT INTO invites (room_id, code, created_by, expires_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP + INTERVAL '7 days')
       ON CONFLICT (code) DO NOTHING;`,
      [initialRoomId, 'INIT-ROOM-INVITE', userOneId],
    );

    await client.query('COMMIT');
    console.log('Seeded room_db:', {
      initialRoomId,
      frontendRoomId,
      msgOneId: msg1.rows[0].id,
      msgTwoId: msg2.rows[0].id,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(ignoreCloseError);
    console.error('Error seeding room_db:', err);
    throw err;
  } finally {
    await client.end().catch(ignoreCloseError);
  }
}

// Queries and returns the UUIDs of the two seeded rooms for downstream seed scripts
export async function fetchSeedRooms() {
  const roomDBClient = new Client({
    user: process.env.DB_USER,
    host: process.env.DB_HOST || 'localhost',
    database: process.env.ROOM_DB_NAME || 'room_db',
    password: process.env.DB_PASSWORD || 'password',
    port: Number(process.env.DB_PORT || 5432),
  });

  // Swallows connection close errors after querying seed rooms
  const ignoreCloseError = () => {};

  try {
    await roomDBClient.connect();
    const res = await roomDBClient.query(
      `SELECT id, owner_id, title FROM rooms WHERE title = ANY($1::text[])`,
      [['Initial Room', 'Frontend']],
    );

    // Finds the Initial Room record in query results
    const initialRoom = res.rows.find((row) => row.title === 'Initial Room');
    // Finds the Frontend room record in query results
    const frontendRoom = res.rows.find((row) => row.title === 'Frontend');

    if (!initialRoom?.id || !frontendRoom?.id) {
      throw new Error(
        'Missing Initial Room or Frontend in room_db.title. Run room-service/seed.js first',
      );
    }

    return { initialRoomId: initialRoom.id, frontendRoomId: frontendRoom.id };
  } finally {
    await roomDBClient.end().catch(ignoreCloseError);
  }
}

seedRooms();
