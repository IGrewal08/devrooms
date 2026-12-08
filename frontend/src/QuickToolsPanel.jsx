/**
 * QuickToolsPanel
 * Renders the DevAgent status card, current room summary preview, and
 * one-click "Summarize room" action in RightPanel.jsx.
 */
export default function QuickToolsPanel({
  agentStatus = 'Ready to collaborate',
  currentSummary = 'No room summary generated yet.',
  toolsUsed = [],
  aiGenerated = false,
  hasSummary = false,
  onSummarizeRoom,
  hasActiveRoom = false,
  isSummarizing = false,
}) {
  const isDisabled = !hasActiveRoom || isSummarizing;

  function handleClick() {
    if (isDisabled || !onSummarizeRoom) return;
    onSummarizeRoom();
  }

  return (
    <>
      <section className="dr-panel-section">
        <div className="dr-section-header">
          <span className="dr-section-label">YOUR ROOM AGENT</span>
        </div>

        <div className="dr-agent-header-row">
          <div className="dr-avatar dr-avatar-agent dr-avatar-sm">&#10022;</div>
          <div>
            <div className="dr-member-name">DevAgent</div>
            <div className="dr-member-role">
              {hasActiveRoom ? agentStatus : 'Select a room first'}
            </div>
          </div>
        </div>

        <div className="dr-mini-summary-card">
          <div className="dr-mini-summary-title">
            Current room summary
            {hasSummary ? (aiGenerated ? ' · AI-generated' : ' · Summary') : ''}
          </div>
          <p className="dr-mini-summary-text">{currentSummary}</p>
          {hasSummary && Array.isArray(toolsUsed) && toolsUsed.length > 0 && (
            <p className="dr-member-role">
              How this answer was produced: {toolsUsed.join(', ')}
            </p>
          )}
        </div>
      </section>

      <section className="dr-panel-section">
        <div className="dr-section-header">
          <span className="dr-section-label">QUICK TOOLS</span>
        </div>

        <div className="dr-quick-tools-list">
          <button
            type="button"
            className="dr-tool-card"
            onClick={handleClick}
            disabled={isDisabled}
          >
            <div>
              <div className="dr-tool-title">
                {isSummarizing ? 'Summarizing room...' : 'Summarize room'}
              </div>
              <div className="dr-tool-desc">
                Capture key points with tech term definitions
              </div>
            </div>
            <span className="dr-tool-arrow">{String.fromCharCode(8599)}</span>
          </button>
        </div>
      </section>
    </>
  );
}
