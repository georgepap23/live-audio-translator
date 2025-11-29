/**
 * Session REST API Routes
 */

import { Router, type Request, type Response } from 'express';
import { sessionManager } from '../sessions/session-manager.js';
import type { CreateSessionRequest, CreateSessionResponse, GetSessionResponse } from '../../shared/types.js';

export const sessionsRouter = Router();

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
    });

    const session = sessionManager.getSession(result.sessionId);
    if (!session) {
      res.status(500).json({ error: 'Failed to create session' });
      return;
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

