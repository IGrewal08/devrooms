import { useEffect, useState, useMemo } from 'react';
import './App.css';
import RoomMembersList from './RoomMembersList';
import QuickToolsPanel from './QuickToolsPanel';
import { createRoomInvite, getRoomMembers, summarizeRoom } from './api';
import { socket } from './socket';
import { act } from 'react';

const DEFAULT_SUMMARY_TEXT =
  'Click "Summarize room" to generate an AI summary with Wikipedia tech definitions.';

const NO_ROOM_SUMMARY_TEXT =
  'Select a room to view or generate a room summary.';

function getRoomId(room) {
  if (!room) return null;
  return room.id || room.room_id || null;
}

function getUserId(user) {
  if (!user) return null;
  return user.user_id || user.id || user.sub || null;
}

function normalizeMembers(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.members)) return raw.members;
  if (Array.isArray(raw?.data)) return raw.data;
  return [];
}

/**
 * RightPanel (Right Column)
 * Shows room context search, active users in the room, DevAgent status,
 * current room summary, and quick summarize tool.
 */
export default function RightPanel({
  currentRoom,
  currentUser,
  messages = [],
  onMembersLoaded,
  onSummaryGenerated,
}) {
  const [membersState, setMembersState] = useState({
    roomId: null,
    list: [],
  });
  const [summaryByRoom, setSummaryByRoom] = useState({});
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const activeRoomId = getRoomId(currentRoom);
  const hasActiveRoom = Boolean(activeRoomId);
  const currentUserId = getUserId(currentUser);

  // Fetch room members when active room changes
  useEffect(() => {
    if (!activeRoomId) {
      setMembersState({ roomId: null, list: [] });
      return;
    }

    let cancelled = false;

    async function fetchMembers() {
      try {
        const res = await getRoomMembers(activeRoomId);
        if (cancelled) return;

        const rawList = normalizeMembers(res);
        const mapped = rawList.map((m) => {
          const id = getUserId(m);
          const isSelf =
            Boolean(currentUserId) &&
            Boolean(id) &&
            String(id) === String(currentUserId);

          return {
            id,
            user_id: id,
            username:
              m.username ||
              m.name ||
              (isSelf ? currentUser?.username : null) ||
              'User',
            subtitle: m.role || (isSelf ? 'Member' : 'Room member'),
            online: m.online !== false ? true : isSelf,
          };
        });

        // Ensure currentUser appears in the room list once joined/viewing
        if (
          currentUserId &&
          !mapped.some((m) => String(m.id) === String(currentUserId))
        ) {
          mapped.unshift({
            id: currentUserId,
            user_id: currentUserId,
            username: currentUser?.username || 'You',
            subtitle: currentUser?.role || 'Room member',
            online: true,
          });
        }

        setMembersState({ roomId: activeRoomId, list: mapped });
        if (onMembersLoaded) {
          onMembersLoaded(mapped);
        }
      } catch (err) {
        console.error('Failed to fetch room members:', err);
      }
    }

    fetchMembers();
    return () => {
      cancelled = true;
    };
  }, [activeRoomId, currentUser, currentUserId, onMembersLoaded]);

  useEffect(() => {
    if (!activeRoomId) return;
    let cancelled = false;

    async function loadSavedSummary() {
      try {
        const saved = await getRoomSummary(activeRoomId);
        if (cancelled || !saved?.summary) return;

        setSummaryByRoom((prev) => ({
          ...prev,
          [activeRoomId]: {
            roomId: activeRoomId,
            summary: saved.summary,
            definitions: Array.isArray(saved.definitions),
            aiGenerated: saved.aiGenerated !== false,
            toolsUsed: Array.isArray(saved.toolsUsed)
              ? saved.toolsUsed
              : prev[activeRoomId]?.toolsUed || [],
          },
        }));
      } catch (err) {
        console.error('Failed to load room summary:', err);
      }
    }

    loadSavedSummary();
    return () => {
      cancelled = true;
    };
  }, [activeRoomId]);

  // Update online status from live socket presence events when provided
  useEffect(() => {
    if (!activeRoomId) return;

    function onPresenceUpdate(payload) {
      const targetRoomId = payload?.roomId || payload?.room_id;
      if (targetRoomId && String(targetRoomId) !== String(activeRoomId)) {
        return;
      }

      const rawOnline =
        payload?.onlineUserIds || payload?.onlineUsers || payload?.users || [];
      const onlineIds = new Set(
        rawOnline
          .map((entry) =>
            typeof entry === 'string' || typeof entry === 'number'
              ? String(entry)
              : String(getUserId(entry) || ''),
          )
          .filter(Boolean),
      );

      if (onlineIds.size === 0) return;
      if (currentUserId) {
        onlineIds.add(String(currentUserId));
      }

      setMembersState((prev) => {
        if (prev.roomId !== activeRoomId) return prev;
        return {
          roomId: activeRoomId,
          list: prev.list.map((member) => {
            const id = String(getUserId(member) || '');
            return {
              ...member,
              online: id ? onlineIds.has(id) : true,
            };
          }),
        };
      });
    }

    socket.on('room:presence', onPresenceUpdate);
    return () => {
      socket.off('room:presence', onPresenceUpdate);
    };
  }, [activeRoomId, currentUserId]);

  const activeUsers =
    hasActiveRoom && membersState.roomId === activeRoomId
      ? membersState.list
      : [];

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeUsers;
    return activeUsers.filter((user) => {
      const label =
        typeof user === 'string' ? user : user.name || user.username || '';
      return label.toLowerCase().includes(q);
    });
  }, [activeUsers, searchQuery]);

  // Search within the 50 messages currently loaded in chat
  const matchingMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !hasActiveRoom) return [];

    return messages
      .slice(-50)
      .filter((msg) => {
        if (msg.isAgent) return false;
        const body = String(
          msg.body ?? msg.content ?? msg.message ?? '',
        ).toLowerCase();
        const sender = String(
          msg.senderName || msg.username || '',
        ).toLowerCase();
        return body.includes(q) || sender.includes(q);
      })
      .slice(-10);
  }, [messages, searchQuery, hasActiveRoom]);

  const roomSummaryRecord = activeRoomId
    ? summaryByRoom[activeRoomId] || null
    : null;

  const currentSummaryText = !hasActiveRoom
    ? NO_ROOM_SUMMARY_TEXT
    : roomSummaryRecord?.summary || DEFAULT_SUMMARY_TEXT;

  // Trigger AI summary (room-service + Wikipedia API tool loop) via api-gateway
  async function handleSummarizeRoom() {
    if (!hasActiveRoom || isSummarizing) return;

    setIsSummarizing(true);
    try {
      const result = await summarizeRoom(
        activeRoomId,
        currentRoom?.title || 'Room',
      );

      const enriched = {
        ...result,
        roomId: activeRoomId,
        generatedAt: new Date().toISOString(),
        aiGenerated: result?.aiGenerated !== false,
        toolsUsed: Array.isArray(result?.toolsUsed) ? result.toolsUsed : [],
      };

      setSummaryByRoom((prev) => ({
        ...prev,
        [activeRoomId]: enriched,
      }));

      if (onSummaryGenerated) {
        onSummaryGenerated(enriched);
      }
    } catch (err) {
      console.error('Failed to summarize room:', err);
      setSummaryByRoom((prev) => ({
        ...prev,
        [activeRoomId]: {
          ...(prev[activeRoomId] || {}),
          summary: `Summary failed: ${err.message}`,
          aiGenerated: false,
          toolsUsed: [],
        },
      }));
    } finally {
      setIsSummarizing(false);
    }
  }

  async function handleInvite() {
    if (!hasActiveRoom) {
      window.alert('Select or join a room before creating an invite code.');
      return;
    }

    try {
      const invite = await createRoomInvite(activeRoomId);
      if (invite?.code) {
        window.prompt('Share this room invite code:', invite.code);
      }
    } catch (err) {
      console.error('Failed to create invite:', err);
      window.alert(`Could not create invite: ${err.message}`);
    }
  }

  return (
    <aside
      id="panel"
      className="dr-right-panel"
    >
      <div className="dr-right-header">
        <h2 className="dr-right-title">Room context</h2>
      </div>

      <div className="dr-search-box">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search room context"
          className="dr-search-input"
          disabled={!hasActiveRoom}
        />
        <span className="dr-search-kbd">&#8984;K</span>
      </div>

      {searchQuery.trim() && (
        <section className="dr-panel-section">
          <div className="dr-section-header">
            <span className="dr-section-label">MATCHING MESSAGES</span>
            <span className="dr-section-count">{matchingMessages.length}</span>
          </div>
          {matchingMessages.length > 0 ? (
            <div className="dr-search-matches">
              {matchingMessages.map((msg, idx) => (
                <div
                  key={msg.id || msg.message_id || idx}
                  className="dr-search-match-row"
                >
                  <span className="dr-member-name">
                    {msg.senderName || msg.username || 'User'}
                  </span>
                  <p className="dr-member-role">
                    {msg.body ?? msg.content ?? msg.message ?? ''}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <div className="dr-member-role">No matching messages</div>
          )}
        </section>
      )}

      <RoomMembersList
        members={filteredUsers}
        hasActiveRoom={hasActiveRoom}
        onInvite={handleInvite}
      />

      <QuickToolsPanel
        agentStatus={
          isSummarizing ? 'Analyzing messages...' : 'Ready to collaborate'
        }
        currentSummary={currentSummaryText}
        definitions={roomSummaryRecord?.definitions || []}
        toolsUsed={roomSummaryRecord?.toolsUsed || []}
        aiGenerated={Boolean(roomSummaryRecord?.aiGenerated)}
        hasSummary={Boolean(roomSummaryRecord?.summary)}
        onSummarizeRoom={handleSummarizeRoom}
        hasActiveRoom={hasActiveRoom}
        isSummarizing={isSummarizing}
      />
    </aside>
  );
}
