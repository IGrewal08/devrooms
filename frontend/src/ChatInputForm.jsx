/**
 * ChatInputForm
 * Controlled chat composer matching the Figma design.
 */
export default function ChatInputForm({
    value,
    onChange,
    onSubmit,
    disabled = false,
    roomName = '',
    typingUsers = [],
}) {
    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (!disabled && value.trim()) {
                onSubmit(e);
            }
        }
    };

    const handleInsertAgentMention = () => {
        if (!value.includes('@DevAgent')) {
            onChange(`@DevAgent ${value}`.trimStart());
        }
    };

    const typingLabel =
        typingUsers.length > 0 ? `${typingUsers.join(', ')} is typing...` : '';

    return (
        <div className="dr-composer-wrapper">
            <div className="dr-typing-indicator">
                {typingLabel ? `\u2022\u2022\u2022 ${typingLabel}` : '\u00A0'}
            </div>

            <form onSubmit={onSubmit} id="inputContainer" className="dr-composer-box">
                <textarea
                    className="dr-composer-input"
                    rows={1}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={
                        roomName
                            ? `Message ${roomName} or ask @DevAgent...`
                            : 'Select a room first'
                    }
                    disabled={disabled}
                />

                <div className="dr-composer-toolbar">
                    <div className="dr-composer-actions">
                        <button
                            type="button"
                            className="dr-icon-btn"
                            title="Attach context"
                            disabled={disabled}
                        >
                            +
                        </button>
                        <button
                            type="button"
                            className="dr-icon-btn"
                            title="Mention teammate"
                            disabled={disabled}
                            onClick={() => onChange(`${value}@`)}
                        >
                            @
                        </button>
                        <button
                            type="button"
                            className="dr-agent-pill-btn"
                            disabled={disabled}
                            onClick={handleInsertAgentMention}
                        >
                            &#10022; DevAgent
                        </button>
                    </div>

                    <div className="dr-composer-submit-group">
                        <span className="dr-shortcut-hint">
                            &crarr; send &middot; &uArr;&crarr; new line
                        </span>
                        <button
                            type="submit"
                            className="dr-send-btn"
                            disabled={disabled || !value.trim()}
                            aria-label="Send message"
                        >
                            &uarr;
                        </button>
                    </div>
                </div>
            </form>
        </div>
    );
}