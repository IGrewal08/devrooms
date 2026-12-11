import { useEffect, useState, useCallback, useRef } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import './App.css';
import Layout from './Layout';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import RightPanel from './RightPanel';
import RoomsPage from './RoomsPage';
import AiAssistantPage from './AiAssistantPage';
import {
    clearToken,
    getCurrentUser,
    getRooms,
    getToken,
    login,
    logout,
    register,
} from './api';
import { socket } from './socket';

const getRoomId = (room) => room?.id || room?.room_id || null;

function App() {
    const navigate = useNavigate();

    const [currentRoom, setCurrentRoom] = useState(null);
    const [rooms, setRooms] = useState([]);
    const [currentUser, setCurrentUser] = useState(null);
    const [roomMembers, setRoomMembers] = useState([]);
    const [latestSummary, setLatestSummary] = useState(null);
    const [roomMessages, setRoomMessages] = useState([]);

    const [showAuthModal, setShowAuthModal] = useState(!getToken());
    const [authMode, setAuthMode] = useState('login');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [authError, setAuthError] = useState('');
    const [authBusy, setAuthBusy] = useState(false);

    const appendChatMessageRef = useRef(null);
    const activeRoomId = getRoomId(currentRoom);

    useEffect(() => {
        const onConnect = () => {
            console.log(
                '[client] connected id=',
                socket.id,
                'transport=',
                socket.io.engine.transport.name,
            );
        };
        const onConnectError = (err) => {
            console.error('[client] connect_error:', err.message, err.data);
        };

        socket.on('connect', onConnect);
        socket.on('connect_error', onConnectError);
        return () => {
            socket.off('connect', onConnect);
            socket.off('connect_error', onConnectError);
        };
    }, []);

    // Load initial rooms from backend API on mount
    const loadWorkspace = useCallback(async (isCancelled = () => false) => {
        if (!getToken()) {
            setShowAuthModal(true);
            return;
        }

        try {
            const user = await getCurrentUser();
            if (isCancelled()) return;
            setCurrentUser(user);
            setShowAuthModal(false);

            const roomList = await getRooms();
            if (isCancelled()) return;
            const list = Array.isArray(roomList) ? roomList : roomList?.rooms || [];
            setRooms(list);
            if (list.length > 0) {
                setCurrentRoom((prev) => prev || list[0] || null);
            }
        } catch (err) {
            console.error('Failed to load workspace:', err);
            if (!isCancelled() && err.status === 401) {
                clearToken();
                setCurrentUser(null);
                setShowAuthModal(true);
            }
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        loadWorkspace(() => cancelled);
        return () => {
            cancelled = true;
        };
    }, [loadWorkspace]);

    // Create socket connection on application load while user is authenticated
    useEffect(() => {
        if (!currentUser) return;

        socket.connect();

        function handleRoomRemoved({ roomId }) {
            setRooms((prev) => prev.filter((r) => getRoomId(r) !== roomId));
            setCurrentRoom((prev) => {
                if (getRoomId(prev) !== roomId) return prev;
                setRoomMembers([]);
                setLatestSummary(null);
                return null;
            });
        }

        socket.on('room:removed', handleRoomRemoved);
        socket.on('room:deleted', handleRoomRemoved);
        return () => {
            socket.off('room:removed', handleRoomRemoved);
            socket.off('room:deleted', handleRoomRemoved);
            socket.disconnect();
        };
    }, [currentUser]);

    // Join/leave socket room channels cleanly when activeRoomId changes or reconnects
    useEffect(() => {
        if (!currentUser || !activeRoomId) return;

        const joinActiveRoom = () => {
            socket.emit('room:join', { roomId: activeRoomId }, (res) => {
                console.log('[client] room:join ack:', activeRoomId, res);
                if (res && !res.ok) {
                    console.warn('room:join rejected:', res.error);
                }
            });
        };

        joinActiveRoom();
        socket.on('connect', joinActiveRoom);

        return () => {
            socket.off('connect', joinActiveRoom);
            socket.emit('room:leave', { roomId: activeRoomId });
        };
    }, [currentUser, activeRoomId]);

    const handleChangeRoom = useCallback((room) => {
        setCurrentRoom(room);
        setRoomMembers([]);
        setLatestSummary(null);
    }, []);

    function handleOpenRoomInWorkspace(room) {
        handleChangeRoom(room);
        navigate('/');
    }

    function handleRoomCreated(createdRoom) {
        if (!createdRoom) return;
        setRooms((prev) => [createdRoom, ...prev]);
        handleChangeRoom(createdRoom);
    }

    function handleRoomUpdated(updatedRoom) {
        const updatedId = getRoomId(updatedRoom);
        if (!updatedId) return;

        setRooms((prev) =>
            prev.map((r) =>
                getRoomId(r) === updatedId ? { ...r, ...updatedRoom } : r,
            ),
        );
        setCurrentRoom((prev) =>
            getRoomId(prev) === updatedId ? { ...prev, ...updatedRoom } : prev,
        );
    }

    function handleRoomDeleted(deleteRoomId) {
        const remaining = rooms.filter((r) => getRoomId(r) !== deleteRoomId);
        setRooms(remaining);

        if (activeRoomId === deleteRoomId) {
            handleChangeRoom(remaining[0] || null);
        }
    }

    async function handleAuthSubmit(e) {
        e.preventDefault();
        setAuthError('');
        setAuthBusy(true);

        try {
            const payload = { username: username.trim(), password };
            if (authMode === 'register') {
                await register(payload);
            } else {
                await login(payload);
            }
            setUsername('');
            setPassword('');
            await loadWorkspace();
        } catch (err) {
            setAuthError(err.message || 'Authentication failed.');
        } finally {
            setAuthBusy(false);
        }
    }

    function handleLogout() {
        logout();
        setCurrentUser(null);
        setRooms([]);
        handleChangeRoom(null);
        setShowAuthModal(true);
    }

    const handleRegisterAppendMessage = useCallback((fn) => {
        appendChatMessageRef.current = fn;
    }, []);

    const handleSummaryPosted = useCallback((postedMessage) => {
        if (postedMessage && appendChatMessageRef.current) {
            appendChatMessageRef.current(postedMessage);
        }
    }, []);

    return (
        <Layout
            currentUser={currentUser}
            currentRoom={currentRoom}
            onOpenSettings={() => setShowAuthModal(true)}
        >
            <Routes>
                <Route
                    path="/"
                    element={
                        <div id="mainContainer">
                            <Sidebar
                                rooms={rooms}
                                currentRoom={currentRoom}
                                currentUser={currentUser}
                                handleChangeRoom={handleChangeRoom}
                                onRoomCreated={handleRoomCreated}
                                onRoomDeleted={handleRoomDeleted}
                                onRoomJoined={loadWorkspace}
                                onOpenSettings={() => setShowAuthModal(true)}
                            />
                            <ChatArea
                                currentRoom={currentRoom}
                                currentUser={currentUser}
                                roomMembers={roomMembers}
                                onRegisterAppendMessage={handleRegisterAppendMessage}
                                onRoomUpdated={handleRoomUpdated}
                                onMessagesChange={setRoomMessages}
                            />
                            <RightPanel
                                currentRoom={currentRoom}
                                currentUser={currentUser}
                                messages={roomMessages}
                                onMembersLoaded={setRoomMembers}
                                onSummaryGenerated={setLatestSummary}
                                onSummaryPosted={handleSummaryPosted}
                            />
                        </div>
                    }
                />

                <Route
                    path="/rooms"
                    element={
                        <RoomsPage
                            rooms={rooms}
                            currentRoom={currentRoom}
                            currentUser={currentUser}
                            onOpenRoom={handleOpenRoomInWorkspace}
                            onRoomCreated={handleRoomCreated}
                            onRoomUpdated={handleRoomUpdated}
                            onRoomDeleted={handleRoomDeleted}
                            onRoomJoined={loadWorkspace}
                            onOpenAuth={() => setShowAuthModal(true)}
                        />
                    }
                />

                <Route
                    path="/assistant"
                    element={
                        <AiAssistantPage
                            rooms={rooms}
                            currentRoom={currentRoom}
                            currentUser={currentUser}
                            latestSummary={latestSummary}
                            onSummaryGenerated={setLatestSummary}
                            onOpenRoom={handleOpenRoomInWorkspace}
                            onOpenAuth={() => setShowAuthModal(true)}
                        />
                    }
                />

                <Route
                    path="*"
                    element={
                        <Navigate
                            to="/"
                            replace
                        />
                    }
                />
            </Routes>

            {showAuthModal && (
                <div
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(0, 0, 0, 0.72)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 1000,
                    }}
                >
                    <div
                        className="dr-card"
                        style={{ width: '340px', marginTop: 0, padding: '20px' }}
                    >
                        <div className="dr-card-title">
                            {currentUser
                                ? `Signed in as ${currentUser.username}`
                                : authMode === 'login'
                                    ? 'Sign in to DevRooms'
                                    : 'Create a DevRooms account'}
                        </div>
                        <div className="dr-card-subtitle">
                            Authenticated via API Gateway (JWT)
                        </div>

                        {currentUser ? (
                            <div
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '10px',
                                }}
                            >
                                <button
                                    type="button"
                                    className="dr-tool-card"
                                    onClick={handleLogout}
                                >
                                    <span className="dr-tool-title">Sign out</span>
                                    <span className="dr-tool-arrow">&rarr;</span>
                                </button>
                                <button
                                    type="button"
                                    className="dr-invite-btn"
                                    onClick={() => setShowAuthModal(false)}
                                >
                                    Close
                                </button>
                            </div>
                        ) : (
                            <form
                                onSubmit={handleAuthSubmit}
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '10px',
                                }}
                            >
                                <input
                                    type="text"
                                    required
                                    value={username}
                                    placeholder={
                                        authMode === 'login' ? 'Username or email' : 'Username'
                                    }
                                    onChange={(e) => setUsername(e.target.value)}
                                    className="dr-search-box dr-search-input"
                                />

                                <input
                                    type="password"
                                    required
                                    placeholder="Password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    className="dr-search-box dr-search-input"
                                />

                                {authError && (
                                    <div style={{ color: '#f87171', fontSize: '0.78rem' }}>
                                        {authError}
                                    </div>
                                )}

                                <button
                                    type="submit"
                                    disabled={authBusy}
                                    className="dr-tool-card"
                                    style={{ justifyContent: 'center' }}
                                >
                                    <span className="dr-tool-title">
                                        {authBusy
                                            ? 'Please wait...'
                                            : authMode === 'login'
                                                ? 'Sign in'
                                                : 'Register'}
                                    </span>
                                </button>

                                <button
                                    type="button"
                                    className="dr-invite-btn"
                                    style={{ marginTop: 0 }}
                                    onClick={() => {
                                        setAuthError('');
                                        setAuthMode(authMode === 'login' ? 'register' : 'login');
                                    }}
                                >
                                    {authMode === 'login'
                                        ? 'Need an account? Register'
                                        : 'Already have an account? Sign in'}
                                </button>
                            </form>
                        )}
                    </div>
                </div>
            )}
        </Layout>
    );
}

export default App;