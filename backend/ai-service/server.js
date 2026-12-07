import fs from 'node:fs';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import Groq from 'groq-sdk';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { createDbPool } from '../db.config.js';

dotenv.config({ path: '../.env' });

const app = express();
const PORT = process.env.AI_SERVICE_PORT || 4003;
const ROOM_SERVICE_URL =
  process.env.ROOM_SERVICE_URL || 'http://localhost:4002';
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';

const AI_MODEL =
  process.env.GROQ_MODEL || process.env.AI_MODEL || 'llama-3.3-70b-versatile';
const AI_API_URL =
  process.env.AI_API_URL || 'https://api.groq.com/openai/v1/chat/completions';
const AI_API_KEY = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_MOCK =
  String(process.env.AI_MODE || '').toLowerCase() === 'mock' ||
  String(process.env.AI_MOCK || '').toLowerCase() === 'true';

const groq = GROQ_API_KEY ? new Groq({ apiKey: GROQ_API_KEY }) : null;

const MAX_TOOL_CALLS = 5;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_ROOM_NAME_LEN = 120;

app.use(cors());
app.use(express.json({ limit: '64kb' }));

const pool = createDbPool({
  database: process.env.AI_DB_NAME || 'ai_db',
});

// Swagger UI at /docs (public)
const openapiDoc = YAML.parse(
  fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

/**
 * GET /health (public)
 */
app.get('/health', (req, res) => {
  res.status(200).json({
    service: 'ai-service',
    status: 'ok',
    port: Number(PORT),
    mockMode: AI_MOCK || !AI_API_KEY,
    maxToolCalls: MAX_TOOL_CALLS,
  });
});

// Internal x-api-key guard for all routes except /health and /docs
app.use((req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/docs')) {
    return next();
  }
  if (req.get('x-api-key') !== SERVICE_API_KEY) {
    return res.status(401).json({ error: 'Invalid or missing x-api-key.' });
  }
  next();
});

function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/**
 * Tool 1: Fetch messages from room-service internal endpoint (with x-api-key).
 * room-service returns newest-first; reverse into chronological order for summarization.
 */
async function getRoomMessages(roomId, limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const url = `${ROOM_SERVICE_URL}/internal/rooms/${encodeURIComponent(roomId)}/messages?limit=${safeLimit}`;

  const response = await fetchWithTimeout(url, {
    headers: {
      'x-api-key': SERVICE_API_KEY,
    },
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`room-service returned ${response.status}: ${errText}`);
  }

  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : payload.data || [];

  return rows
    .slice()
    .reverse()
    .map((msg) => ({
      message_id: msg.message_id || msg.id,
      poster_id: msg.poster_id || msg.username || 'unknown',
      body: msg.body || msg.message || msg.content || '',
      created_at: msg.created_at,
    }));
}

/**
 * Helper to keep Wikipedia extracts concise (1-2 sentences).
 */
function shortenDefinition(text = '') {
  const cleaned = String(text).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [cleaned];
  return sentences.slice(0, 2).join(' ').trim();
}

/**
 * Tool 2: Look up a short technology definition via Wikipedia REST API.
 * Falls back to OpenSearch if the direct page slug is missing or a disambiguation page.
 */
async function lookupWikipediaTerm(term) {
  const cleanTerm = String(term || '').trim();
  if (!cleanTerm) {
    return { term: '', found: false, definition: 'Empty search term.' };
  }

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'DevRooms-AI-Service/1.0',
  };

  async function fetchRestSummary(title) {
    const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
    const res = await fetchWithTimeout(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`,
      { headers },
    );
    if (!res.ok) return null;
    return res.json();
  }

  try {
    let data = await fetchRestSummary(cleanTerm);

    if (!data || data.type === 'disambiguation' || !data.extract) {
      const searchRes = await fetchWithTimeout(
        `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
          `${cleanTerm} software`,
        )}&limit=1&namespace=0&format=json`,
        { headers },
        8000,
      );

      if (searchRes.ok) {
        const searchJson = await searchRes.json();
        const bestTitle = searchJson?.[1]?.[0];
        if (bestTitle) {
          data = await fetchRestSummary(bestTitle);
        }
      }
    }

    if (!data || !data.extract) {
      return {
        term: cleanTerm,
        found: false,
        definition: `No Wikipedia summary found for "${cleanTerm}".`,
        url: null,
      };
    }

    return {
      term: cleanTerm,
      title: data.title || cleanTerm,
      found: true,
      definition: shortenDefinition(data.extract),
      url: data.content_urls?.desktop?.page || null,
    };
  } catch (err) {
    return {
      term: cleanTerm,
      found: false,
      definition: `Wikipedia lookup failed for "${cleanTerm}": ${err.message}`,
      url: null,
    };
  }
}

/**
 * Tool definitions exposed to Groq.
 */
const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_room_messages',
      description:
        'Fetch recent chat messages for a DevRooms room from room-service.',
      parameters: {
        type: 'object',
        properties: {
          roomId: { type: 'string', description: 'The room ID.' },
          limit: {
            type: 'number',
            description: 'Maximum number of messages to fetch (default 50).',
          },
        },
        required: ['roomId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_wikipedia_term',
      description:
        'Look up a short definition of a technology, framework, protocol, or developer term from Wikipedia REST API.',
      parameters: {
        type: 'object',
        properties: {
          term: {
            type: 'string',
            description: 'The technology term to look up.',
          },
        },
        required: ['term'],
      },
    },
  },
];

async function executeTool(name, args = {}) {
  if (name === 'get_room_messages') {
    return getRoomMessages(args.roomId, args.limit);
  }
  if (name === 'lookup_wikipedia_term') {
    return lookupWikipediaTerm(args.term);
  }
  return { error: `Unknown tool: ${name}` };
}

/**
 * Validates and normalizes the final structured JSON output before returning to clients.
 */
function validateSummaryPayload(payload, fallbackDefinitions = []) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Model output is not a valid JSON object.');
  }

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : 'Room summary';

  const summary =
    typeof payload.summary === 'string' && payload.summary.trim()
      ? payload.summary.trim()
      : '';

  if (!summary) {
    throw new Error(
      'Validated summary output must include a non-empty summary.',
    );
  }

  const points = Array.isArray(payload.points)
    ? payload.points
        .filter((p) => p && typeof p.text === 'string' && p.text.trim())
        .map((p) => ({
          label:
            typeof p.label === 'string' && p.label.trim()
              ? p.label.trim()
              : 'Note',
          text: p.text.trim(),
        }))
    : [];

  const definitionsSource =
    Array.isArray(payload.definitions) && payload.definitions.length > 0
      ? payload.definitions
      : fallbackDefinitions;

  const definitions = definitionsSource
    .filter(
      (d) =>
        d && typeof d.term === 'string' && typeof d.definition === 'string',
    )
    .map((d) => ({
      term: d.term.trim(),
      definition: d.definition.trim(),
      url: typeof d.url === 'string' ? d.url : null,
    }));

  return { title, summary, points, definitions };
}

/**
 * Detects common technology terms in messages for mock mode.
 */
function detectTechTerms(messages) {
  const knownTerms = [
    'React',
    'Node.js',
    'Express',
    'PostgreSQL',
    'SQL',
    'JWT',
    'JSON Web Token',
    'WebSocket',
    'Socket.IO',
    'REST',
    'API',
    'Docker',
    'Kubernetes',
    'TypeScript',
    'JavaScript',
    'Vite',
    'GraphQL',
    'Redis',
    'Microservices',
    'OAuth',
    'HTTP',
    'CSS',
    'HTML',
    'Python',
    'Git',
  ];

  const combinedText = messages.map((m) => m.body || '').join(' ');
  return knownTerms.filter((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(combinedText);
  });
}

/**
 * Mock mode: calls real room-service + real wiki-service (capped at MAX_TOOL_CALLS = 5)
 * without requiring a Groq API key.
 */
async function runMockSummaryAgent(roomId, roomName = 'Room') {
  const toolsUsed = [];

  // Tool Call #1: room-service
  const messages = await getRoomMessages(roomId, 50);
  toolsUsed.push('get_room_messages');

  const definitions = [];
  // Tool Calls #2..#5: Wikipedia REST API (strictly capped at 5 total tool calls)
  for (const term of detectTechTerms(messages)) {
    if (toolsUsed.length >= MAX_TOOL_CALLS) break;
    const wiki = await lookupWikipediaTerm(term);
    toolsUsed.pushed('lookup_wikipedia_term');
    if (wiki.found) {
      definitions.push({
        term: wiki.title || wiki.term,
        definition: wiki.definition,
        url: wiki.url,
      });
    }
  }

  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });

  const rawDraft =
    messages.length === 0
      ? {
          title: 'Room summary',
          summary: 'No messages were found in this room yet.',
          points: [{ label: 'Status', text: 'No conversation history yet.' }],
          definitions: [],
        }
      : {
          title: 'Room summary',
          summary: `Summary of ${messages.length} messages in ${roomName}: ${messages
            .slice(-3)
            .map((m) => m.body)
            .filter(Boolean)
            .join(' ')}`,
          points: [
            {
              label: 'Activity',
              text: `Reviewed ${messages.length} message(s) in ${roomName}`,
            },
          ],
          definitions,
        };

  const validated = validateSummaryPayload(rawDraft, definitions);

  return {
    roomId,
    roomName,
    dateLabel,
    ...validated,
    toolsUsed,
    aiGenerated: false,
    footerNote:
      'Generated by DevAgent (Mock Mode) via room-service & Wikipedia API',
  };
}

/**
 * Live Groq tool-calling agent loop (strictly capped at MAX_TOOL_CALLS = 5).
 */
async function runLiveSummaryAgent(roomId, roomName = 'Room') {
  const toolsUsed = [];
  const lookedUpDefinitions = [];

  const systemPrompt = `You are DevAgent. Summarize only facts present in room messages and definitions returned by tools; never invent information.
Use at most ${MAX_TOOL_CALLS} tool calls total.
Workflow:
1. Call get_room_messages for "${roomId}".
2. Call lookup_wikipedia_term for key technologies mentioned in messages.
3. Return ONLY valid JSON (no markdown):
{
  "title": "Room summary",
  "summary": "...",
  "points": [{ "label": "Key point", "text": "..." }],
  "definitions": [{ "term": "...", "definition": "...", "url": null }]
}`;

  const conversation = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Summarize room "${roomName}" (${roomId}).`,
    },
  ];

  async function callModel(includeTools) {
    if (!groq) {
      throw new Error('GROQ_API_KEY is not configured.');
    }

    const body = {
      model: AI_MODEL,
      messages: conversation,
      temperature: 0.2,
    };

    if (includeTools) {
      body.tools = TOOL_SCHEMAS;
      body.tool_choice = 'auto';
    }

    return groq.chat.completions.create(body, { timeout: REQUEST_TIMEOUT_MS });
  }

  let response = await callModel(conversation, true);
  let assistantMessage = response.choices?.[0].message;

  // Tool loop strictly bounded to MAX_TOOL_CALLS (5)
  while (
    assistantMessage?.tool_calls?.length > 0 &&
    toolsUsed.length < MAX_TOOL_CALLS
  ) {
    const remainingBudget = MAX_TOOL_CALLS - toolsUsed.length;
    const batch = assistantMessage.tool_calls.slice(0, remainingBudget);

    conversation.push({
      role: 'assistant',
      content: assistantMessage.content || null,
      tool_calls: batch,
    });

    for (const call of batch) {
      let parsedArgs = {};
      try {
        parsedArgs = JSON.parse(call.function.arguments || '{}');
      } catch {
        parsedArgs = {};
      }

      // Ensure roomId is always passed safely for Tool 1
      if (call.function.name === 'get_room_messages' && !parsedArgs.roomId) {
        parsedArgs.roomId = roomId;
      }

      const toolResult = await executeTool(call.function.name, parsedArgs);
      toolsUsed.push(call.function.name);

      if (call.function.name === 'lookup_wikipedia_term' && toolResult?.found) {
        lookedUpDefinitions.push({
          term: toolResult.title || toolResult.term,
          definition: toolResult.definition,
          url: toolResult.url,
        });
      }

      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify(toolResult),
      });
    }

    // If budget is exhausted, request final answer without tools
    const canStillUseTools = toolsUsed.length < MAX_TOOL_CALLS;
    if (!canStillUseTools) {
      conversation.push({
        role: 'user',
        content:
          'Tool call limit (5) reached. Produce the final JSON summary now using the gathered messages and Wikipedia definitions.',
      });
    }

    response = await callModel(conversation, canStillUseTools);
    assistantMessage = response.choices?.[0].message;
  }

  const rawContent = String(assistantMessage?.content || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  let parsed = JSON.parse(rawContent);
  const validated = validateSummaryPayload(parsed, lookedUpDefinitions);
  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });

  return {
    roomId,
    roomName,
    dateLabel,
    ...validated,
    toolsUsed,
    aiGenerated: true,
    footerNote: 'Generated by DevAgent via room-service & Wikipedia API',
  };
}

/**
 * GET /health
 */
app.get('/health', (req, res) => {
  res.status(200).json({
    service: 'ai-service',
    status: 'ok',
    port: Number(PORT),
    mockMode: AI_MOCK || !AI_API_KEY,
    maxToolCalls: MAX_TOOL_CALLS,
  });
});

/**
 * Shared summary handler (no diagram routes).
 */
async function handleCreateSummary(req, res) {
  const roomId = req.params.id || req.body?.roomId;
  const roomName =
    req.body?.roomName || req.body?.title || req.query?.roomName || 'Room';

  if (!roomId || typeof roomId !== 'string') {
    return res.status(400).json({ error: 'roomId is required.' });
  }
  if (String(roomName).length > MAX_ROOM_NAME_LEN) {
    return res
      .status(400)
      .json({ error: `roomName exceeds ${MAX_ROOM_NAME_LEN} characters.` });
  }

  try {
    if (AI_MOCK || !AI_API_KEY) {
      const mockResult = await runMockSummaryAgent(roomId, roomName);
      return res.status(200).json(mockResult);
    }

    const liveResult = await runLiveSummaryAgent(roomId, roomName);
    return res.status(200).json(liveResult);
  } catch (err) {
    console.error(`[ai-service] Error summarizing room ${roomId}:`, err);
    if (err.status === 429) {
      return res.status(429).json({
        error:
          'AI assistant is currently rate-limited. Please try again shortly',
      });
    }
  }

  // additional graceful degradation when live AI fails
  try {
    const fallback = await runMockSummaryAgent(roomId, roomName);
    return res.status(200).json({
      ...fallback,
      degraded: true,
      footerNote:
        'AI service temporarily unavailable; showing room summary without live LLM.',
    });
  } catch {
    return res
      .status(503)
      .json({ error: 'Ai summary service is currently unavailable.' });
  }
}

app.get('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summaries', handleCreateSummary);
app.post('/ai/rooms/:id/summary', handleCreateSummary);
app.post('/summaries', handleCreateSummary);

app.listen(PORT, () => {
  console.log(
    `ai-service listening on port ${PORT} (mock=${AI_MOCK || !AI_API_KEY})`,
  );
});
