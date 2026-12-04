import 'dotenv/config';
import express from 'express';
import { createDbPool } from '../db.config';

const app = express();
const PORT = process.env.PORT || 4003;
const GROQ_MODEL = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

app.use(express.json());
const pool = createDbPool({
  database: process.env.AI_DB_NAME || 'ai_db',
});

// call /internal/rooms/:id/members/:userId on room-service before gen summaries or diagrams
// call /internal/rooms/:id/message?limit=50 on room-service (for messages)

// internal
// DELETE /api/rooms/:id delete a room's summary, diagram, and process logs via it's id
app.listen(PORT, () => {
  console.log(`ai-service listening on ${PORT}.`);
});
