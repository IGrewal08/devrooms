import { NavLink } from 'react-router-dom';

const GATEWAY_DOCS_URL = `${(
    import.meta.env.VITE_API_GATEWAY_URL || 'http://localhost:3000/api'
).replace(/\/api\/?$/, '')}/docs`;

/**
 * Layout
 * Consistent shell (header with brand + navigation, main content area, footer)
 * shared across all DevRooms routed views.
 */
export default function Layout({
    currentUser,
    currentRoom,
    onOpenSettings,
    children,
}) {
    return (
        <div className="dr-app-shell">
            <header className="dr-top-nav">
                <div className="dr-top-nav-left">
                    <NavLink to="/" className="dr-nav-brand">
                        <span className="dr-brand-logo">D</span>
                        <span className="dr-brand-title">DevRooms</span>
                        <span className="dr-beta-badge">BETA</span>
                    </NavLink>

                    <nav className="dr-nav-links" aria-label="Primary navigation">
                        <NavLink
                            to="/"
                            end
                            className={({ isActive }) =>
                                `dr-nav-link ${isActive ? 'is-active' : ''}`
                            }
                        >
                            Workspace
                        </NavLink>
                        <NavLink
                            to="/rooms"
                            className={({ isActive }) =>
                                `dr-nav-link ${isActive ? 'is-active' : ''}`
                            }
                        >
                            Rooms
                        </NavLink>
                        <NavLink
                            to="/assistant"
                            className={({ isActive }) =>
                                `dr-nav-link ${isActive ? 'is-active' : ''}`
                            }
                        >
                            AI Assistant
                        </NavLink>
                    </nav>
                </div>

                <div className="dr-top-nav-right">
                    {currentRoom?.title && (
                        <span className="dr-active-room-pill" title="Active room">
                            &lt;/&gt; {currentRoom.title}
                        </span>
                    )}
                    <button
                        type="button"
                        className="dr-nav-user-btn"
                        onClick={onOpenSettings}
                    >
                        {currentUser ? currentUser.username : 'Sign in'}
                    </button>
                </div>
            </header>

            <div className="dr-app-main">{children}</div>

            <footer className="dr-app-footer">
                <span>DevRooms &middot; One project. Focused rooms.</span>
                <div className="dr-footer-right">
                    <a
                        href={GATEWAY_DOCS_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="dr-footer-link"
                    >
                        API Docs
                    </a>
                    <span>&middot;</span>
                    <span>
                        {currentUser ? `Signed in as ${currentUser.username}` : 'Guest'}
                    </span>
                </div>
            </footer>
        </div>
    );
}