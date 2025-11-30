import './CaptionDisplay.css';

type DisplayMode = 'original' | 'translation' | 'both';

interface CaptionDisplayProps {
  speakerLabel?: string | null;
  speakerColor?: string;
  originalText: string;
  translatedText: string;
  displayMode: DisplayMode;
  isFinal: boolean;
}

export function CaptionDisplay({
  speakerLabel,
  speakerColor,
  originalText,
  translatedText,
  displayMode,
  isFinal,
}: CaptionDisplayProps) {
  const showOriginal = displayMode === 'original' || displayMode === 'both';
  const showTranslation = (displayMode === 'translation' || displayMode === 'both') && translatedText;

  if (!originalText && !translatedText) {
    return null;
  }

  return (
    <div className={`caption-block ${isFinal ? 'final' : 'pending'}`}>
      {/* Speaker Label */}
      {speakerLabel && (
        <div 
          className="speaker-label"
          style={{ color: speakerColor }}
        >
          {speakerLabel}
        </div>
      )}

      {/* Original Text */}
      {showOriginal && originalText && (
        <div className="caption-text original">
          {originalText}
        </div>
      )}

      {/* Translated Text */}
      {showTranslation && (
        <div className="caption-text translation">
          {translatedText}
        </div>
      )}
    </div>
  );
}

