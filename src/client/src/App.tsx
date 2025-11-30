export function App() {
  return (
    <div className="app-container">
      <header className="app-header">
        <h1>Live Audio Translation</h1>
        <p className="subtitle">Real-time captions and translation for conferences</p>
      </header>
      
      <main className="app-main">
        <section className="info-section">
          <h2>Getting Started</h2>
          <ol className="steps-list">
            <li>
              <strong>Create a session</strong> using the CLI:
              <code>npm run start-session -- -i en -t el -n "Your Session"</code>
            </li>
            <li>
              <strong>Open the Panel Capture URL</strong> on the machine with the microphone
            </li>
            <li>
              <strong>Share the Audience URL</strong> (or QR code) with attendees
            </li>
            <li>
              <strong>Start streaming</strong> and speak into the microphone
            </li>
          </ol>
        </section>

        <section className="features-section">
          <div className="feature-card">
            <h3>🎤 Live Captions</h3>
            <p>Low-latency transcription with speaker diarization</p>
          </div>
          <div className="feature-card">
            <h3>🌐 Live Translation</h3>
            <p>Real-time subtitles in 60+ languages</p>
          </div>
          <div className="feature-card">
            <h3>👥 Speaker Labels</h3>
            <p>Automatic speaker identification with color coding</p>
          </div>
        </section>
      </main>

      <footer className="app-footer">
        <p>Powered by Soniox Speech-to-Text API</p>
      </footer>
    </div>
  );
}

