import 'dotenv/config';
import express from 'express';
import pool from '../db.config';

const app = express();
const PORT = process.env.PORT || 4003;
const GROQ_MODEL = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b';
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

app.use(express.json());

app.listen(PORT, () => {
  console.log(`ai-service listening on ${PORT}.`);
});
