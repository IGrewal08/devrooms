import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useNavigate,
  useLocation,
} from 'react-router-dom';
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

// Extracts a normalized room id regardless of whether the API uses id or room_id for room routing
const getRoomId = (room) => room?.id || room?.room_id || null;

/**
 * Root application component managing auth state, active room state, routes, and socket lifestyle
 */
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

  const { pathname } = useLocation();
  const isOnChatPage = pathname === '/';

  // Logs socket connection and connection errors for debugging
  useEffect(() => {
    // Logs when the socket connects and reports the active transport
    const onConnect = () => {
      console.log(
        '[client] connected id=',
        socket.id,
        'transport=',
        socket.io.engine.transport.name,
      );
    };
    // Logs socket connection or authentication errors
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

  // Fetches the authenticated user and room list from the API gateway
  const loadWorkspace = useCallback(
    async (isCancelled = () => false, resetRoom = false) => {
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
          setCurrentRoom((prev) =>
            resetRoom ? list[0] : prev || list[0] || null,
          );
        } else if (resetRoom) {
          setCurrentRoom(null);
        }
      } catch (err) {
        console.error('Failed to load workspace:', err);
        if (!isCancelled() && err.status === 401) {
          clearToken();
          setCurrentUser(null);
          setShowAuthModal(true);
        }
      }
    },
    [],
  );

  // Loads initial workspace data on mount and cleans up stale state if unmounted
  useEffect(() => {
    let cancelled = false;
    // Checks whether this mount effect has been superseded or unmounted
    const isCancelled = () => cancelled;
    loadWorkspace(isCancelled);
    return () => {
      cancelled = true;
    };
  }, [loadWorkspace]);

  // Connects the shared socket while signed in and listens for room removal or deletion events
  useEffect(() => {
    if (!currentUser) return;

    socket.connect();

    // Removes kicked or deleted rooms from state and clears active room state if affected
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

  // Joins the active socket room on the chat route and leaves it on cleanup or route change
  useEffect(() => {
    if (!currentUser || !activeRoomId || !isOnChatPage) return;

    // Emits room:join for the current room once connected
    const joinActiveRoom = () => {
      socket.emit('room:join', { roomId: activeRoomId }, (res) => {
        console.log('[client] room:join ack:', activeRoomId, res);
        if (res && !res.ok) {
          console.warn('[client] room:join rejected:', res.error);
        }
      });
    };

    if (socket.connected) {
      joinActiveRoom();
    }

    socket.on('connect', joinActiveRoom);

    return () => {
      socket.off('connect', joinActiveRoom);
      if (socket.connected) {
        socket.emit('room:leave', { roomId: activeRoomId });
      }
    };
  }, [currentUser, activeRoomId, isOnChatPage]);

  // Updates the active room and resets room-scoped members and summary state
  const handleChangeRoom = useCallback((room) => {
    setCurrentRoom(room);
    setRoomMembers([]);
    setLatestSummary(null);
  }, []);

  // Selects a room and navigates back to the main workspace view
  function handleOpenRoomInWorkspace(room) {
    handleChangeRoom(room);
    navigate('/');
  }

  // Prepends a newly created room to the list and selects it
  function handleRoomCreated(createdRoom) {
    if (!createdRoom) return;
    setRooms((prev) => [createdRoom, ...prev]);
    handleChangeRoom(createdRoom);
  }

  // Merges updated room metadata into both the rooms list and active room state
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

  // Removes a deleted room and falls back to the first remaining room if needed
  function handleRoomDeleted(deleteRoomId) {
    setRooms((prev) => {
      const remaining = prev.filter((r) => getRoomId(r) !== deleteRoomId);
      setCurrentRoom((curr) =>
        getRoomId(curr) === deleteRoomId ? remaining[0] || null : curr,
      );
      return remaining;
    });
  }

  // Submits login or registration credentials and reloads workspace data on success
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
      await loadWorkspace(() => false, true);
    } catch (err) {
      setAuthError(err.message || 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  // Clears session tokens and resets user/room state back to the auth modal
  function handleLogout() {
    logout();
    setCurrentUser(null);
    setRooms([]);
    handleChangeRoom(null);
    setShowAuthModal(true);
  }

  // Stores the message-appending callback exposed by ChatArea
  const handleRegisterAppendMessage = useCallback((fn) => {
    appendChatMessageRef.current = fn;
  }, []);

  // Forwards newly posted AI summary messages into ChatArea
  const handleSummaryPosted = useCallback((postedMessage) => {
    if (postedMessage && appendChatMessageRef.current) {
      appendChatMessageRef.current(postedMessage);
    }
  }, []);

  // Opens the authentication/settings modal
  const handleOpenSettings = useCallback(() => {
    setShowAuthModal(true);
  }, []);

  // Computes the active class string for navigation links
  const getNavLinkClass = ({ isActive }) =>
    `dr-nav-link ${isActive ? 'is-active' : ''}`;

  // Updates username input state as the user types
  const handleUsernameChange = (e) => {
    setUsername(e.target.value);
  };

  // Updates password input state as the user types
  const handlePasswordChange = (e) => {
    setPassword(e.target.value);
  };

  // Closes the authentication/settings modal
  const handleCloseAuthModal = () => {
    setShowAuthModal(false);
  };

  // Toggles between login and registration modes and clears auth errors
  const handleToggleAuthMode = () => {
    setAuthError('');
    setAuthMode((prev) => (prev === 'login' ? 'register' : 'login'));
  };

  return (
    <Layout
      currentUser={currentUser}
      currentRoom={currentRoom}
      onOpenSettings={handleOpenSettings}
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
                onOpenSettings={handleOpenSettings}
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
              onOpenAuth={handleOpenSettings}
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
              onOpenAuth={handleOpenSettings}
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
                  onClick={handleCloseAuthModal}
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
                  onChange={handleUsernameChange}
                  className="dr-search-box dr-search-input"
                />

                <input
                  type="password"
                  required
                  placeholder="Password"
                  value={password}
                  onChange={handlePasswordChange}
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
                  onClick={handleToggleAuthMode}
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
