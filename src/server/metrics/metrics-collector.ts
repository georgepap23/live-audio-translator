/**
 * Lightweight Metrics Collector
 * 
 * Collects latency metrics with minimal overhead:
 * - In-memory storage only (no I/O in critical path)
 * - Stores only aggregated data (averages, min/max, counts)
 * - Summary recalculation is deferred (async, non-blocking)
 * 
 * Estimated overhead: <0.01ms per measurement
 */

import type {
  SessionMetrics,
  MetricsSummary,
  MetricsApiResponse,
  StageMetricsResponse,
} from '../../shared/metrics-types.js';
import { MetricStages } from '../../shared/metrics-types.js';

class LightweightMetricsCollector {
  private sessions: Map<string, SessionMetrics> = new Map();
  private pendingSummaryUpdates: Set<string> = new Set();
  private isProcessing = false;

  /**
   * Record a single measurement
   * 
   * CRITICAL PATH - designed for minimal overhead:
   * - Only Map lookups and simple arithmetic
   * - No I/O, no async operations
   * - Summary recalculation is deferred
   */
  recordMeasurement(sessionId: string, stage: string, latencyMs: number): void {
    // Get or create session (Map lookup: ~0.001ms)
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = this.createSession(sessionId);
      this.sessions.set(sessionId, session);
    }

    // Get or create stage metrics
    let stageMetrics = session.stages[stage];
    if (!stageMetrics) {
      stageMetrics = {
        stage,
        count: 0,
        totalMs: 0,
        minMs: Infinity,
        maxMs: 0,
      };
      session.stages[stage] = stageMetrics;
    }

    // Update metrics (simple arithmetic: ~0.0001ms each)
    stageMetrics.count++;
    stageMetrics.totalMs += latencyMs;
    stageMetrics.minMs = Math.min(stageMetrics.minMs, latencyMs);
    stageMetrics.maxMs = Math.max(stageMetrics.maxMs, latencyMs);
    stageMetrics.lastMs = latencyMs;

    // Queue async summary update (non-blocking)
    this.queueSummaryUpdate(sessionId);
  }

  /**
   * Create a new session metrics object
   */
  private createSession(sessionId: string): SessionMetrics {
    return {
      sessionId,
      startTime: Date.now(),
      stages: {},
      summary: {
        totalSamples: 0,
        avgEndToEndLatency: 0,
        avgSonioxLatency: 0,
        avgBackendLatency: 0,
        avgFrontendLatency: 0,
      },
    };
  }

  /**
   * Queue summary recalculation (async, non-blocking)
   * Uses setImmediate to defer work until after current event loop
   */
  private queueSummaryUpdate(sessionId: string): void {
    this.pendingSummaryUpdates.add(sessionId);

    if (!this.isProcessing) {
      this.isProcessing = true;
      setImmediate(() => {
        this.processSummaryUpdates();
        this.isProcessing = false;
      });
    }
  }

  /**
   * Process all pending summary updates (runs async)
   */
  private processSummaryUpdates(): void {
    for (const sessionId of this.pendingSummaryUpdates) {
      const session = this.sessions.get(sessionId);
      if (session) {
        this.recalculateSummary(session);
      }
    }
    this.pendingSummaryUpdates.clear();
  }

  /**
   * Recalculate summary for a session
   */
  private recalculateSummary(session: SessionMetrics): void {
    const soniox = session.stages[MetricStages.SONIOX_PROCESSING];
    const tokenBatchInterval = session.stages['token_batch_interval']; // Fallback for Soniox latency
    const backend = session.stages[MetricStages.BACKEND_PROCESSING];
    const frontend = session.stages[MetricStages.FRONTEND_PROCESSING];
    const endToEnd = session.stages[MetricStages.END_TO_END];

    // Use token_batch_interval as proxy for Soniox latency if audio_final_proc_ms not available
    // This represents the time between token batches, which includes Soniox processing
    const sonioxLatency = soniox 
      ? soniox.totalMs / soniox.count 
      : (tokenBatchInterval ? tokenBatchInterval.totalMs / tokenBatchInterval.count : 0);

    session.summary = {
      totalSamples: endToEnd?.count || backend?.count || 0,
      avgEndToEndLatency: endToEnd ? endToEnd.totalMs / endToEnd.count : 0,
      avgSonioxLatency: sonioxLatency,
      avgBackendLatency: backend ? backend.totalMs / backend.count : 0,
      avgFrontendLatency: frontend ? frontend.totalMs / frontend.count : 0,
    };
  }

  /**
   * Get metrics for a session (API response format)
   */
  getMetrics(sessionId: string): MetricsApiResponse | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    const stages: StageMetricsResponse[] = Object.values(session.stages).map(stage => ({
      stage: stage.stage,
      avgMs: stage.count > 0 ? Math.round((stage.totalMs / stage.count) * 100) / 100 : 0,
      minMs: stage.minMs === Infinity ? 0 : Math.round(stage.minMs * 100) / 100,
      maxMs: Math.round(stage.maxMs * 100) / 100,
      count: stage.count,
      currentMs: stage.lastMs ? Math.round(stage.lastMs * 100) / 100 : undefined,
    }));

    return {
      sessionId: session.sessionId,
      durationMs: (session.endTime || Date.now()) - session.startTime,
      stages,
      summary: {
        totalSamples: session.summary.totalSamples,
        avgEndToEndLatency: Math.round(session.summary.avgEndToEndLatency * 100) / 100,
        avgSonioxLatency: Math.round(session.summary.avgSonioxLatency * 100) / 100,
        avgBackendLatency: Math.round(session.summary.avgBackendLatency * 100) / 100,
        avgFrontendLatency: Math.round(session.summary.avgFrontendLatency * 100) / 100,
      },
    };
  }

  /**
   * Get raw session metrics (for internal use)
   */
  getRawMetrics(sessionId: string): SessionMetrics | null {
    return this.sessions.get(sessionId) || null;
  }

  /**
   * List all sessions with metrics
   */
  listSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Mark session as ended
   */
  endSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.endTime = Date.now();
      this.recalculateSummary(session);
    }
  }

  /**
   * Clear metrics for a session
   */
  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * Clear all metrics
   */
  clearAll(): void {
    this.sessions.clear();
  }

  /**
   * Get comparison between two sessions
   */
  compare(sessionId1: string, sessionId2: string): {
    session1: MetricsApiResponse | null;
    session2: MetricsApiResponse | null;
    comparison: Record<string, { diff: number; percentChange: number }>;
  } | null {
    const m1 = this.getMetrics(sessionId1);
    const m2 = this.getMetrics(sessionId2);

    if (!m1 || !m2) return null;

    const comparison: Record<string, { diff: number; percentChange: number }> = {};

    // Compare summaries
    const fields: (keyof MetricsSummary)[] = [
      'avgEndToEndLatency',
      'avgSonioxLatency',
      'avgBackendLatency',
      'avgFrontendLatency',
    ];

    for (const field of fields) {
      const v1 = m1.summary[field] as number;
      const v2 = m2.summary[field] as number;
      const diff = v2 - v1;
      const percentChange = v1 > 0 ? ((diff / v1) * 100) : 0;
      comparison[field] = {
        diff: Math.round(diff * 100) / 100,
        percentChange: Math.round(percentChange * 100) / 100,
      };
    }

    return { session1: m1, session2: m2, comparison };
  }
}

// Export singleton instance
export const metricsCollector = new LightweightMetricsCollector();

// Re-export for convenience
export { MetricStages };

