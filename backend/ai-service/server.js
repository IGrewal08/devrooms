import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import pool from '../db.config.js';

dotenv.config({ path: '../.env' });

const app = express();
const PORT = process.env.AI_SERVICE_PORT || 4003;
const ROOM_SERVICE_URL = process.env.ROOM_SERVICE_URL || 'http://localhost:4002';
const WIKI_SERVICE_URL = process.env.WIKI_SERVICE_URL || 'http://localhost:4004';
const INTERNAL_API_KEY =
    process.env.INTERNAL_API_KEY || 'devrooms-internal-key';
const AI_API_URL =
    process.env.AI_API_URL || 'https://api.groq.com/openai/v1/chat/completions';
const AI_MODEL = process.env.AI_MODEL || 'llama-3.3-70b-versatile';
const AI_API_KEY = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_MOCK = String(process.env.AI_MOCK || '').toLowerCase() === 'true';

const MAX_TOOL_CALLS = 5;
const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

app.use(cors());
app.use(express.json());

/**
- Tool 1: Fetch messages from room-service internal endpoint.
- room-service returns newest-first; reverse into chronological order for summarization.
 */
async function getRoomMessages(roomId, limit = 50) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const url = `${ROOM_SERVICE_URL}/internal/rooms/${encodeURIComponent(roomId)}/messages?limit=${safeLimit}`;

    const response = await fetch(url);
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
- Helper to keep Wikipedia extracts concise (1-2 sentences).
 */
function shortenDefinition(text = '') {
    const cleaned = String(text).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [cleaned];
    return sentences.slice(0, 2).join(' ').trim();
}

/**
- Tool 2: Look up a short technology definition via internal wiki-service.
 */
async function lookupWikipediaTerm(term) {
    const cleanTerm = String(term || '').trim();
    if (!cleanTerm) {
        return { term: '', found: false, definition: 'Empty search term.', url: null };
    }

    try {
        const res = await fetch(
            `${WIKI_SERVICE_URL}/internal/wiki/summary?term=${encodeURIComponent(cleanTerm)}`,
            {
                headers: {
                    Accept: 'application/json',
                    'x-internal-key': INTERNAL_API_KEY,
                },
            },
        );

        const data = await res.json().catch(() => null);

        if (!res.ok || !data || !data.found || !data.extract) {
            return {
                term: cleanTerm,
                found: false,
                definition:
                    data?.error || `No Wikipedia summary found for "${cleanTerm}".`,
                url: null,
            };
        }

        return {
            term: cleanTerm,
            title: data.title || cleanTerm,
            found: true,
            definition: shortenDefinition(data.extract),
            url: data.url || null,
        };
    } catch (err) {
        return {
            term: cleanTerm,
            found: false,
            definition: `wiki-service lookup failed for "${cleanTerm}": ${err.message}`,
            url: null,
        };
    }
}

/**
- OpenAI/Groq-compatible tool definitions exposed to the LLM.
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
                    roomId: { type: 'string', description: 'The room UUID.' },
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
                'Look up a short definition of a technology, framework, protocol, or developer term via internal wiki-service.',
            parameters: {
                type: 'object',
                properties: {
                    term: {
                        type: 'string',
                        description:
                            'The technology term to look up (e.g., "PostgreSQL", "JWT", "React", "WebSocket").',
                    },
                },
                required: ['term'],
            },
        },
    },
];

/**
- Executes a single tool by name and returns JSON-serializable output.
 */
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
- Detects common technology terms in messages for mock/fallback mode.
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
    const found = [];

    for (const term of knownTerms) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\b${escaped}\\b`, 'i');
        if (regex.test(combinedText) && !found.includes(term)) {
            found.push(term);
        }
    }

    return found;
}

/**
- Runs the 2-tool flow in mock mode (calls real room-service + internal wiki-service,
- capped at MAX_TOOL_CALLS = 5) so mock mode works without an external LLM key.
 */
async function runMockSummaryAgent(roomId, roomName = 'Room') {
    let toolCallsUsed = 0;

    // Tool Call #1: room-service
    const messages = await getRoomMessages(roomId, 50);
    toolCallsUsed += 1;

    const techTerms = detectTechTerms(messages);
    const definitions = [];

    // Tool Calls #2..#5: internal wiki-service (strictly capped at 5 total tool calls)
    for (const term of techTerms) {
        if (toolCallsUsed >= MAX_TOOL_CALLS) break;
        const result = await lookupWikipediaTerm(term);
        toolCallsUsed += 1;
        if (result.found) {
            definitions.push({
                term: result.title || result.term,
                definition: result.definition,
                url: result.url,
            });
        }
    }

    const dateLabel = new Date().toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
    });

    if (messages.length === 0) {
        return {
            roomId,
            title: 'Room summary',
            roomName,
            dateLabel,
            summary: 'No messages were found in this room yet.',
            points: [{ label: 'Status', text: 'No conversation history to summarize.' }],
            definitions: [],
            toolCallsUsed,
            mock: true,
            footerNote: 'Generated by DevAgent (Mock Mode) via room-service & wiki-service',
        };
    }

    const previewSnippets = messages
        .slice(-3)
        .map((m) => m.body)
        .filter(Boolean);

    const defSummaryClause =
        definitions.length > 0
            ? ` Mentioned technologies: ${definitions
                .map((d) => `${d.term} (${d.definition})`)
                .join(' ')}`
            : '';

    const points = [
        {
            label: 'Activity',
            text: `Reviewed ${messages.length} message(s) in ${roomName}.`,
        },
        {
            label: 'Recent focus',
            text: previewSnippets.join(' | '),
        },
        ...definitions.map((d) => ({
            label: `Term (${d.term})`,
            text: d.definition,
        })),
    ];

    return {
        roomId,
        title: 'Room summary',
        roomName,
        dateLabel,
        summary: `Summary of ${messages.length} messages in ${roomName}: ${previewSnippets.join(' ')}.${defSummaryClause}`,
        points,
        definitions,
        toolCallsUsed,
        mock: true,
        footerNote: 'Generated by DevAgent (Mock Mode) via room-service & wiki-service',
    };
}

/**
- Runs the LLM agent loop with tool calling (max 5 tool calls total).
 */
async function runLiveSummaryAgent(roomId, roomName = 'Room') {
    let toolCallsUsed = 0;
    const lookedUpDefinitions = [];

    const systemPrompt = `You are DevAgent, a concise developer collaboration assistant inside DevRooms.
Your ONLY job is to summarize a chat room and inject short Wikipedia definitions for technologies mentioned in the messages.
Workflow:
1. First call get_room_messages for roomId "${roomId}".
2. Identify key technologies, frameworks, protocols, or tools mentioned in the messages.
3. Call lookup_wikipedia_term for the most important mentioned technologies (you have a strict total budget of ${MAX_TOOL_CALLS} tool calls including get_room_messages).
4. Once you have the messages and definitions, return ONLY valid JSON matching this exact schema (no markdown fences):
{
  "title": "Room summary",
  "summary": "Concise paragraph summarizing the chat with technology definitions naturally woven in.",
  "points": [
    { "label": "Focus", "text": "..." },
    { "label": "Key discussion", "text": "..." },
    { "label": "Next step", "text": "..." }
  ],
  "definitions": [
    { "term": "Technology Name", "definition": "Short Wikipedia definition.", "url": "https://..." }
  ]
}`;

    const conversation = [
        { role: 'system', content: systemPrompt },
        {
            role: 'user',
            content: `Summarize room "${roomName}" (roomId: ${roomId}) and inject short Wikipedia definitions for any technologies mentioned.`,
        },
    ];

    async function callModel(includeTools = true) {
        const body = {
            model: AI_MODEL,
            messages: conversation,
            temperature: 0.2,
        };

        if (includeTools) {
            body.tools = TOOL_SCHEMAS;
            body.tool_choice = 'auto';
        }

        const res = await fetch(AI_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${AI_API_KEY}`,
            },
            body: JSON.stringify(body),
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`LLM API returned ${res.status}: ${errText}`);
        }

        const json = await res.json();
        return json.choices?.[0]?.message;
    }

    let assistantMessage = await callModel(true);

    // Tool loop strictly bounded to MAX_TOOL_CALLS (5)
    while (
        assistantMessage?.tool_calls &&
        assistantMessage.tool_calls.length > 0 &&
        toolCallsUsed < MAX_TOOL_CALLS
    ) {
        const remainingBudget = MAX_TOOL_CALLS - toolCallsUsed;
        const callsToRun = assistantMessage.tool_calls.slice(0, remainingBudget);

        conversation.push({
            role: 'assistant',
            content: assistantMessage.content || null,
            tool_calls: callsToRun,
        });

        for (const toolCall of callsToRun) {
            let parsedArgs = {};
            try {
                parsedArgs = JSON.parse(toolCall.function.arguments || '{}');
            } catch {
                parsedArgs = {};
            }

            // Ensure roomId is always passed safely for Tool 1
            if (toolCall.function.name === 'get_room_messages' && !parsedArgs.roomId) {
                parsedArgs.roomId = roomId;
            }

            const toolResult = await executeTool(toolCall.function.name, parsedArgs);
            toolCallsUsed += 1;

            if (
                toolCall.function.name === 'lookup_wikipedia_term' &&
                toolResult?.found
            ) {
                lookedUpDefinitions.push({
                    term: toolResult.title || toolResult.term,
                    definition: toolResult.definition,
                    url: toolResult.url,
                });
            }

            conversation.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                name: toolCall.function.name,
                content: JSON.stringify(toolResult),
            });
        }

        // If budget is exhausted, request final answer without tools
        const canStillUseTools = toolCallsUsed < MAX_TOOL_CALLS;
        if (!canStillUseTools) {
            conversation.push({
                role: 'user',
                content:
                    'Tool call limit (5) reached. Produce the final JSON summary now using the gathered messages and Wikipedia definitions.',
            });
        }

        assistantMessage = await callModel(canStillUseTools);
    }

    const rawContent = String(assistantMessage?.content || '').trim();
    const stripped = rawContent
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

    let parsed = null;
    try {
        parsed = JSON.parse(stripped);
    } catch {
        parsed = {
            title: 'Room summary',
            summary: rawContent || 'Summary generated.',
            points: [{ label: 'Summary', text: rawContent || 'Summary generated.' }],
            definitions: lookedUpDefinitions,
        };
    }

    const dateLabel = new Date().toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
    });

    return {
        roomId,
        title: parsed.title || 'Room summary',
        roomName,
        dateLabel,
        summary: parsed.summary || '',
        points: Array.isArray(parsed.points) ? parsed.points : [],
        definitions:
            Array.isArray(parsed.definitions) && parsed.definitions.length > 0
                ? parsed.definitions
                : lookedUpDefinitions,
        toolCallsUsed,
        mock: false,
        footerNote: 'Generated by DevAgent via room-service & wiki-service',
    };
}

/**
- Persists generated summary to PostgreSQL (non-fatal if DB is unavailable).
 */
async function saveSummaryToDb(roomId, userId, result) {
    if (!UUID_RE.test(roomId)) return null;
    const safeUserId = userId && UUID_RE.test(userId) ? userId : null;

    try {
        const saved = await pool.query(
            `INSERT INTO summaries (
                room_id, created_by, title, summary, points, definitions,
                status, ai_model_used, generated_at
             )
             VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'SUCCEEDED', $7, CURRENT_TIMESTAMP)
             RETURNING summary_id, generated_at`,
            [
                roomId,
                safeUserId,
                result.title || 'Room summary',
                result.summary || '',
                JSON.stringify(result.points || []),
                JSON.stringify(result.definitions || []),
                result.mock ? 'mock' : AI_MODEL,
            ],
        );
        return saved.rows[0] || null;
    } catch (err) {
        console.warn('[ai-service] Could not persist summary to DB:', err.message);
        return null;
    }
}

/**
- GET /health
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
- GET /rooms/:id/summary — returns the latest persisted summary for a room.
 */
async function handleGetLatestSummary(req, res) {
    const roomId = req.params.id;
    if (!roomId || !UUID_RE.test(roomId)) {
        return res.status(400).json({ error: 'Valid roomId UUID is required.' });
    }

    try {
        const result = await pool.query(
            `SELECT s.summary_id, s.room_id, r.title AS room_name, s.title, s.summary,
                    s.points, s.definitions, s.ai_model_used, s.generated_at
             FROM summaries s
             JOIN rooms r ON r.room_id = s.room_id
             WHERE s.room_id = $1
             ORDER BY s.generated_at DESC
             LIMIT 1`,
            [roomId],
        );

        if (!result.rows[0]) {
            return res.status(404).json({ error: 'No summary generated for this room yet.' });
        }

        const row = result.rows[0];
        return res.status(200).json({
            summaryId: row.summary_id,
            roomId: row.room_id,
            roomName: row.room_name || 'Room',
            title: row.title || 'Room summary',
            dateLabel: new Date(row.generated_at).toLocaleDateString('en-US', {
                month: 'long',
                day: 'numeric',
            }),
            summary: row.summary,
            points: row.points || [],
            definitions: row.definitions || [],
            footerNote: 'Generated by DevAgent via room-service & wiki-service',
            generatedAt: row.generated_at,
        });
    } catch (err) {
        console.error(`[ai-service] Error fetching summary for room ${roomId}:`, err);
        return res.status(500).json({ error: 'Failed to retrieve room summary.' });
    }
}

/**
- Shared summary creation handler (no diagram routes).
 */
async function handleCreateSummary(req, res) {
    const roomId = req.params.id || req.body?.roomId;
    const roomName = req.body?.roomName || req.body?.title || req.query?.roomName || 'Room';

    if (!roomId) {
        return res.status(400).json({ error: 'roomId is required.' });
    }

    try {
        const useMock = AI_MOCK || !AI_API_KEY;
        const result = useMock
            ? await runMockSummaryAgent(roomId, roomName)
            : await runLiveSummaryAgent(roomId, roomName);

        const saved = await saveSummaryToDb(roomId, req.get('x-user-id'), result);
        if (saved) {
            result.summaryId = saved.summary_id;
            result.generatedAt = saved.generated_at;
        }

        return res.status(200).json(result);
    } catch (err) {
        console.error(`[ai-service] Error summarizing room ${roomId}:`, err);
        return res.status(502).json({
            error: 'Failed to generate room summary.',
            details: err.message,
        });
    }
}

// Mounted on GET (latest saved) and POST (generate & save) summary paths
app.get('/rooms/:id/summary', handleGetLatestSummary);
app.post('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summaries', handleCreateSummary);
app.post('/ai/rooms/:id/summary', handleCreateSummary);
app.post('/summaries', handleCreateSummary);

app.listen(PORT, () => {
    console.log(
        `ai-service listening on port ${PORT} (mock=${AI_MOCK || !AI_API_KEY})`,
    );
});