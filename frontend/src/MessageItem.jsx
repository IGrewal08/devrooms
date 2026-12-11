import RoomSummaryCard from './RoomSummaryCard';
import { useState } from 'react';

/**
 * Generates two-letter initials for a user's circular avatar badge.
 */
function getInitials(name = 'User') {
    const cleaned = String(name || 'User').trim();
    if (!cleaned) return 'U';

    const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
    if (parts.length === 1) {
        return parts[0].slice(0, 2).toUpperCase();
    }

    const firstInitial = parts[0][0] || '';
    const lastInitial = parts[parts.length - 1][0] || '';
    return `${firstInitial}${lastInitial}`.toUpperCase() || 'U';
}

function toDisplayText(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        if (typeof value.summary === 'string') return value.summary;
        if (typeof value.text === 'string') return value.text;
        if (typeof value.body === 'string') return value.body;
        if (typeof value.message === 'string') return value.message;
        return JSON.stringify(value);
    }
    return value != null ? String(value) : '';
}

/**
 * MessageItem
 * Renders an individual chat row matching the DevRooms Figma layout
 * and embedded DevAgent summary cards.
 */
export default function MessageItem({
    message,
    senderName: senderNameProp,
    currentUser,
    onEdit,
    onDelete,
}) {
    const [isEditing, setIsEditing] = useState(false);

    const rawContent = toDisplayText(
        message.content ?? message.message ?? message.body ?? '',
    );
    const [draftText, setDraftText] = useState(rawContent);

    const isAgent = Boolean(message.isAgent || message.is_agent || message.is_ai);
    const displayName = isAgent
        ? 'DevAgent'
        : senderNameProp || message.senderName || message.username || 'User';

    const senderId =
        message.poster_id || message.user_id || message.senderId || null;
    const currentUserId = currentUser?.id || currentUser?.user_id || null;
    const isOwnMessage =
        !isAgent &&
        Boolean(senderId) &&
        Boolean(currentUserId) &&
        String(senderId) === String(currentUserId);

    const timestamp =
        message.timestamp ||
        (message.created_at
            ? new Date(message.created_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
            })
            : '');

    function handleStartEdit() {
        setDraftText(rawContent);
        setIsEditing(true);
    }

    function handleCancelEdit() {
        setDraftText(rawContent);
        setIsEditing(false);
    }

    async function handleSaveEdit(e) {
        e.preventDefault();
        const trimmed = draftText.trim();
        if (!trimmed || !onEdit) return;
        await onEdit(message, trimmed);
        setIsEditing(false);
    }

    async function handleDeleteClick() {
        if (!onDelete) return;
        await onDelete(message);
    }

    return (
        <li
            id="chat"
            className={`dr-message-row ${isAgent ? 'dr-message-agent' : ''}`}
        >
            <div className={`dr-avatar ${isAgent ? 'dr-avatar-agent' : ''}`}>
                {isAgent ? '\u2726' : getInitials(displayName)}
            </div>

            <div className="dr-message-body">
                <div className="dr-message-header">
                    <span className="posterHeader dr-sender-name">{displayName}</span>
                    {isAgent && <span className="dr-agent-badge">AGENT</span>}
                    {timestamp && <span className="dr-timestamp">{timestamp}</span>}
                </div>

                {isEditing ? (
                    <form
                        onSubmit={handleSaveEdit}
                        className="dr-edit-form"
                    >
                        <input
                            type="text"
                            value={draftText}
                            onChange={(e) => setDraftText(e.target.value)}
                            className="dr-edit-input"
                            autoFocus
                        />
                        <div className="dr-edit-actions">
                            <button
                                type="submit"
                                className="dr-msg-action-btn dr-msg-save-btn"
                            >
                                Save
                            </button>
                            <button
                                type="button"
                                onClick={handleCancelEdit}
                                className="dr-msg-action-btn"
                            >
                                Cancel
                            </button>
                        </div>
                    </form>
                ) : (
                    rawContent && (
                        <p className="chatContent dr-message-text">{rawContent}</p>
                    )
                )}
                {message.summary && typeof message.summary === 'object' && (
                    <RoomSummaryCard {...message.summary} />
                )}
            </div>

            {isOwnMessage && !isEditing && (
                <div className="dr-message-actions">
                    {onEdit && (
                        <button
                            type="button"
                            onClick={handleStartEdit}
                            className="dr-msg-action-btn"
                        >
                            Edit
                        </button>
                    )}
                    {onDelete && (
                        <button
                            type="button"
                            onClick={handleDeleteClick}
                            className="dr-msg-action-btn"
                        >
                            Delete
                        </button>
                    )}
                </div>
            )}
        </li>
    );
}