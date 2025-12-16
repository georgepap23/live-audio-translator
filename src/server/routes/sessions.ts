/**
 * Session REST API Routes
 */

import { Router, type Request, type Response } from 'express';
import { sessionManager } from '../sessions/session-manager.js';
import type { CreateSessionRequest, CreateSessionResponse, GetSessionResponse } from '../../shared/types.js';
import QRCode from 'qrcode';
import { mkdir } from 'fs/promises';
import { join } from 'path';
import { config } from '../config.js';

export const sessionsRouter = Router();

/**
 * Generate and save QR code for session
 */
async function generateQRCode(sessionId: string, url: string): Promise<string> {
  const qrDir = join(process.cwd(), 'qr');
  await mkdir(qrDir, { recursive: true });

  const pngPath = join(qrDir, `${sessionId}.png`);
  await QRCode.toFile(pngPath, url, {
    type: 'png',
    width: 400,
    margin: 2,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  return pngPath;
}

/**
 * POST /api/sessions - Create a new session
 */
sessionsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const body = req.body as CreateSessionRequest;

    // Validate required fields
    if (!body.name) {
      res.status(400).json({ error: 'Session name is required' });
      return;
    }

    if (!body.inputLanguage) {
      res.status(400).json({ error: 'Input language is required' });
      return;
    }

    // Validate translation configuration
    if (body.translationType === 'ONE_WAY' && !body.targetLanguage) {
      res.status(400).json({ error: 'Target language is required for one-way translation' });
      return;
    }

    if (body.translationType === 'TWO_WAY' && (!body.languageA || !body.languageB)) {
      res.status(400).json({ error: 'Language A and B are required for two-way translation' });
      return;
    }

    const result = await sessionManager.createSession({
      name: body.name,
      inputLanguage: body.inputLanguage,
      translationType: body.translationType || 'NONE',
      targetLanguage: body.targetLanguage,
      languageA: body.languageA,
      languageB: body.languageB,
      contextTerms: body.contextTerms,
      sessionContext: body.sessionContext,
      sonioxGeneralContext: body.sonioxGeneralContext,
    });

    const session = sessionManager.getSession(result.sessionId);
    if (!session) {
      res.status(500).json({ error: 'Failed to create session' });
      return;
    }

    // Generate and save QR code
    try {
      await generateQRCode(result.sessionId, result.audienceUrl);
      console.log(`[Sessions API] QR code generated for session ${result.sessionId}`);
    } catch (qrError) {
      console.error(`[Sessions API] Failed to generate QR code:`, qrError);
      // Don't fail the request, just log the error
    }

    const response: CreateSessionResponse = {
      sessionId: result.sessionId,
      audienceUrl: result.audienceUrl,
      panelCaptureUrl: result.panelCaptureUrl,
      session: {
        id: session.dbSession.id,
        name: session.dbSession.name,
        createdAt: session.dbSession.createdAt,
        status: session.dbSession.status as 'CREATED' | 'ACTIVE' | 'PAUSED' | 'ENDED',
        inputLanguage: session.dbSession.inputLanguage,
        translationType: session.dbSession.translationType as 'NONE' | 'ONE_WAY' | 'TWO_WAY',
        targetLanguage: session.dbSession.targetLanguage,
        languageA: session.dbSession.languageA,
        languageB: session.dbSession.languageB,
        contextTerms: Array.isArray(session.dbSession.contextTerms)
          ? session.dbSession.contextTerms as string[]
          : [],
        sessionContext: session.dbSession.sessionContext || undefined,
        sonioxGeneralContext: Array.isArray(session.dbSession.sonioxGeneralContext)
          ? session.dbSession.sonioxGeneralContext as { key: string; value: string }[]
          : undefined,
      },
    };

    res.status(201).json(response);
  } catch (error) {
    console.error('[Sessions API] Failed to create session:', error);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

/**
 * GET /api/sessions/:id - Get session by ID
 */
sessionsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    
    // Try active session first
    let session = sessionManager.getSession(id);
    
    if (session) {
      const response: GetSessionResponse = {
        audienceUrl: `${config.frontendUrl}/session/${session.dbSession.id}`,
        panelCaptureUrl: `${config.localFrontendUrl}/panel/${session.dbSession.id}`,
        session: {
          id: session.dbSession.id,
          name: session.dbSession.name,
          createdAt: session.dbSession.createdAt,
          status: session.dbSession.status as 'CREATED' | 'ACTIVE' | 'PAUSED' | 'ENDED',
          inputLanguage: session.dbSession.inputLanguage,
          translationType: session.dbSession.translationType as 'NONE' | 'ONE_WAY' | 'TWO_WAY',
          targetLanguage: session.dbSession.targetLanguage,
          languageA: session.dbSession.languageA,
          languageB: session.dbSession.languageB,
          contextTerms: Array.isArray(session.dbSession.contextTerms)
            ? session.dbSession.contextTerms as string[]
            : [],
          sessionContext: session.dbSession.sessionContext || undefined,
          sonioxGeneralContext: Array.isArray(session.dbSession.sonioxGeneralContext)
            ? session.dbSession.sonioxGeneralContext as { key: string; value: string }[]
            : undefined,
        },
      };
      res.json(response);
      return;
    }

    // Try database
    const dbSession = await sessionManager.getSessionFromDb(id);
    if (!dbSession) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    const response: GetSessionResponse = {
      audienceUrl: `${config.frontendUrl}/session/${dbSession.id}`,
      panelCaptureUrl: `${config.localFrontendUrl}/panel/${dbSession.id}`,
      session: {
        id: dbSession.id,
        name: dbSession.name,
        createdAt: dbSession.createdAt,
        status: dbSession.status as 'CREATED' | 'ACTIVE' | 'PAUSED' | 'ENDED',
        inputLanguage: dbSession.inputLanguage,
        translationType: dbSession.translationType as 'NONE' | 'ONE_WAY' | 'TWO_WAY',
        targetLanguage: dbSession.targetLanguage,
        languageA: dbSession.languageA,
        languageB: dbSession.languageB,
        contextTerms: Array.isArray(dbSession.contextTerms)
          ? dbSession.contextTerms as string[]
          : [],
        sessionContext: dbSession.sessionContext || undefined,
        sonioxGeneralContext: Array.isArray(dbSession.sonioxGeneralContext)
          ? dbSession.sonioxGeneralContext as { key: string; value: string }[]
          : undefined,
      },
    };
    res.json(response);
  } catch (error) {
    console.error('[Sessions API] Failed to get session:', error);
    res.status(500).json({ error: 'Failed to get session' });
  }
});

/**
 * POST /api/sessions/:id/end - End a session
 */
sessionsRouter.post('/:id/end', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await sessionManager.endSession(id);
    res.json({ success: true });
  } catch (error) {
    console.error('[Sessions API] Failed to end session:', error);
    res.status(500).json({ error: 'Failed to end session' });
  }
});

/**
 * GET /api/sessions - List active sessions
 */
sessionsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const sessionIds = sessionManager.getActiveSessions();
    res.json({ sessions: sessionIds });
  } catch (error) {
    console.error('[Sessions API] Failed to list sessions:', error);
    res.status(500).json({ error: 'Failed to list sessions' });
  }
});

/**
 * GET /api/sessions/:id/qr - Get QR code image
 */
sessionsRouter.get('/:id/qr', (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const qrPath = join(process.cwd(), 'qr', `${id}.png`);
    res.sendFile(qrPath);
  } catch (error) {
    console.error('[Sessions API] Failed to serve QR code:', error);
    res.status(404).json({ error: 'QR code not found' });
  }
});

