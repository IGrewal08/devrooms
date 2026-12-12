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
const PORT = Number(process.env.AI_SERVICE_PORT || 4003);
const ROOM_SERVICE_URL =
  process.env.ROOM_SERVICE_URL || 'http://localhost:4002';
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';
const WIKI_SERVICE_URL =
  process.env.WIKI_SERVICE_URL || 'http://localhost:4004';

const AI_MODEL =
  process.env.GROQ_MODEL || process.env.AI_MODEL || 'llama-3.3-70b-versatile';
const AI_API_KEY = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_MOCK =
  String(process.env.AI_MODE || '').toLowerCase() === 'mock' ||
  String(process.env.AI_MOCK || '').toLowerCase() === 'true';

const groq = AI_API_KEY ? new Groq({ apiKey: AI_API_KEY }) : null;

const MAX_TOOL_CALLS = 5;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_ROOM_NAME_LEN = 120;

// Regex matching standard UUID strings
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Validates that a value is a properly formatted UUID string
function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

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
  return next();
});

// Executes a fetch request with an AbortSignal timeout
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

  // Swallows body text read errors when formatting HTTP error details
  const ignoreTextError = () => '';

  const response = await fetchWithTimeout(url, {
    headers: {
      'x-api-key': SERVICE_API_KEY,
    },
  });

  if (!response.ok) {
    const errText = await response.text().catch(ignoreTextError);
    throw new Error(`room-service returned ${response.status}: ${errText}`);
  }

  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : payload.data || [];

  // Reverses newest-first rows into chronological order and maps message fields
  const mapChronologicalMessage = (msg) => ({
    message_id: msg.message_id || msg.id,
    poster_id: msg.poster_id || msg.username || 'unknown',
    body: msg.body || msg.message || msg.content || '',
    created_at: msg.created_at,
  });

  return rows.slice().reverse().map(mapChronologicalMessage);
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

  try {
    const url = `${WIKI_SERVICE_URL}/wiki/summary/${encodeURIComponent(cleanTerm)}`;
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          Accept: 'application/json',
          'x-api-key': SERVICE_API_KEY,
        },
      },
      8000,
    );

    if (res.status === 404) {
      return {
        term: cleanTerm,
        found: false,
        definition: `No wikipedia summary found for ${cleanTerm}`,
        url: null,
      };
    }

    if (!res.ok) {
      return {
        term: cleanTerm,
        found: false,
        definition: `Wikipedia lookup unavailable for "${cleanTerm}"`,
        url: null,
      };
    }

    const data = await res.json();
    return {
      term: cleanTerm,
      title: data.title || cleanTerm,
      found: Boolean(data.found ?? data.definition),
      definition: data.definition || '',
      url: data.url || null,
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
        'Look up a short definition of a technology, framework, protocol, or developer term from Wikipedia.',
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

// Dispatches a named tool call requested by the model or mock summary agent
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

  // Filters and formats bullet points from the summary draft
  const filterValidPoint = (p) =>
    p && typeof p.text === 'string' && p.text.trim();
  const formatPoint = (p) => ({
    label:
      typeof p.label === 'string' && p.label.trim() ? p.label.trim() : 'Note',
    text: p.text.trim(),
  });

  const points = Array.isArray(payload.points)
    ? payload.points.filter(filterValidPoint).map(formatPoint)
    : [];

  const definitionsSource =
    Array.isArray(payload.definitions) && payload.definitions.length > 0
      ? payload.definitions
      : fallbackDefinitions;

  // Filters and normalizes term definitions
  const filterValidDefinition = (d) =>
    d && typeof d.term === 'string' && typeof d.definition === 'string';
  const formatDefinition = (d) => ({
    term: d.term.trim(),
    definition: d.definition.trim(),
    url: typeof d.url === 'string' ? d.url : null,
  });

  const definitions = definitionsSource
    .filter(filterValidDefinition)
    .map(formatDefinition);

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

  // Checks whether a known technology term appears as a word in the combined messages
  const matchesTerm = (term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(combinedText);
  };

  return knownTerms.filter(matchesTerm);
}

/**
 * Mock mode: calls real room-service + real wiki-service (capped at MAX_TOOL_CALLS = 5)
 * without requiring a Groq API key.
 */
async function runMockSummaryAgent(roomId, roomName = 'Room') {
  const toolsUsed = [];

  const messages = await getRoomMessages(roomId, 50);
  toolsUsed.push('get_room_messages');

  const definitions = [];
  for (const term of detectTechTerms(messages)) {
    if (toolsUsed.length >= MAX_TOOL_CALLS) break;
    const wiki = await lookupWikipediaTerm(term);
    toolsUsed.push('lookup_wikipedia_term');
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

  // Extracts recent non-empty message bodies for the mock summary snippet
  const recentSnippets = messages
    .slice(-3)
    .map((m) => m.body)
    .filter(Boolean)
    .join(' ');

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
          summary: `Key discussion in ${roomName} across ${messages.length} messages: ${recentSnippets}`,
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
Call get_room_messages for "${roomId}" first, and call lookup_wikipedia_term for key technologies mentioned in messages.
When finished calling tools, respond with ONLY a valid JSON object (no markdown fences):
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

  // Sends the conversation to Groq with optional tool definitions
  async function callModel(includeTools) {
    if (!groq) {
      throw new Error('GROQ_API_KEY is not configured.');
    }

    const body = {
      model: AI_MODEL,
      messages: conversation,
      temperature: 0.1,
    };

    if (includeTools) {
      body.tools = TOOL_SCHEMAS;
      body.tool_choice = 'auto';
    }

    return groq.chat.completions.create(body, { timeout: REQUEST_TIMEOUT_MS });
  }

  let response = await callModel(true);
  let assistantMessage = response.choices?.[0]?.message;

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
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || '{}');
      } catch {
        args = {};
      }

      if (call.function.name === 'get_room_messages' && !args.roomId) {
        args.roomId = roomId;
      }

      const toolResult = await executeTool(call.function.name, args);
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

    const canContinueTools = toolsUsed.length < MAX_TOOL_CALLS;
    if (!canContinueTools) {
      conversation.push({
        role: 'user',
        content:
          'Tool call limit reached. Output only the final JSON summary object now.',
      });
    }

    response = await callModel(canContinueTools);
    assistantMessage = response.choices?.[0]?.message;
  }

  const rawContent = String(assistantMessage?.content || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  const parsed = JSON.parse(rawContent);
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
 * Save summaries in ai db one per room
 */
async function saveRoomSummary({ roomId, userId, content, modelUsed }) {
  if (!roomId || typeof roomId !== 'string' || !roomId.trim()) {
    throw new Error('Cannot save summary: roomId is required.');
  }

  const cleanRoomId = roomId.trim();
  const creatorId = isUuid(userId) ? userId : cleanRoomId;
  const summaryContent = String(content || '').trim();

  const inserted = await pool.query(
    `INSERT INTO summaries (
       room_id, created_by, content, status, ai_model_used, generated_at
     )
     VALUES ($1, $2, $3, 'SUCCEEDED', $4, NOW())
     RETURNING id, room_id, content, ai_model_used, generated_at`,
    [cleanRoomId, creatorId, summaryContent, modelUsed || 'unknown'],
  );

  const summaryRow = inserted.rows[0];

  await pool.query(
    `INSERT INTO process_logs (
       process_type, status, room_id, user_id, summary_id, completed_at
     )
     VALUES ('AI_SUMMARY', 'SUCCEEDED', $1, $2, $3, NOW())`,
    [cleanRoomId, creatorId, summaryRow.id],
  );

  return summaryRow;
}

/**
 * take summaries from ai-service and create a post in room messages
 */
async function postSummaryToRoomChat({ roomId, userId, summaryText }) {
  if (!userId || !summaryText) return null;

  const url = `${ROOM_SERVICE_URL}/internal/rooms/${encodeURIComponent(roomId)}/messages`;

  // Swallows body text read errors when formatting HTTP error details
  const ignoreTextError = () => '';

  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': SERVICE_API_KEY,
        'x-user-id': String(userId),
      },
      body: JSON.stringify({
        userId,
        body: summaryText,
        isAi: true,
      }),
    },
    8000,
  );

  if (!res.ok) {
    const errText = await res.text().catch(ignoreTextError);
    throw new Error(
      `room-service internal message post failed (${res.status}): ${errText}`,
    );
  }

  return res.json();
}

/**
 * GET /rooms/:id/summary -> Fetch latest persisted summary without calling Groq
 */
app.get('/rooms/:id/summary', async (req, res) => {
  const roomId = req.params.id;
  if (!isUuid(roomId)) {
    return res.status(400).json({ error: 'Invalid room id.' });
  }

  try {
    const result = await pool.query(
      `SELECT id, room_id, content, ai_model_used, generated_at
       FROM summaries
       WHERE room_id = $1 AND status = 'SUCCEEDED'
       ORDER BY generated_at DESC, created_at DESC
       LIMIT 1`,
      [roomId],
    );

    if (!result.rows[0]) {
      return res.status(200).json({ roomId, summary: null });
    }

    const row = result.rows[0];
    return res.status(200).json({
      roomId,
      summary: row.content,
      aiGenerated: row.ai_model_used !== 'mock',
      generatedAt: row.generated_at,
    });
  } catch (err) {
    console.error('[ai-service] Error fetching summary:', err);
    return res.status(503).json({ error: 'Failed to load room summary.' });
  }
});

/**
 * Shared summary handler
 */
async function handleCreateSummary(req, res) {
  const roomId = req.params.id || req.body?.roomId;
  const roomName =
    req.body?.roomName || req.body?.title || req.query?.roomName || 'Room';
  const userId = req.body?.userId || req.get('x-user-id') || null;

  if (!roomId || typeof roomId !== 'string' || !isUuid(roomId.trim())) {
    return res.status(400).json({ error: 'Valid roomId is required.' });
  }
  if (String(roomName).length > MAX_ROOM_NAME_LEN) {
    return res
      .status(400)
      .json({ error: `roomName exceeds ${MAX_ROOM_NAME_LEN} characters.` });
  }

  // Logs chat post failures without throwing
  const logChatPostError = (err) => {
    console.error('[ai-service] Failed to post summary to chat:', err);
    return null;
  };

  // Swallows errors when saving fallback summaries
  const ignoreFallbackSaveError = () => {};

  try {
    const summaryResult =
      AI_MOCK || !AI_API_KEY
        ? await runMockSummaryAgent(roomId, roomName)
        : await runLiveSummaryAgent(roomId, roomName);

    const modelUsed = summaryResult.aiGenerated ? AI_MODEL : 'mock';
    await saveRoomSummary({
      roomId,
      userId,
      content: summaryResult.summary,
      modelUsed,
    });

    const postedMessage = await postSummaryToRoomChat({
      roomId,
      userId,
      summaryText: summaryResult.summary,
    }).catch(logChatPostError);

    return res.status(200).json({
      ...summaryResult,
      postedMessage,
    });
  } catch (err) {
    console.error(`[ai-service] Error summarizing room ${roomId}:`, err);
    if (err?.status === 429) {
      return res.status(429).json({
        error:
          'AI assistant is currently rate-limited. Please try again shortly',
      });
    }
  }

  // Graceful degradation when live AI fails
  try {
    const fallback = await runMockSummaryAgent(roomId, roomName);
    await saveRoomSummary({
      roomId,
      userId,
      content: fallback.summary,
      modelUsed: 'mock',
    }).catch(ignoreFallbackSaveError);

    const postedMessage = await postSummaryToRoomChat({
      roomId,
      userId,
      summaryText: fallback.summary,
    }).catch(logChatPostError);

    return res.status(200).json({
      ...fallback,
      postedMessage,
      degraded: true,
      footerNote:
        'AI service temporarily unavailable; showing room summary without live LLM.',
    });
  } catch {
    return res
      .status(503)
      .json({ error: 'AI summary service is currently unavailable.' });
  }
}

app.post('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summaries', handleCreateSummary);
app.post('/ai/rooms/:id/summary', handleCreateSummary);
app.post('/summaries', handleCreateSummary);

app.listen(PORT, () => {
  console.log(
    `ai-service listening on port ${PORT} (mock=${AI_MOCK || !AI_API_KEY})`,
  );
});
