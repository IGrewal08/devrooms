import { useEffect, useState } from 'react';
import './App.css';
import RoomMembersList from './RoomMembersList';
import QuickToolsPanel from './QuickToolsPanel';
import { createRoomInvite, getRoomMembers, summarizeRoom } from './api';

/**
 * RightPanel (Right Column)
 * Shows room context search, active users in the room, DevAgent status,
 * current room summary, and quick summarize tool.
 */
export default function RightPanel({
    currentRoom,
    onMembersLoaded,
    onSummaryGenerated,
}) {
    const [membersState, setMembersState] = useState({
        roomId: null,
        list: [],
    });
    const [currentSummary, setCurrentSummary] = useState(
        'Click "Summarize room" to generate an AI summary with Wikipedia tech definitions.',
    );
    const [isSummarizing, setIsSummarizing] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');

    // Fetch room members via api-gateway when active room changes
    useEffect(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId) return;
        let cancelled = false;

        async function fetchMembers() {
            try {
                const members = await getRoomMembers(roomId);
                if (cancelled) return;
                const mapped = members.map((m) => ({
                    id: m.user_id || m.id,
                    user_id: m.user_id || m.id,
                    username: m.username,
                    subtitle: m.role || 'Room member',
                    online: true,
                }));
                setMembersState({ roomId, list: mapped });
                if (onMembersLoaded) onMembersLoaded(mapped);
            } catch (err) {
                console.error('Failed to fetch room members:', err);
            }
        }

        fetchMembers();
        return () => {
            cancelled = true;
        };
    }, [currentRoom, onMembersLoaded]);

    const activeUsers =
        currentRoom?.room_id && membersState.roomId === currentRoom.room_id
            ? membersState.list
            : [];

    const filteredUsers = activeUsers.filter((user) => {
        const label =
            typeof user === 'string' ? user : user.name || user.username || '';
        return label.toLowerCase().includes(searchQuery.toLowerCase());
    });

    // Trigger AI summary (room-service + Wikipedia API tool loop) via api-gateway
    const handleSummarizeRoom = async () => {
        if (!currentRoom?.room_id || isSummarizing) return;
        setIsSummarizing(true);
        try {
            const result = await summarizeRoom(
                currentRoom.room_id,
                currentRoom.title || 'Room',
            );
            setCurrentSummary(result.summary || 'Summary generated.');
            if (onSummaryGenerated) {
                onSummaryGenerated({
                    ...result,
                    generatedAt: new Date().toISOString(),
                });
            }
        } catch (err) {
            console.error('Failed to summarize room:', err);
            setCurrentSummary(`Summary failed: ${err.message}`);
        } finally {
            setIsSummarizing(false);
        }
    };

    const handleInvite = async () => {
        if (!currentRoom?.room_id) return;
        try {
            const invite = await createRoomInvite(currentRoom.room_id);
            if (invite?.code) {
                window.prompt('Share this room invite code (valid 2 min):', invite.code);
            }
        } catch (err) {
            console.error('Failed to create invite:', err);
            window.alert(`Could not create invite: ${err.message}`);
        }
    };

    return (
        <aside id="panel" className="dr-right-panel">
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
                />
                <span className="dr-search-kbd">&#8984;K</span>
            </div>

            <RoomMembersList members={filteredUsers} onInvite={handleInvite} />

            <QuickToolsPanel
                agentStatus={
                    isSummarizing ? 'Analyzing messages...' : 'Ready to collaborate'
                }
                currentSummary={currentSummary}
                onSummarizeRoom={handleSummarizeRoom}
                isBusy={isSummarizing || !currentRoom}
            />
        </aside>
    );
}