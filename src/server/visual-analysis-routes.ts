import type { ViteDevServer } from 'vite';
import { safeEvidenceValue, safeVisualAgentError } from './pi-visual-agent';
import { readBody, send } from './route-support';
import { VisualAnalysisActiveRunError, VisualAnalysisUnsafeImagePathError } from './visual-analysis-store';
import {
  validateCreateVisualAnalysisRunInput,
  VisualAnalysisServiceError,
  type VisualAnalysisRunService,
} from './visual-analysis-service';

export type VisualAnalysisRoutesDependencies = {
  service: Pick<VisualAnalysisRunService, 'createRun' | 'getRunSnapshot' | 'cancelRun' | 'readImage'>;
  now?: () => number;
};

export function registerVisualAnalysisRoutes(server: ViteDevServer, deps: VisualAnalysisRoutesDependencies): void {
  const now = deps.now ?? Date.now;

  server.middlewares.use('/api/visual-analysis/runs', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    try {
      const body = await readBody(req);
      let parsed: unknown;
      try {
        parsed = body ? JSON.parse(body) : {};
      } catch {
        return send(res, 400, { error: 'Request body must be valid JSON' });
      }
      const input = validateCreateVisualAnalysisRunInput(parsed, now());
      const snapshot = await deps.service.createRun(input);
      return send(res, 202, safeEvidenceValue({ runId: snapshot.run.id, ...snapshot }));
    } catch (error) {
      return sendVisualAnalysisError(res, error);
    }
  });

  server.middlewares.use('/api/visual-analysis/run', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const id = new URL(req.url ?? '', 'http://local').searchParams.get('id') ?? '';
    if (!id.trim()) return send(res, 400, { error: 'id is required' });
    try {
      const snapshot = await deps.service.getRunSnapshot(id);
      if (!snapshot) return send(res, 404, { error: 'Visual-analysis run not found' });
      return send(res, 200, safeEvidenceValue(snapshot));
    } catch (error) {
      return sendVisualAnalysisError(res, error);
    }
  });

  server.middlewares.use('/api/visual-analysis/cancel', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    try {
      const body = await readBody(req);
      let parsed: unknown;
      try {
        parsed = body ? JSON.parse(body) : {};
      } catch {
        return send(res, 400, { error: 'Request body must be valid JSON' });
      }
      const runId = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).runId
        : undefined;
      if (typeof runId !== 'string' || !runId.trim()) return send(res, 400, { error: 'runId is required' });
      const snapshot = await deps.service.cancelRun(runId);
      if (!snapshot) return send(res, 404, { error: 'Visual-analysis run not found' });
      return send(res, 200, safeEvidenceValue({ ok: true, ...snapshot }));
    } catch (error) {
      return sendVisualAnalysisError(res, error);
    }
  });

  server.middlewares.use('/api/visual-analysis/image', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const id = new URL(req.url ?? '', 'http://local').searchParams.get('id') ?? '';
    if (!id.trim()) return send(res, 400, { error: 'id is required' });
    try {
      const image = await deps.service.readImage(id);
      if (!image) return send(res, 404, { error: 'Visual-analysis image not found' });
      res.statusCode = 200;
      res.setHeader('content-type', 'image/png');
      res.setHeader('content-length', String(image.png.length));
      res.setHeader('cache-control', 'private, max-age=31536000, immutable');
      res.end(image.png);
      return;
    } catch (error) {
      if (error instanceof VisualAnalysisUnsafeImagePathError) {
        return send(res, 404, { error: 'Visual-analysis image not found' });
      }
      return sendVisualAnalysisError(res, error);
    }
  });
}

function sendVisualAnalysisError(res: Parameters<typeof send>[0], error: unknown): void {
  if (error instanceof VisualAnalysisActiveRunError) return send(res, 409, { error: error.message });
  if (error instanceof VisualAnalysisServiceError) {
    if (error.code === 'active_run_conflict') return send(res, 409, { error: error.message });
    if (error.code === 'not_found') return send(res, 404, { error: error.message });
    if (['invalid_input', 'model_config'].includes(error.code)) return send(res, 400, { error: safeVisualAgentError(error) });
    if (error.code === 'closed') return send(res, 503, { error: error.message });
  }
  if (error instanceof Error && 'code' in error && error.code === 'active_run_conflict') {
    return send(res, 409, { error: safeVisualAgentError(error) });
  }
  return send(res, 500, { error: 'Visual-analysis request failed' });
}
