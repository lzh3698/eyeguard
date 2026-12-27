export interface VisionRuntimeProviderState {
  provider: string;
  model: string;
  modelVersion?: string;
  role: 'primary' | 'fallback';
  health: 'ok' | 'failed' | 'skipped';
  circuit: 'closed' | 'open' | 'half_open';
  status: 'ok' | 'error';
  cached: boolean;
  attempts: number;
  error?: string;
}

export interface VisionRuntimeReport {
  promptVersion: string;
  promptHash: string;
  healthCheck: boolean;
  fallbackConfigured: boolean;
  providers: VisionRuntimeProviderState[];
}