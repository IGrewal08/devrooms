import { useEffect, useState, useMemo } from 'react';
import './App.css';
import RoomMembersList from './RoomMembersList';
import QuickToolsPanel from './QuickToolsPanel';
import {
    createRoomInvite,
    getRoomMembers,
    getRoomSummary,
    summarizeRoom,
} from './api';
import { socket } from './socket';

const DEFAULT_SUMMARY_TEXT =
    'Click "Summarize room" to generate an AI summary with Wikipedia tech definitions.';

const NO_ROOM_SUMMARY_TEXT =
    'Select a room to view or generate a room summary.';

const getRoomId = (room) => room?.id || room?.room_id || null;
const getUserId = (user) => user?.user_id || user?.id || user?.sub || null;
const getMessageId = (msg) => msg?.id || msg?.message_id || null;

function extractSummaryText(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        if (typeof value.summary === 'string') return value.summary;
        if (typeof value.text === 'string') return value.text;
        if (typeof value.content === 'string') return value.content;
    }
    return '';
}

function normalizeToolsUsed(rawTools) {
    if (!Array.isArray(rawTools)) return [];
    return rawTools
        .map((entry) =>
            typeof entry === 'string'
                ? entry
                : entry?.tool || entry?.name || entry?.function?.name || '',
        )
        .map((name) => String(name).trim())
        .filter(Boolean);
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
    onSummaryPosted,
}) {
    const [membersState, setMembersState] = useState({ roomId: null, list: [] });
    const [summaryByRoom, setSummaryByRoom] = useState({});
    const [isSummarizing, setIsSummarizing] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');

    const activeRoomId = getRoomId(currentRoom);
    const hasActiveRoom = Boolean(activeRoomId);
    const currentUserId = getUserId(currentUser);

    // Clear room search input when switching rooms
    useEffect(() => {
        setSearchQuery('');
    }, [activeRoomId]);

    // Fetch room members when active room changes
    useEffect(() => {
        if (!activeRoomId) {
            setMembersState({ roomId: null, list: [] });
            return;
        }

        let cancelled = false;

        getRoomMembers(activeRoomId)
            .then((res) => {
                if (cancelled) return;

                const mapped = normalizeMembers(res).map((m) => {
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
                        subtitle: m.role || 'Room member',
                        online: m.online !== false ? true : isSelf,
                    };
                });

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
                onMembersLoaded?.(mapped);
            })
            .catch((err) => console.error('Failed to fetch room members:', err));

        return () => {
            cancelled = true;
        };
    }, [activeRoomId, currentUser, currentUserId, onMembersLoaded]);

    // Load persistent summary for the active room
    useEffect(() => {
        if (!activeRoomId) return;
        let cancelled = false;

        getRoomSummary(activeRoomId)
            .then((saved) => {
                const summaryText = extractSummaryText(saved?.summary ?? saved);
                if (cancelled || !summaryText) return;

                setSummaryByRoom((prev) => ({
                    ...prev,
                    [activeRoomId]: {
                        roomId: activeRoomId,
                        summary: summaryText,
                        definitions: Array.isArray(saved?.definitions)
                            ? saved.definitions
                            : [],
                        aiGenerated: saved?.aiGenerated !== false,
                        toolsUsed: normalizeToolsUsed(saved?.toolsUsed),
                    },
                }));
            })
            .catch((err) => console.error('Failed to load room summary:', err));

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
                payload?.onlineUserIds ||
                payload?.onlineUsersIds ||
                payload?.onlineUsers ||
                payload?.users ||
                [];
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
            if (currentUserId) onlineIds.add(String(currentUserId));

            setMembersState((prev) => {
                if (prev.roomId !== activeRoomId) return prev;
                return {
                    roomId: activeRoomId,
                    list: prev.list.map((member) => {
                        const id = String(getUserId(member) || '');
                        return { ...member, online: id ? onlineIds.has(id) : true };
                    }),
                };
            });
        }

        socket.on('room:presence', onPresenceUpdate);
        return () => socket.off('room:presence', onPresenceUpdate);
    }, [activeRoomId, currentUserId]);

    const activeUsers =
        hasActiveRoom && membersState.roomId === activeRoomId
            ? membersState.list
            : [];

    const query = searchQuery.trim().toLowerCase();

    const filteredUsers = useMemo(() => {
        if (!query) return activeUsers;
        return activeUsers.filter((user) => {
            const label =
                typeof user === 'string' ? user : user.name || user.username || '';
            return label.toLowerCase().includes(query);
        });
    }, [activeUsers, query]);

    const usernameById = useMemo(() => {
        const map = {};
        const myId = getUserId(currentUser);
        if (myId && currentUser?.username) {
            map[String(myId)] = currentUser.username;
        }
        for (const member of activeUsers) {
            const id = getUserId(member);
            const name = member.username || member.name;
            if (id && name) {
                map[String(id)] = name;
            }
        }
        return map;
    }, [currentUser, activeUsers]);

    // Search within the 50 messages currently loaded in chat
    const matchingMessages = useMemo(() => {
        if (!query || !hasActiveRoom || !Array.isArray(messages)) return [];

        return messages
            .slice(-50)
            .filter((msg) => {
                if (msg?.isAgent || msg?.is_agent) return false;
                const senderId = String(
                    msg?.poster_id || msg?.user_id || msg?.senderId || '',
                );
                const rawBody = msg?.body ?? msg?.content ?? msg?.message ?? '';
                const body = (
                    typeof rawBody === 'string' ? rawBody : extractSummaryText(rawBody)
                ).toLowerCase();
                const sender = String(
                    msg?.senderName || msg?.username || usernameById[senderId] || '',
                ).toLowerCase();
                return body.includes(query) || sender.includes(query);
            })
            .slice(-10);
    }, [messages, query, hasActiveRoom, usernameById]);

    const roomSummaryRecord = activeRoomId
        ? summaryByRoom[activeRoomId] || null
        : null;

    const currentSummaryText = !hasActiveRoom
        ? NO_ROOM_SUMMARY_TEXT
        : extractSummaryText(roomSummaryRecord?.summary) || DEFAULT_SUMMARY_TEXT;

    // Trigger AI summary (room-service + Wikipedia API tool loop) via api-gateway
    async function handleSummarizeRoom() {
        if (!hasActiveRoom || isSummarizing) return;

        setIsSummarizing(true);
        try {
            const result = await summarizeRoom(activeRoomId, {
                roomName: currentRoom?.title || 'Room',
                userId: currentUserId,
            });

            const summaryText = extractSummaryText(result?.summary ?? result);
            const enriched = {
                ...result,
                roomId: activeRoomId,
                roomName:
                    typeof result?.roomName === 'string'
                        ? result.roomName
                        : currentRoom?.title || 'Room',
                summary: summaryText,
                generatedAt: new Date().toISOString(),
                definitions: Array.isArray(result?.definitions)
                    ? result.definitions
                    : [],
                aiGenerated: result?.aiGenerated !== false,
                toolsUsed: normalizeToolsUsed(result?.toolsUsed),
            };

            setSummaryByRoom((prev) => ({
                ...prev,
                [activeRoomId]: enriched,
            }));

            onSummaryGenerated?.(enriched);
            if (result?.postedMessage) {
                onSummaryPosted?.(result.postedMessage);
            }
        } catch (err) {
            console.error('Failed to summarize room:', err);
            setSummaryByRoom((prev) => ({
                ...prev,
                [activeRoomId]: {
                    ...(prev[activeRoomId] || {}),
                    summary: `Summary failed: ${err.message}`,
                    definitions: [],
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
                            {matchingMessages.map((msg, idx) => {
                                const senderId = String(
                                    msg.poster_id || msg.user_id || msg.senderId || '',
                                );
                                const senderLabel =
                                    msg.senderName ||
                                    msg.username ||
                                    usernameById[senderId] ||
                                    'User';
                                const rawBody = msg.body ?? msg.content ?? msg.message ?? '';
                                const textBody =
                                    typeof rawBody === 'string'
                                        ? rawBody
                                        : extractSummaryText(rawBody);

                                return (
                                    <div
                                        key={getMessageId(msg) || idx}
                                        className="dr-search-match-row"
                                    >
                                        <span className="dr-member-name">{senderLabel}</span>
                                        <p className="dr-member-role">{textBody}</p>
                                    </div>
                                );
                            })}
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
                hasSummary={Boolean(extractSummaryText(roomSummaryRecord?.summary))}
                onSummarizeRoom={handleSummarizeRoom}
                hasActiveRoom={hasActiveRoom}
                isSummarizing={isSummarizing}
            />
        </aside>
    );
}