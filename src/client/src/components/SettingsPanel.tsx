import { useState } from 'react';
import './SettingsPanel.css';

type DisplayMode = 'original' | 'translation';
type FontSize = 'small' | 'medium' | 'large';

const TARGET_LANGUAGE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'el', label: 'Greek (Ελληνικά)' },
  { code: 'es', label: 'Spanish (Español)' },
  { code: 'fr', label: 'French (Français)' },
  { code: 'de', label: 'German (Deutsch)' },
  { code: 'it', label: 'Italian (Italiano)' },
  { code: 'pt', label: 'Portuguese (Português)' },
  { code: 'ru', label: 'Russian (Русский)' },
  { code: 'zh', label: 'Chinese (中文)' },
  { code: 'ja', label: 'Japanese (日本語)' },
];

interface SettingsPanelProps {
  displayMode: DisplayMode;
  onDisplayModeChange: (mode: DisplayMode) => void;
  fontSize: FontSize;
  onFontSizeChange: (size: FontSize) => void;
  hasTranslation: boolean;
  targetLanguage?: string;
  onTargetLanguageChange?: (language: string) => void;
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
  targetLanguage,
  onTargetLanguageChange,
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
          {/* Target Language */}
          {hasTranslation && onTargetLanguageChange && (
            <div className="setting-group">
              <label className="setting-label" htmlFor="targetLanguageSelect">Target Language</label>
              <select
                id="targetLanguageSelect"
                className="select-control"
                value={targetLanguage || 'en'}
                onChange={(e) => onTargetLanguageChange(e.target.value)}
              >
                {TARGET_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="setting-hint">Affects live translation and audio</p>
            </div>
          )}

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

