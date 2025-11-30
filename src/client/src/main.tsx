import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { App } from './App';
import { PanelCapturePage } from './pages/PanelCapturePage';
import { AudiencePage } from './pages/AudiencePage';
import './styles/global.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<App />} />
        <Route path="/panel/:sessionId" element={<PanelCapturePage />} />
        <Route path="/session/:sessionId" element={<AudiencePage />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>
);

