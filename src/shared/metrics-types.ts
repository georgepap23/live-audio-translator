/**
 * Lightweight Metrics Types
 * 
 * These types support a minimal-overhead metrics collection system
 * that stores only aggregated data (averages, min/max, counts)
 * rather than raw timestamps.
 */

// ============================================================================
// Stage Metrics (per measurement point)
// ============================================================================

export interface StageMetrics {
  stage: string;              // e.g., "soniox_processing", "backend_broadcast"
  count: number;              // Number of samples
  totalMs: number;            // Cumulative time (for average calculation)
  minMs: number;              // Minimum observed
  maxMs: number;              // Maximum observed
  lastMs?: number;            // Most recent measurement (optional, for "current" display)
}

// ============================================================================
// Session Metrics (aggregated per session)
// ============================================================================

export interface SessionMetrics {
  sessionId: string;
  startTime: number;          // When session started
  endTime?: number;           // When session ended (if ended)
  
  // Aggregated metrics per stage (no raw timestamps!)
  stages: Record<string, StageMetrics>;
  
  // Summary (calculated periodically, not per-sample)
  summary: MetricsSummary;
}

export interface MetricsSummary {
  totalSamples: number;
  avgEndToEndLatency: number;
  avgSonioxLatency: number;
  avgBackendLatency: number;
  avgFrontendLatency: number;
}

// ============================================================================
// API Response Types
// ============================================================================

export interface MetricsApiResponse {
  sessionId: string;
  durationMs: number;
  stages: StageMetricsResponse[];
  summary: MetricsSummary;
}

export interface StageMetricsResponse {
  stage: string;
  avgMs: number;
  minMs: number;
  maxMs: number;
  count: number;
  currentMs?: number;         // Most recent measurement
}

// ============================================================================
// Stage Names (constants for consistency)
// ============================================================================

export const MetricStages = {
  // Backend stages
  SONIOX_PROCESSING: 'soniox_processing',
  BACKEND_PROCESSING: 'backend_processing',
  BACKEND_BROADCAST: 'backend_broadcast',
  
  // Frontend stages
  FRONTEND_PROCESSING: 'frontend_processing',
  FRONTEND_RENDER: 'frontend_render',
  
  // End-to-end
  END_TO_END: 'end_to_end',
} as const;

export type MetricStage = typeof MetricStages[keyof typeof MetricStages];

