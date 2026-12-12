// Get the first initial of a users name or default to a empty string
function getInitials(name = '?') {
  return String(name)
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');
}

/**
 * RoomMembersList
 * Displays users currently in the active room inside RightPanel.jsx.
 */
export default function RoomMembersList({
  members = [],
  hasActiveRoom = false,
  onInvite,
}) {
  // Counts the number of online members and displays
  const onlineCount = members.filter((m) => Boolean(m.online)).length;

  return (
    <section className="dr-panel-section">
      <div className="dr-section-header">
        <span className="dr-section-label">IN THIS ROOM</span>
        <span className="dr-section-count">{onlineCount} online</span>
      </div>

      <div className="dr-member-list">
        {hasActiveRoom && members.length > 0 ? (
          members.map((member, index) => {
            const displayName =
              typeof member === 'string'
                ? member
                : member.name || member.username || 'User';
            const roleLabel =
              typeof member === 'object' && member.subtitle
                ? member.subtitle
                : 'Room member';
            const isOnline =
              typeof member === 'object' ? member.online !== false : true;

            return (
              <div
                key={member?.id || member?.user_id || index}
                className="dr-member-row"
              >
                <div className="dr-member-left">
                  <div className="dr-avatar dr-avatar-sm">
                    {getInitials(displayName)}
                  </div>
                  <div>
                    <div className="dr-member-name">{displayName}</div>
                    <div className="dr-member-role">{roleLabel}</div>
                  </div>
                </div>
                <span
                  className={`dr-presence-dot ${isOnline ? 'is-online' : ''}`}
                  title={isOnline ? 'Online' : 'Offline'}
                  style={{
                    backgroundColor: member.online ? '#22c55e' : '#ffffff',
                    border: member.online
                      ? 'none'
                      : '1px solid rgba(15, 23, 42, 0.25)',
                  }}
                />
              </div>
            );
          })
        ) : (
          <div className="dr-member-role">
            {hasActiveRoom
              ? 'No active users'
              : 'Select a room to view members'}
          </div>
        )}
      </div>

      {hasActiveRoom && onInvite && (
        <button
          type="button"
          className="dr-invite-btn"
          onClick={onInvite}
        >
          + Invite to room
        </button>
      )}
    </section>
  );
}
