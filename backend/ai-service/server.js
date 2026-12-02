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

app.listen(PORT, () => {
  console.log(`ai-service listening on ${PORT}.`);
});
