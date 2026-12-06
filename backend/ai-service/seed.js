import { Client } from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { ensureDatabase } from '../db.config.js';
import { fetchSeedUsers } from '../user-service/seed.js';
import { fetchSeedRooms } from '../room-service/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const sql = `
  DO $$ BEGIN
    CREATE TYPE job_status AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;

  DO $$ BEGIN
    CREATE TYPE process_type AS ENUM ('AI_SUMMARY', 'AI_DIAGRAM', 'WEBSOCKET', 'CLIENT', 'SERVER');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;

  CREATE TABLE IF NOT EXISTS summaries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL,
    created_by UUID NOT NULL,
    from_message_id UUID,
    to_message_id UUID,
    content TEXT,
    status job_status NOT NULL DEFAULT 'PENDING',
    ai_model_used VARCHAR(255) NOT NULL,
    generated_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS summaries_room_id_idx ON summaries (room_id);

  CREATE TABLE IF NOT EXISTS diagrams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL,
    created_by UUID NOT NULL,
    version INT NOT NULL,
    mermaid_source TEXT,
    status job_status NOT NULL DEFAULT 'PENDING',
    ai_model_used VARCHAR(255) NOT NULL,
    generated_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS diagrams_room_version_idx ON diagrams (room_id, version);

  CREATE TABLE IF NOT EXISTS process_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    process_type process_type NOT NULL,
    status job_status NOT NULL DEFAULT 'RUNNING',
    room_id UUID,
    user_id UUID,
    summary_id UUID REFERENCES summaries(id) ON DELETE SET NULL,
    diagram_id UUID REFERENCES diagrams(id) ON DELETE SET NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    error_message TEXT
  );

  CREATE INDEX IF NOT EXISTS process_logs_status_started_idx ON process_logs (status, started_at);
`;

async function seedAi() {
  await ensureDatabase({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.AI_DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT),
  });

  // fetch two sample users from user
  const { userOneId, userTwoId } = await fetchSeedUsers();
  const { initialRoomId, frontendRoomId } = await fetchSeedRooms();

  if (!userOneId || !userTwoId || !initialRoomId || !frontendRoomId) {
    throw new Error(
      'Set SEED_USER_ONE_ID, SEED_USER_TWO_ID, SEED_INITIAL_ROOM_ID, and SEED_FRONTEND_ROOM_ID.',
    );
  }

  const client = new Client({
    user: process.env.AI_DB_USER || process.env.DB_USER,
    host: process.env.AI_DB_HOST || process.env.DB_HOST || 'localhost',
    database: process.env.AI_DB_NAME || 'ai_db',
    password: process.env.AI_DB_PASSWORD || process.env.DB_PASSWORD,
    port: Number(process.env.AI_DB_PORT || process.env.DB_PORT || 5432),
  });

  try {
    console.log('Seeding ai_db...');
    await client.connect();
    await client.query('BEGIN');
    await client.query(sql);

    const summaryRes = await client.query(
      `INSERT INTO summaries (
         room_id, created_by, from_message_id, to_message_id, content, status, ai_model_used, generated_at
       )
       VALUES ($1, $2, $3, $4, $5, 'SUCCEEDED', $6, CURRENT_TIMESTAMP)
       RETURNING id;`,
      [
        initialRoomId,
        userOneId,
        process.env.SEED_MSG_ONE_ID || null,
        process.env.SEED_MSG_TWO_ID || null,
        'Team kicked off the room and confirmed internal readiness for AI summaries.',
        'qwen3-32b',
      ],
    );

    const diagramRes = await client.query(
      `INSERT INTO diagrams (
         room_id, created_by, version, mermaid_source, status, ai_model_used, generated_at
       )
       VALUES ($1, $2, $3, $4, 'SUCCEEDED', $5, CURRENT_TIMESTAMP)
       RETURNING id;`,
      [
        frontendRoomId,
        userTwoId,
        1,
        'flowchart LR\n  Client -->|WS| Gateway[WebSocket Server]\n  Gateway --> Queue[(Job Queue)]\n  Queue --> Worker[AI Worker]',
        'qwen3-32b',
      ],
    );

    await client.query(
      `INSERT INTO process_logs (
         process_type, status, room_id, user_id, summary_id, diagram_id, completed_at
       )
       VALUES
         ('AI_SUMMARY', 'SUCCEEDED', $1, $2, $3, NULL, CURRENT_TIMESTAMP),
         ('AI_DIAGRAM', 'SUCCEEDED', $4, $5, NULL, $6, CURRENT_TIMESTAMP),
         ('WEBSOCKET', 'RUNNING', $1, $2, NULL, NULL, NULL);`,
      [
        initialRoomId,
        userOneId,
        summaryRes.rows[0].id,
        frontendRoomId,
        userTwoId,
        diagramRes.rows[0].id,
      ],
    );

    await client.query('COMMIT');
    console.log('Seeded ai_db successfully.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error seeding ai_db:', err);
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

seedAi();
