import { useState } from 'react';
import RoomSummaryCard from './RoomSummaryCard';
import { getWikiSummary, summarizeRoom } from './api';

const SAVED_SUMMARIES_KEY = 'devrooms_saved_summaries';

function getRoomId(room) {
    if (!room) return null;
    return room.id || room.room_id || null;
}

function loadSavedSummaries() {
    try {
        const raw = localStorage.getItem(SAVED_SUMMARIES_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/**
 * AiAssistantPage (/assistant)
 * Dedicated DevAgent workflow: generate structured AI room summaries with tool traces,
 * save/annotate/discard summaries, and query Wikipedia tech definitions through api-gateway.
 */
export default function AiAssistantPage({
    rooms = [],
    currentRoom,
    currentUser,
    latestSummary,
    onSummaryGenerated,
    onOpenRoom,
    onOpenAuth,
}) {
    const [selectedRoomId, setSelectedRoomId] = useState('');
    const [activeSummary, setActiveSummary] = useState(latestSummary || null);
    const [aiLoading, setAiLoading] = useState(false);
    const [aiError, setAiError] = useState('');
    const [aiFeedback, setAiFeedback] = useState('');

    // Saved summaries (persisted in localStorage)
    const [savedSummaries, setSavedSummaries] = useState(loadSavedSummaries);
    const [editingNoteId, setEditingNoteId] = useState(null);
    const [noteDraft, setNoteDraft] = useState('');

    // External Wikipedia API wrapper lookup (wiki-service via api-gateway)
    const [wikiTerm, setWikiTerm] = useState('');
    const [wikiResult, setWikiResult] = useState(null);
    const [wikiLoading, setWikiLoading] = useState(false);
    const [wikiError, setWikiError] = useState('');

    const effectiveRoomId =
        selectedRoomId || getRoomId(currentRoom) || getRoomId(rooms[0]) || '';

    const selectedRoom =
        rooms.find((r) => getRoomId(r) === effectiveRoomId) || currentRoom || null;

    function persistSaved(nextList) {
        setSavedSummaries(nextList);
        try {
            localStorage.setItem(SAVED_SUMMARIES_KEY, JSON.stringify(nextList));
        } catch {
            // ignore storage quota errors
        }
    }

    async function handleRunSummary(e) {
        e.preventDefault();
        setAiError('');
        setAiFeedback('');

        if (!effectiveRoomId) {
            setAiError('Select a room first to generate a summary.');
            return;
        }

        setAiLoading(true);
        try {
            const result = await summarizeRoom(
                effectiveRoomId,
                selectedRoom?.title || 'Room',
            );
            const enriched = {
                ...result,
                generatedAt: new Date().toISOString(),
            };
            setActiveSummary(enriched);
            if (onSummaryGenerated) onSummaryGenerated(enriched);
            setAiFeedback(`Summary generated for "${selectedRoom?.title || 'Room'}".`);
        } catch (err) {
            if (err.status === 429) {
                setAiError(
                    'AI rate limit reached (429). Wait a moment and try again.',
                );
            } else if (err.status === 502 || err.status === 503) {
                setAiError(
                    'The AI Assistant is temporarily unavailable. Other DevRooms features remain available.',
                );
            } else {
                setAiError(err.message || 'Failed to generate room summary.');
            }
        } finally {
            setAiLoading(false);
        }
    }

    function handleSaveCurrentSummary() {
        if (!activeSummary) return;
        const entry = {
            ...activeSummary,
            savedId: `saved-${Date.now()}`,
            savedAt: new Date().toISOString(),
            userNote: '',
        };
        persistSaved([entry, ...savedSummaries]);
        setAiFeedback('Summary saved to your Saved Summaries list.');
    }

    function handleDiscardCurrentSummary() {
        setActiveSummary(null);
        setAiFeedback('Discarded current summary preview.');
    }

    function handleStartNoteEdit(item) {
        setEditingNoteId(item.savedId);
        setNoteDraft(item.userNote || '');
    }

    function handleSaveNote(savedId) {
        const next = savedSummaries.map((item) =>
            item.savedId === savedId ? { ...item, userNote: noteDraft.trim() } : item,
        );
        persistSaved(next);
        setEditingNoteId(null);
        setAiFeedback('Updated note on saved summary.');
    }

    function handleDeleteSaved(savedId) {
        persistSaved(savedSummaries.filter((item) => item.savedId !== savedId));
        setAiFeedback('Removed saved summary.');
    }

    async function handleWikiLookup(e) {
        e.preventDefault();
        setWikiError('');
        setWikiResult(null);

        const cleanTerm = wikiTerm.trim();
        if (!cleanTerm || cleanTerm.length > 100) {
            setWikiError('Enter a technology term between 1 and 100 characters.');
            return;
        }

        setWikiLoading(true);
        try {
            const data = await getWikiSummary(cleanTerm);
            setWikiResult(data);
        } catch (err) {
            if (err.status === 404) {
                setWikiError(`No Wikipedia entry found for "${cleanTerm}".`);
            } else if (err.status === 502 || err.status === 503) {
                setWikiError(
                    'Wiki service is temporarily unavailable. Please try again later.',
                );
            } else {
                setWikiError(err.message || 'Wiki lookup failed.');
            }
        } finally {
            setWikiLoading(false);
        }
    }

    return (
        <main className="dr-page-container">
            <div className="dr-page-header">
                <div>
                    <h1 className="dr-page-title">DevAgent AI Assistant</h1>
                    <p className="dr-page-subtitle">
                        Summarize room conversations with tool traces, save notes, and look up
                        tech terms via Wikipedia.
                    </p>
                </div>
            </div>

            {!currentUser && (
                <div className="dr-banner dr-banner-error">
                    <span>Sign in to run AI room summaries and tech lookups.</span>
                    <button
                        type="button"
                        className="dr-btn-secondary"
                        onClick={onOpenAuth}
                    >
                        Sign in
                    </button>
                </div>
            )}

            {aiError && (
                <div role="alert" className="dr-banner dr-banner-error">
                    <span>{aiError}</span>
                    <button
                        type="button"
                        className="dr-icon-btn"
                        onClick={() => setAiError('')}
                        aria-label="Dismiss error"
                    >
                        &times;
                    </button>
                </div>
            )}

            {aiFeedback && (
                <div role="status" className="dr-banner dr-banner-success">
                    <span>{aiFeedback}</span>
                    <button
                        type="button"
                        className="dr-icon-btn"
                        onClick={() => setAiFeedback('')}
                        aria-label="Dismiss status"
                    >
                        &times;
                    </button>
                </div>
            )}

            <div className="dr-page-grid">
                {/* Left column: AI Room Summarizer + Saved Summaries */}
                <section className="dr-page-main-col">
                    <div className="dr-card" style={{ marginTop: 0 }}>
                        <div className="dr-card-title">Generate room summary</div>
                        <div className="dr-card-subtitle">
                            DevAgent fetches room messages and Wikipedia definitions through
                            internal service tools (max 5 tool calls).
                        </div>

                        <form onSubmit={handleRunSummary} className="dr-inline-form">
                            <label htmlFor="ai-room-select" className="dr-sr-only">
                                Select room
                            </label>
                            <select
                                id="ai-room-select"
                                value={effectiveRoomId}
                                onChange={(e) => setSelectedRoomId(e.target.value)}
                                className="dr-input"
                                disabled={!currentUser || rooms.length === 0 || aiLoading}
                            >
                                {rooms.length === 0 ? (
                                    <option value="">No rooms available</option>
                                ) : (
                                    rooms.map((room) => {
                                        const id = getRoomId(room);
                                        return (
                                            <option key={id} value={id}>
                                                {room.title}
                                            </option>
                                        );
                                    })
                                )}
                            </select>

                            <button
                                type="submit"
                                className="dr-btn-primary"
                                disabled={!currentUser || !effectiveRoomId || aiLoading}
                            >
                                {aiLoading ? 'Running DevAgent...' : 'Summarize room'}
                            </button>
                        </form>

                        {aiLoading && (
                            <div className="dr-loading-note">
                                Calling room-service &amp; wiki-service tools...
                            </div>
                        )}

                        {activeSummary ? (
                            <div style={{ marginTop: '14px' }}>
                                <RoomSummaryCard
                                    title={activeSummary.title || 'Room summary'}
                                    roomName={
                                        activeSummary.roomName || selectedRoom?.title || 'Room'
                                    }
                                    dateLabel={activeSummary.dateLabel || 'Today'}
                                    points={activeSummary.points || []}
                                    definitions={activeSummary.definitions || []}
                                    toolsUsed={activeSummary.toolsUsed || []}
                                    aiGenerated={activeSummary.aiGenerated !== false}
                                    footerNote={activeSummary.footerNote}
                                />

                                <div className="dr-btn-row" style={{ marginTop: '12px' }}>
                                    <button
                                        type="button"
                                        className="dr-btn-primary"
                                        onClick={handleSaveCurrentSummary}
                                    >
                                        Save summary
                                    </button>
                                    {selectedRoom && (
                                        <button
                                            type="button"
                                            className="dr-btn-secondary"
                                            onClick={() => onOpenRoom && onOpenRoom(selectedRoom)}
                                        >
                                            Open room chat
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="dr-btn-danger"
                                        onClick={handleDiscardCurrentSummary}
                                    >
                                        Discard
                                    </button>
                                </div>
                            </div>
                        ) : (
                            !aiLoading && (
                                <div className="dr-empty-inline">
                                    No summary generated yet. Choose a room and click
                                    &ldquo;Summarize room&rdquo;.
                                </div>
                            )
                        )}
                    </div>

                    {/* Saved Summaries Section */}
                    <div style={{ marginTop: '20px' }}>
                        <div className="dr-section-header" style={{ marginBottom: '10px' }}>
                            <span className="dr-section-label">SAVED SUMMARIES</span>
                            <span className="dr-section-count">{savedSummaries.length}</span>
                        </div>

                        {savedSummaries.length === 0 ? (
                            <div className="dr-card dr-empty-card">
                                No saved summaries yet. Generate a summary above and click
                                &ldquo;Save summary&rdquo; to keep it here.
                            </div>
                        ) : (
                            <div className="dr-room-cards">
                                {savedSummaries.map((item) => (
                                    <article key={item.savedId} className="dr-card">
                                        <RoomSummaryCard
                                            title={item.title || 'Saved room summary'}
                                            roomName={item.roomName || 'Room'}
                                            dateLabel={item.dateLabel || 'Saved'}
                                            points={item.points || []}
                                            definitions={item.definitions || []}
                                            toolsUsed={item.toolsUsed || []}
                                            aiGenerated={item.aiGenerated !== false}
                                            footerNote={item.footerNote}
                                        />

                                        {editingNoteId === item.savedId ? (
                                            <div className="dr-stack-form" style={{ marginTop: '12px' }}>
                                                <label
                                                    htmlFor={`note-${item.savedId}`}
                                                    className="dr-field-label"
                                                >
                                                    Personal note
                                                </label>
                                                <input
                                                    id={`note-${item.savedId}`}
                                                    type="text"
                                                    value={noteDraft}
                                                    onChange={(e) => setNoteDraft(e.target.value)}
                                                    placeholder="Add an action item or note..."
                                                    className="dr-input"
                                                />
                                                <div className="dr-btn-row">
                                                    <button
                                                        type="button"
                                                        className="dr-btn-primary"
                                                        onClick={() => handleSaveNote(item.savedId)}
                                                    >
                                                        Save note
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="dr-btn-secondary"
                                                        onClick={() => setEditingNoteId(null)}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <div style={{ marginTop: '12px' }}>
                                                {item.userNote && (
                                                    <p className="dr-saved-note">
                                                        <strong>Note:</strong> {item.userNote}
                                                    </p>
                                                )}
                                                <div className="dr-btn-row" style={{ marginTop: '8px' }}>
                                                    <button
                                                        type="button"
                                                        className="dr-btn-secondary"
                                                        onClick={() => handleStartNoteEdit(item)}
                                                    >
                                                        {item.userNote ? 'Edit note' : 'Add note'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="dr-btn-danger"
                                                        onClick={() => handleDeleteSaved(item.savedId)}
                                                    >
                                                        Delete
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </article>
                                ))}
                            </div>
                        )}
                    </div>
                </section>

                {/* Right column: Tech Glossary (External Wikipedia API via wiki-service) */}
                <aside className="dr-page-side-col">
                    <section className="dr-card" style={{ marginTop: 0 }}>
                        <div className="dr-card-title">Tech Term Glossary</div>
                        <div className="dr-card-subtitle">
                            Look up concise definitions via wiki-service (/api/wiki/summary)
                        </div>

                        <form onSubmit={handleWikiLookup} className="dr-stack-form">
                            <label htmlFor="wiki-term-input" className="dr-field-label">
                                Technology or concept *
                            </label>
                            <input
                                id="wiki-term-input"
                                type="text"
                                required
                                maxLength={100}
                                value={wikiTerm}
                                onChange={(e) => setWikiTerm(e.target.value)}
                                placeholder="e.g., PostgreSQL, WebSocket, JWT"
                                className="dr-input"
                                disabled={!currentUser || wikiLoading}
                            />
                            <button
                                type="submit"
                                className="dr-btn-primary"
                                disabled={!currentUser || wikiLoading}
                            >
                                {wikiLoading ? 'Looking up...' : 'Look up definition'}
                            </button>
                        </form>

                        {wikiError && (
                            <div className="dr-inline-error" style={{ marginTop: '10px' }}>
                                {wikiError}
                            </div>
                        )}

                        {wikiResult && (
                            <div className="dr-mini-summary-card" style={{ marginTop: '12px' }}>
                                <div className="dr-mini-summary-title">
                                    {wikiResult.title || wikiResult.term}
                                </div>
                                <p className="dr-mini-summary-text">{wikiResult.definition}</p>
                                {wikiResult.url && (
                                    <a
                                        href={wikiResult.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="dr-footer-link"
                                        style={{ display: 'inline-block', marginTop: '8px' }}
                                    >
                                        Read more on Wikipedia &rarr;
                                    </a>
                                )}
                            </div>
                        )}

                        {!wikiLoading && !wikiResult && !wikiError && (
                            <div className="dr-empty-inline">
                                Search any framework, protocol, or database term mentioned in
                                your chat rooms.
                            </div>
                        )}
                    </section>
                </aside>
            </div>
        </main>
    );
}