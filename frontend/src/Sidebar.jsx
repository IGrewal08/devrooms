import { useState } from 'react';
import UserProfileFooter from './UserProfileFooter';
import { createRooms, deleteRoom, joinRoomWithInvite } from './api.js';

const getRoomId = (room) => room?.id || room?.room_id || null;

/**
 * Sidebar (Left Column)
 * Displays the DevRooms brand header, workspace card, active rooms list,
 * inline room creation form, invite-code join action, project section, and user profile footer.
 */
export default function Sidebar({
  rooms = [],
  currentRoom,
  currentUser,
  handleChangeRoom,
  onRoomCreated,
  onRoomDeleted,
  onRoomJoined,
  onOpenSettings,
}) {
  const [projects] = useState([]);
  const [newRoomName, setNewRoomName] = useState('');
  const [busyCreate, setBusyCreate] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  // get current active room Id
  const activeRoomId = getRoomId(currentRoom);

  // ensure current login user data is displayed correctly
  const footerUser = currentUser
    ? { username: currentUser.username || 'Guest', status: 'Online' }
    : { username: 'Guest', status: 'Offline' };

  // Create a new room via POST /api/rooms and append it to the sidebar list
  async function handleCreateRoom(e) {
    e.preventDefault();
    const trimmedTitle = newRoomName.trim();
    if (!trimmedTitle || busyCreate) return;

    setBusyCreate(true);
    try {
      const created = await createRooms({
        title: trimmedTitle,
        description: 'Room created from sidebar',
      });
      setNewRoomName('');
      if (created) {
        onRoomCreated?.(created);
      }
    } catch (err) {
      console.error('Error creating room:', err);
      window.alert(`Could not create room: ${err.message}`);
    } finally {
      setBusyCreate(false);
    }
  }

  // Delete a existing room via DELETE /api/rooms and remove it from the sidebar
  async function handleDeleteRoom(e, room) {
    e.stopPropagation();
    const roomId = getRoomId(room);
    if (!roomId || deletingId) return;

    setDeletingId(roomId);
    try {
      await deleteRoom(roomId);
      onRoomDeleted?.(roomId);
    } catch (err) {
      console.error('Error deleting room:', err);
      window.alert(`Could not delete room: ${err.message}`);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleJoinInvite() {
    const code = window.prompt('Enter room invite code:');
    if (!code || !code.trim()) return;

    try {
      await joinRoomWithInvite(code.trim());
      if (onRoomJoined) {
        await onRoomJoined();
      }
    } catch (err) {
      console.error('Failed to join room:', err);
      window.alert(`Could not join room: ${err.message}`);
    }
  }

  return (
    <aside
      id="panel"
      className="dr-sidebar"
    >
      <div id="sidebarMain">
        {/* Workspace selector card */}
        <div className="section dr-workspace-card">
          <div className="dr-workspace-icon">O</div>
          <div className="dr-workspace-meta">
            <div className="dr-workspace-name">Orbit workspace</div>
            <div className="dr-workspace-sub">Team workspace</div>
          </div>
        </div>

        {/* Active Rooms list */}
        <div className="section dr-sidebar-section">
          <div className="dr-section-header">
            <span className="dr-section-label">ACTIVE ROOMS</span>
            <span className="dr-section-count">{rooms.length}</span>
          </div>

          <ul id="roomList">
            {rooms.map((room, index) => {
              const roomId = getRoomId(room);
              const isActive = activeRoomId !== null && roomId === activeRoomId;

              return (
                <li
                  key={roomId || index}
                  onClick={() => handleChangeRoom?.(room)}
                  className={`roomItem ${isActive ? 'dr-room-active' : ''}`}
                >
                  <span className="dr-room-icon">&lt;/&gt;</span>
                  <div className="dr-room-text">
                    <div className="dr-room-name">{room.title || room}</div>
                    <div className="dr-room-desc">
                      {room.description || 'Room chat'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletingId === roomId}
                    onClick={(e) => handleDeleteRoom(e, room)}
                    title="Delete room"
                  >
                    {deletingId === roomId ? '...' : 'Delete'}
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Inline "New room name... +" form */}
          <form
            onSubmit={handleCreateRoom}
            className="dr-new-room-form"
          >
            <input
              type="text"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="New room name..."
              className="dr-new-room-input"
            />
            <button
              type="submit"
              disabled={busyCreate}
              className="dr-new-room-btn"
              title="Create new room"
            >
              {busyCreate ? '...' : '+'}
            </button>
          </form>

          <button
            type="button"
            className="dr-invite-btn"
            onClick={handleJoinInvite}
          >
            + Join with invite code
          </button>
        </div>

        {/* Project / Shared artifacts section */}
        <div className="section dr-sidebar-section">
          <div className="dr-section-header">
            <span className="dr-section-label">PROJECT</span>
          </div>
          <ul className="dr-project-list">
            {projects.length > 0 ? (
              projects.map((project, index) => (
                <li
                  key={project.id || index}
                  className="dr-project-item"
                >
                  {project.name || 'No Projects Were Found.'}
                </li>
              ))
            ) : (
              <li className="dr-project-item">
                <span>Shared artifacts</span>
                <span className="dr-section-count">0</span>
              </li>
            )}
          </ul>
        </div>
      </div>

      {/* Bottom tagline and authenticated user status bar */}
      <UserProfileFooter
        user={footerUser}
        onOpenSettings={onOpenSettings}
      />
    </aside>
  );
}
