import { useState } from 'react';
import './SettingsPanel.css';

type DisplayMode = 'original' | 'translation' | 'both';
type FontSize = 'small' | 'medium' | 'large';

interface SettingsPanelProps {
  displayMode: DisplayMode;
  onDisplayModeChange: (mode: DisplayMode) => void;
  fontSize: FontSize;
  onFontSizeChange: (size: FontSize) => void;
  hasTranslation: boolean;
  // TTS settings
  ttsEnabled?: boolean;
  onTtsToggle?: (enabled: boolean) => void;
}

export function SettingsPanel({
  displayMode,
  onDisplayModeChange,
  fontSize,
  onFontSizeChange,
  hasTranslation,
  ttsEnabled,
  onTtsToggle,
}: SettingsPanelProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="settings-panel">
      <button 
        className="settings-toggle"
        onClick={() => setIsOpen(!isOpen)}
        aria-label="Settings"
      >
        ⚙️ Settings
      </button>

      {isOpen && (
        <div className="settings-dropdown">
          {/* Display Mode */}
          {hasTranslation && (
            <div className="setting-group">
              <label className="setting-label">Display</label>
              <div className="button-group">
                <button
                  className={`btn-option ${displayMode === 'original' ? 'active' : ''}`}
                  onClick={() => onDisplayModeChange('original')}
                >
                  Original
                </button>
                <button
                  className={`btn-option ${displayMode === 'translation' ? 'active' : ''}`}
                  onClick={() => onDisplayModeChange('translation')}
                >
                  Translation
                </button>
                <button
                  className={`btn-option ${displayMode === 'both' ? 'active' : ''}`}
                  onClick={() => onDisplayModeChange('both')}
                >
                  Both
                </button>
              </div>
            </div>
          )}

          {/* Font Size */}
          <div className="setting-group">
            <label className="setting-label">Font Size</label>
            <div className="button-group">
              <button
                className={`btn-option ${fontSize === 'small' ? 'active' : ''}`}
                onClick={() => onFontSizeChange('small')}
              >
                A
              </button>
              <button
                className={`btn-option ${fontSize === 'medium' ? 'active' : ''}`}
                onClick={() => onFontSizeChange('medium')}
              >
                A
              </button>
              <button
                className={`btn-option ${fontSize === 'large' ? 'active' : ''}`}
                onClick={() => onFontSizeChange('large')}
              >
                A
              </button>
            </div>
          </div>

          {/* TTS Toggle (if available and has translation) */}
          {hasTranslation && onTtsToggle && (
            <div className="setting-group">
              <label className="setting-label">Audio Playback</label>
              <div className="button-group">
                <button
                  className={`btn-option ${ttsEnabled ? '' : 'active'}`}
                  onClick={() => {
                    console.log('[SettingsPanel] TTS Off button clicked');
                    onTtsToggle(false);
                  }}
                >
                  Off
                </button>
                <button
                  className={`btn-option ${ttsEnabled ? 'active' : ''}`}
                  onClick={() => {
                    console.log('[SettingsPanel] TTS On button clicked');
                    onTtsToggle(true);
                  }}
                >
                  🔊 On
                </button>
              </div>
              {ttsEnabled && (
                <p className="setting-hint">Translation will be spoken aloud</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

