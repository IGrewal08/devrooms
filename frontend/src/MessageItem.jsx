import RoomSummaryCard from './RoomSummaryCard';

/**
 * Generates two-letter initials for a user's circular avatar badge.
 */
function getInitials(name = 'U') {
    return String(name)
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('');
}

/**
 * MessageItem
 * Renders an individual chat row matching the DevRooms Figma layout
 * and embedded DevAgent summary cards.
 */
export default function MessageItem({ message }) {
    const senderName =
        message.senderName || message.username || message.poster_id || 'User';
    const content = message.content ?? message.message ?? message.body ?? '';
    const isAgent = Boolean(message.isAgent || message.is_agent);
    const timestamp =
        message.timestamp ||
        (message.created_at
            ? new Date(message.created_at).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
            })
            : '');

    return (
        <li id="chat" className={`dr-message-row ${isAgent ? 'dr-message-agent' : ''}`}>
            <div className={`dr-avatar ${isAgent ? 'dr-avatar-agent' : ''}`}>
                {isAgent ? '\u2726' : getInitials(senderName)}
            </div>

            <div className="dr-message-body">
                <div className="dr-message-header">
                    <span className="posterHeader dr-sender-name">{senderName}</span>
                    {isAgent && <span className="dr-agent-badge">AGENT</span>}
                    {timestamp && <span className="dr-timestamp">{timestamp}</span>}
                </div>

                {content && <p className="chatContent dr-message-text">{content}</p>}

                {message.summary && <RoomSummaryCard {...message.summary} />}
            </div>
        </li>
    );
}