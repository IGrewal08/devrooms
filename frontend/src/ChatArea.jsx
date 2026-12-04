import { useEffect, useMemo, useState } from 'react';
import './App.css';
import MessageItem from './MessageItem';
import ChatInputForm from './ChatInputForm';
import { getRoomMessages, postRoomMessage } from './api';

/**
 * ChatArea (Center Column)
 * Displays the active room header, scrollable message stream (users + DevAgent),
 * and the bottom ChatInputForm composer.
 */
export default function ChatArea({
    currentRoom,
    currentUser,
    roomMembers = [],
    latestSummary,
}) {
    const [roomMessagesState, setRoomMessagesState] = useState({
        roomId: null,
        items: [],
    });
    const [inputText, setInputText] = useState('');
    const [typingUsers] = useState([]);

    // Map user UUIDs to usernames so messages render readable sender names
    const usernameById = useMemo(() => {
        const map = {};
        if (currentUser) {
            const myId = currentUser.user_id || currentUser.id;
            if (myId && currentUser.username) {
                map[myId] = currentUser.username;
            }
        }
        for (const member of roomMembers) {
            const id = member.user_id || member.id;
            const name = member.username || member.name;
            if (id && name) map[id] = name;
        }
        return map;
    }, [currentUser, roomMembers]);

    // Fetch messages via api-gateway whenever the selected room changes
    useEffect(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId) return;
        let cancelled = false;

        async function fetchMessages() {
            try {
                const roomMessages = await getRoomMessages(roomId);
                if (!cancelled) {
                    setRoomMessagesState({ roomId, items: roomMessages });
                }
            } catch (err) {
                console.error('Failed to fetch messages:', err);
            }
        }

        fetchMessages();
        return () => {
            cancelled = true;
        };
    }, [currentRoom]);

    // Derive visible message stream + latest DevAgent summary card (avoids sync setState in effect)
    const messages = useMemo(() => {
        const roomId = currentRoom?.room_id;
        if (!roomId) return [];

        const baseMessages =
            roomMessagesState.roomId === roomId ? roomMessagesState.items : [];

        if (
            latestSummary &&
            (!latestSummary.roomId || latestSummary.roomId === roomId)
        ) {
            const agentMessage = {
                id: `agent-summary-${latestSummary.generatedAt || roomId}`,
                senderName: 'DevAgent',
                isAgent: true,
                content: latestSummary.summary || 'Here is your room summary:',
                created_at: latestSummary.generatedAt || '',
                summary: {
                    title: latestSummary.title || 'Room summary',
                    roomName: latestSummary.roomName || currentRoom.title || 'Room',
                    dateLabel: latestSummary.dateLabel || 'Today',
                    points: latestSummary.points || [],
                    definitions: latestSummary.definitions || [],
                    toolsUsed: latestSummary.toolsUsed || [],
                    aiGenerated: latestSummary.aiGenerated !== false,
                    footerNote: latestSummary.footerNote,
                },
            };
            return [...baseMessages, agentMessage];
        }

        return baseMessages;
    }, [currentRoom, roomMessagesState, latestSummary]);

    // Post a new message to the active room via api-gateway (JWT supplies identity)
    const handleMessageInput = async (e) => {
        e.preventDefault();
        if (!inputText.trim() || !currentRoom?.room_id) return;

        const roomId = currentRoom.room_id;
        try {
            const savedMessage = await postRoomMessage(roomId, inputText.trim());

            if (savedMessage) {
                setRoomMessagesState((prev) => ({
                    roomId,
                    items:
                        prev.roomId === roomId
                            ? [...prev.items, savedMessage]
                            : [savedMessage],
                }));
                setInputText('');
            }
        } catch (err) {
            console.error('Error posting message:', err);
        }
    };

    return (
        <main id="container" className="dr-chat-column">
            {/* Top room bar */}
            <div id="roomHeader" className="dr-room-header">
                <div className="dr-room-header-left">
                    <span className="dr-room-header-icon">&lt;/&gt;</span>
                    <div>
                        <h1 className="dr-room-title">
                            {currentRoom ? currentRoom.title : 'Select a Room'}
                        </h1>
                        <p className="dr-room-subtitle">
                            {currentRoom?.description || 'Room chat and AI summaries'}
                        </p>
                    </div>
                </div>
                <div className="dr-room-header-actions">
                    <button type="button" className="dr-icon-btn" title="Pinned items">
                        &#128204;
                    </button>
                    <button type="button" className="dr-icon-btn" title="Notifications">
                        &#128276;
                    </button>
                    <button type="button" className="dr-icon-btn" title="Room options">
                        &bull;&bull;&bull;
                    </button>
                </div>
            </div>

            {/* Scrollable message stream + fixed bottom composer */}
            <div id="chatContentBox" className="dr-chat-content-box">
                <div id="chatLogBox" className="dr-chat-log-box">
                    <ul className="dr-message-list">
                        {messages.length > 0 ? (
                            messages.map((message, index) => {
                                const resolvedName =
                                    message.senderName ||
                                    message.username ||
                                    usernameById[message.poster_id] ||
                                    message.poster_id;

                                return (
                                    <MessageItem
                                        key={message.message_id || message.id || index}
                                        message={{ ...message, senderName: resolvedName }}
                                    />
                                );
                            })
                        ) : (
                            <p className="no-messages dr-empty-state">No messages yet!</p>
                        )}
                    </ul>
                </div>

                <ChatInputForm
                    value={inputText}
                    onChange={setInputText}
                    onSubmit={handleMessageInput}
                    disabled={!currentRoom}
                    roomName={currentRoom ? currentRoom.title : ''}
                    typingUsers={typingUsers}
                />
            </div>
        </main>
    );
}