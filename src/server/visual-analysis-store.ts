import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { HeatRow } from '../domain/market-heat';
import type { MarketDataSource } from '../domain/scan-scope';
import type {
  VisualAnalysisHeatLimit,
  VisualAnalysisItemStatus,
  VisualAnalysisObservationItem,
  VisualAnalysisRunStatus,
  VisualAnalysisTimeframe,
  VisualBaselineAssetId,
  VisualMarketAnalysisResult,
  VisualObservationOrigin,
} from '../domain/visual-analysis';
import { safeEvidenceValue, safeVisualAgentError, type VisualAgentAssistantMessage, type VisualAgentModelIdentity, type VisualAgentUsage } from './pi-visual-agent';
import type { RenderedVisualChart } from './visual-chart-renderer';
import { visualPngDimensions } from './visual-chart-renderer';
import { resolveDataPath } from './data-root';

export type VisualAnalysisRunRecord = {
  id: string;
  source: MarketDataSource;
  anchor: number;
  heatLimit: VisualAnalysisHeatLimit;
  observationPool: VisualAnalysisObservationItem[];
  status: VisualAnalysisRunStatus;
  model?: VisualAgentModelIdentity;
  promptVersion?: string;
  rendererVersions: string[];
  usage?: VisualAgentUsage;
  error?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
};

export type VisualAnalysisItemRecord = {
  id: string;
  runId: string;
  position: number;
  key: string;
  asset: VisualBaselineAssetId | null;
  source: MarketDataSource;
  instrument: string | null;
  origins: VisualObservationOrigin[];
  status: VisualAnalysisItemStatus;
  heatRow?: HeatRow;
  unavailableReason?: string;
  analysis?: VisualMarketAnalysisResult;
  viewsUsed: string[];
  rawText: VisualAgentAssistantMessage[];
  endPayload?: unknown;
  model?: VisualAgentModelIdentity;
  promptVersion?: string;
  usage?: VisualAgentUsage;
  errorCode?: string;
  error?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
};

export type VisualAnalysisViewRecord = {
  id: string;
  runId: string;
  itemId: string;
  source: MarketDataSource;
  instrument: string;
  timeframe: VisualAnalysisTimeframe;
  requestedBars: number;
  actualBars: number;
  analysisAnchor: number;
  firstTimestamp: number;
  lastTimestamp: number;
  warning?: 'insufficient_history';
  /** Controlled path relative to imageRoot; never an absolute server path. */
  imagePath: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  rendererVersion: string;
  createdAt: string;
};

export type VisualAnalysisEventRecord = {
  id: number;
  runId: string;
  itemId?: string;
  type: string;
  payload: unknown;
  createdAt: string;
};

export class VisualAnalysisActiveRunError extends Error {
  readonly code = 'active_run_conflict';

  constructor() {
    super('A visual-analysis run is already active');
    this.name = 'VisualAnalysisActiveRunError';
  }
}

export class VisualAnalysisUnsafeImagePathError extends Error {
  readonly code = 'unsafe_image_path';

  constructor() {
    super('The persisted visual-analysis image path is outside its controlled directory');
    this.name = 'VisualAnalysisUnsafeImagePathError';
  }
}

type CreateRunInput = {
  id: string;
  source: MarketDataSource;
  anchor: number;
  heatLimit: VisualAnalysisHeatLimit;
  items: VisualAnalysisObservationItem[];
  model?: VisualAgentModelIdentity;
  promptVersion?: string;
};

type RunPatch = Partial<Pick<VisualAnalysisRunRecord,
  'status' | 'model' | 'promptVersion' | 'rendererVersions' | 'usage' | 'error' | 'startedAt' | 'finishedAt'
>>;

type ItemPatch = Partial<Pick<VisualAnalysisItemRecord,
  'status' | 'analysis' | 'viewsUsed' | 'rawText' | 'endPayload' | 'model' | 'promptVersion' | 'usage'
  | 'errorCode' | 'error' | 'startedAt' | 'finishedAt'
>>;

type RunRow = {
  id: string;
  source: MarketDataSource;
  anchor: number;
  heat_limit: VisualAnalysisHeatLimit;
  observation_pool_json: string;
  status: VisualAnalysisRunStatus;
  model_json: string | null;
  prompt_version: string | null;
  renderer_versions_json: string;
  usage_json: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};

type ItemRow = {
  id: string;
  run_id: string;
  position: number;
  item_key: string;
  asset: VisualBaselineAssetId | null;
  source: MarketDataSource;
  instrument: string | null;
  origins_json: string;
  status: VisualAnalysisItemStatus;
  heat_row_json: string | null;
  unavailable_reason: string | null;
  analysis_json: string | null;
  views_used_json: string;
  raw_text_json: string;
  end_payload_json: string | null;
  model_json: string | null;
  prompt_version: string | null;
  usage_json: string | null;
  error_code: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};

type ViewRow = {
  id: string;
  run_id: string;
  item_id: string;
  source: MarketDataSource;
  instrument: string;
  timeframe: VisualAnalysisTimeframe;
  requested_bars: number;
  actual_bars: number;
  analysis_anchor: number;
  first_timestamp: number;
  last_timestamp: number;
  warning: 'insufficient_history' | null;
  image_path: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  renderer_version: string;
  created_at: string;
};

type EventRow = {
  id: number;
  run_id: string;
  item_id: string | null;
  event_type: string;
  payload_json: string;
  created_at: string;
};

/** Independent visual-analysis persistence. Existing review tables are never altered. */
export class VisualAnalysisStore {
  private readonly db: Database.Database;
  private readonly imageRoot: string;
  private closed = false;

  constructor(filename = resolveDataPath('review.sqlite'), options: { imageRoot?: string } = {}) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.imageRoot = path.resolve(options.imageRoot ?? resolveDataPath('visual-analysis'));
    fs.mkdirSync(this.imageRoot, { recursive: true });
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      create table if not exists visual_analysis_runs (
        id text primary key,
        source text not null,
        anchor integer not null,
        heat_limit integer not null,
        observation_pool_json text not null,
        status text not null,
        model_json text,
        prompt_version text,
        renderer_versions_json text not null default '[]',
        usage_json text,
        error text,
        created_at text not null,
        started_at text,
        finished_at text,
        updated_at text not null
      );
      create unique index if not exists visual_analysis_single_active
        on visual_analysis_runs((1)) where status in ('queued', 'running');

      create table if not exists visual_analysis_items (
        id text primary key,
        run_id text not null references visual_analysis_runs(id) on delete cascade,
        position integer not null,
        item_key text not null,
        asset text,
        source text not null,
        instrument text,
        origins_json text not null,
        status text not null,
        heat_row_json text,
        unavailable_reason text,
        analysis_json text,
        views_used_json text not null default '[]',
        raw_text_json text not null default '[]',
        end_payload_json text,
        model_json text,
        prompt_version text,
        usage_json text,
        error_code text,
        error text,
        created_at text not null,
        started_at text,
        finished_at text,
        updated_at text not null,
        unique(run_id, position)
      );
      create index if not exists visual_analysis_items_run on visual_analysis_items(run_id, position);

      create table if not exists visual_analysis_views (
        id text primary key,
        run_id text not null references visual_analysis_runs(id) on delete cascade,
        item_id text not null references visual_analysis_items(id) on delete cascade,
        source text not null,
        instrument text not null,
        timeframe text not null,
        requested_bars integer not null,
        actual_bars integer not null,
        analysis_anchor integer not null,
        first_timestamp integer not null,
        last_timestamp integer not null,
        warning text,
        image_path text not null,
        sha256 text not null,
        bytes integer not null,
        width integer not null,
        height integer not null,
        renderer_version text not null,
        created_at text not null,
        unique(run_id, item_id, timeframe, requested_bars, analysis_anchor)
      );
      create index if not exists visual_analysis_views_run on visual_analysis_views(run_id, item_id);

      create table if not exists visual_analysis_events (
        id integer primary key autoincrement,
        run_id text not null references visual_analysis_runs(id) on delete cascade,
        item_id text references visual_analysis_items(id) on delete cascade,
        event_type text not null,
        payload_json text not null,
        created_at text not null
      );
      create index if not exists visual_analysis_events_run on visual_analysis_events(run_id, id);
    `);
  }

  createRun(input: CreateRunInput): VisualAnalysisRunRecord {
    const timestamp = new Date().toISOString();
    const create = this.db.transaction(() => {
      const active = this.db.prepare("select id from visual_analysis_runs where status in ('queued', 'running') limit 1").get();
      if (active) throw new VisualAnalysisActiveRunError();
      this.db.prepare(`
        insert into visual_analysis_runs (
          id, source, anchor, heat_limit, observation_pool_json, status, model_json,
          prompt_version, renderer_versions_json, created_at, updated_at
        ) values (?, ?, ?, ?, ?, 'queued', ?, ?, '[]', ?, ?)
      `).run(
        input.id,
        input.source,
        input.anchor,
        input.heatLimit,
        JSON.stringify(storedValue(input.items)),
        input.model ? JSON.stringify(storedValue(input.model)) : null,
        input.promptVersion ?? null,
        timestamp,
        timestamp,
      );
      const insertItem = this.db.prepare(`
        insert into visual_analysis_items (
          id, run_id, position, item_key, asset, source, instrument, origins_json,
          status, heat_row_json, unavailable_reason, views_used_json, raw_text_json,
          created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)
      `);
      input.items.forEach((item, position) => {
        insertItem.run(
          randomUUID(), input.id, position, item.key, item.asset, item.source, item.instrument,
          JSON.stringify(item.origins), item.status,
          item.heatRow ? JSON.stringify(storedValue(item.heatRow)) : null,
          item.unavailableReason ? safeVisualAgentError(item.unavailableReason) : null,
          timestamp, timestamp,
        );
      });
      // The initial audit event is atomic with the queued row. If either insert
      // fails, no orphaned active row can block every later run.
      this.appendEvent({
        runId: input.id,
        type: 'run_created',
        payload: { source: input.source, anchor: input.anchor, heatLimit: input.heatLimit, itemCount: input.items.length },
      });
    });
    try {
      create();
    } catch (error) {
      if (error instanceof VisualAnalysisActiveRunError) throw error;
      if (error instanceof Error && 'code' in error
        && String(error.code).startsWith('SQLITE_CONSTRAINT')
        && /UNIQUE constraint failed/i.test(error.message)) {
        throw new VisualAnalysisActiveRunError();
      }
      throw error;
    }
    return this.getRun(input.id)!;
  }

  getActiveRun(): VisualAnalysisRunRecord | null {
    const row = this.db.prepare("select * from visual_analysis_runs where status in ('queued', 'running') order by created_at limit 1").get() as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  getRun(id: string): VisualAnalysisRunRecord | null {
    const row = this.db.prepare('select * from visual_analysis_runs where id = ?').get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  listItems(runId: string): VisualAnalysisItemRecord[] {
    const rows = this.db.prepare('select * from visual_analysis_items where run_id = ? order by position').all(runId) as ItemRow[];
    return rows.map(toItem);
  }

  getItem(id: string): VisualAnalysisItemRecord | null {
    const row = this.db.prepare('select * from visual_analysis_items where id = ?').get(id) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  updateRun(id: string, patch: RunPatch): void {
    const values: Record<string, unknown> = { id, updatedAt: new Date().toISOString() };
    const assignments: string[] = [];
    const add = (column: string, key: string, value: unknown) => {
      assignments.push(`${column} = @${key}`);
      values[key] = value;
    };
    if (patch.status !== undefined) add('status', 'status', patch.status);
    if (patch.model !== undefined) add('model_json', 'modelJson', JSON.stringify(storedValue(patch.model)));
    if (patch.promptVersion !== undefined) add('prompt_version', 'promptVersion', patch.promptVersion);
    if (patch.rendererVersions !== undefined) add('renderer_versions_json', 'rendererVersions', JSON.stringify([...new Set(patch.rendererVersions)]));
    if (patch.usage !== undefined) add('usage_json', 'usageJson', JSON.stringify(storedValue(patch.usage)));
    if (patch.error !== undefined) add('error', 'error', safeVisualAgentError(patch.error));
    if (patch.startedAt !== undefined) add('started_at', 'startedAt', patch.startedAt);
    if (patch.finishedAt !== undefined) add('finished_at', 'finishedAt', patch.finishedAt);
    if (assignments.length === 0) return;
    this.db.prepare(`update visual_analysis_runs set ${assignments.join(', ')}, updated_at = @updatedAt where id = @id`).run(values);
  }

  updateItem(id: string, patch: ItemPatch): void {
    const values: Record<string, unknown> = { id, updatedAt: new Date().toISOString() };
    const assignments: string[] = [];
    const add = (column: string, key: string, value: unknown) => {
      assignments.push(`${column} = @${key}`);
      values[key] = value;
    };
    if (patch.status !== undefined) add('status', 'status', patch.status);
    if (patch.analysis !== undefined) add('analysis_json', 'analysisJson', JSON.stringify(storedValue(patch.analysis)));
    if (patch.viewsUsed !== undefined) add('views_used_json', 'viewsUsed', JSON.stringify([...patch.viewsUsed]));
    if (patch.rawText !== undefined) add('raw_text_json', 'rawText', JSON.stringify(storedValue(patch.rawText)));
    if (patch.endPayload !== undefined) add('end_payload_json', 'endPayload', JSON.stringify(storedValue(patch.endPayload)));
    if (patch.model !== undefined) add('model_json', 'modelJson', JSON.stringify(storedValue(patch.model)));
    if (patch.promptVersion !== undefined) add('prompt_version', 'promptVersion', patch.promptVersion);
    if (patch.usage !== undefined) add('usage_json', 'usageJson', JSON.stringify(storedValue(patch.usage)));
    if (patch.errorCode !== undefined) add('error_code', 'errorCode', safeVisualAgentError(patch.errorCode));
    if (patch.error !== undefined) add('error', 'error', safeVisualAgentError(patch.error));
    if (patch.startedAt !== undefined) add('started_at', 'startedAt', patch.startedAt);
    if (patch.finishedAt !== undefined) add('finished_at', 'finishedAt', patch.finishedAt);
    if (assignments.length === 0) return;
    this.db.prepare(`update visual_analysis_items set ${assignments.join(', ')}, updated_at = @updatedAt where id = @id`).run(values);
  }

  appendEvent(input: { runId: string; itemId?: string; type: string; payload?: unknown }): void {
    this.db.prepare(`
      insert into visual_analysis_events (run_id, item_id, event_type, payload_json, created_at)
      values (?, ?, ?, ?, ?)
    `).run(
      input.runId,
      input.itemId ?? null,
      input.type,
      JSON.stringify(storedValue(input.payload ?? {})),
      new Date().toISOString(),
    );
  }

  listEvents(runId: string): VisualAnalysisEventRecord[] {
    const rows = this.db.prepare('select * from visual_analysis_events where run_id = ? order by id').all(runId) as EventRow[];
    return rows.map((row) => ({
      id: row.id,
      runId: row.run_id,
      itemId: row.item_id ?? undefined,
      type: row.event_type,
      payload: JSON.parse(row.payload_json) as unknown,
      createdAt: row.created_at,
    }));
  }

  findView(input: {
    runId: string;
    itemId: string;
    timeframe: VisualAnalysisTimeframe;
    bars: number;
    anchor: number;
  }): VisualAnalysisViewRecord | null {
    const row = this.db.prepare(`
      select * from visual_analysis_views
      where run_id = ? and item_id = ? and timeframe = ? and requested_bars = ? and analysis_anchor = ?
    `).get(input.runId, input.itemId, input.timeframe, input.bars, input.anchor) as ViewRow | undefined;
    return row ? toView(row) : null;
  }

  listViews(runId: string, itemId?: string): VisualAnalysisViewRecord[] {
    const rows = itemId
      ? this.db.prepare('select * from visual_analysis_views where run_id = ? and item_id = ? order by created_at, id').all(runId, itemId)
      : this.db.prepare('select * from visual_analysis_views where run_id = ? order by created_at, id').all(runId);
    return (rows as ViewRow[]).map(toView);
  }

  /** Write the PNG first, then its database row. Neither is visible to the Runner before both succeed. */
  persistView(input: { runId: string; itemId: string; viewId: string; chart: RenderedVisualChart }): VisualAnalysisViewRecord {
    for (const id of [input.runId, input.itemId, input.viewId]) assertSafePathId(id);
    const metadata = input.chart.metadata;
    if (metadata.viewId !== input.viewId) throw new Error('Visual chart viewId does not match its persistence owner');
    const dimensions = visualPngDimensions(input.chart.png);
    if (dimensions.width !== input.chart.width || dimensions.height !== input.chart.height) {
      throw new Error('Visual chart dimensions do not match the PNG header');
    }
    const relativePath = `${input.runId}/${input.viewId}.png`;
    const absolutePath = this.resolveControlledPath(relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    const temporaryPath = `${absolutePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, input.chart.png, { flag: 'wx' });
      fs.renameSync(temporaryPath, absolutePath);
      this.db.prepare(`
        insert into visual_analysis_views (
          id, run_id, item_id, source, instrument, timeframe, requested_bars, actual_bars,
          analysis_anchor, first_timestamp, last_timestamp, warning, image_path, sha256,
          bytes, width, height, renderer_version, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.viewId, input.runId, input.itemId, metadata.source, metadata.instrument, metadata.timeframe,
        metadata.requestedBars, metadata.actualBars, metadata.analysisAnchor, metadata.firstTimestamp,
        metadata.lastTimestamp, metadata.warning ?? null, relativePath, input.chart.sha256,
        input.chart.png.length, input.chart.width, input.chart.height, input.chart.rendererVersion,
        new Date().toISOString(),
      );
    } catch (error) {
      fs.rmSync(temporaryPath, { force: true });
      // If insertion failed after the rename, only remove a file with no row.
      const persisted = this.db.prepare('select id from visual_analysis_views where id = ?').get(input.viewId);
      if (!persisted) fs.rmSync(absolutePath, { force: true });
      throw error;
    }
    return this.listViews(input.runId, input.itemId).find((view) => view.id === input.viewId)!;
  }

  readViewImage(viewId: string): { view: VisualAnalysisViewRecord; png: Buffer } | null {
    const row = this.db.prepare('select * from visual_analysis_views where id = ?').get(viewId) as ViewRow | undefined;
    if (!row) return null;
    const view = toView(row);
    const absolutePath = this.resolveControlledPath(view.imagePath);
    return { view, png: fs.readFileSync(absolutePath) };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private resolveControlledPath(relativePath: string): string {
    if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes('\0')) {
      throw new VisualAnalysisUnsafeImagePathError();
    }
    const resolved = path.resolve(this.imageRoot, relativePath);
    const relative = path.relative(this.imageRoot, resolved);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new VisualAnalysisUnsafeImagePathError();
    }
    return resolved;
  }
}

function storedValue<T>(value: T): T {
  return safeEvidenceValue(value) as T;
}

function assertSafePathId(value: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new VisualAnalysisUnsafeImagePathError();
}

function parseJson<T>(value: string | null, fallback: T): T {
  return value === null ? fallback : JSON.parse(value) as T;
}

function toRun(row: RunRow): VisualAnalysisRunRecord {
  return {
    id: row.id,
    source: row.source,
    anchor: row.anchor,
    heatLimit: row.heat_limit,
    observationPool: parseJson(row.observation_pool_json, []),
    status: row.status,
    model: parseJson(row.model_json, undefined),
    promptVersion: row.prompt_version ?? undefined,
    rendererVersions: parseJson(row.renderer_versions_json, []),
    usage: parseJson(row.usage_json, undefined),
    error: row.error ?? undefined,
    createdAt: row.created_at,
    startedAt: row.started_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
    updatedAt: row.updated_at,
  };
}

function toItem(row: ItemRow): VisualAnalysisItemRecord {
  return {
    id: row.id,
    runId: row.run_id,
    position: row.position,
    key: row.item_key,
    asset: row.asset,
    source: row.source,
    instrument: row.instrument,
    origins: parseJson(row.origins_json, []),
    status: row.status,
    heatRow: parseJson(row.heat_row_json, undefined),
    unavailableReason: row.unavailable_reason ?? undefined,
    analysis: parseJson(row.analysis_json, undefined),
    viewsUsed: parseJson(row.views_used_json, []),
    rawText: parseJson(row.raw_text_json, []),
    endPayload: parseJson(row.end_payload_json, undefined),
    model: parseJson(row.model_json, undefined),
    promptVersion: row.prompt_version ?? undefined,
    usage: parseJson(row.usage_json, undefined),
    errorCode: row.error_code ?? undefined,
    error: row.error ?? undefined,
    createdAt: row.created_at,
    startedAt: row.started_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
    updatedAt: row.updated_at,
  };
}

function toView(row: ViewRow): VisualAnalysisViewRecord {
  return {
    id: row.id,
    runId: row.run_id,
    itemId: row.item_id,
    source: row.source,
    instrument: row.instrument,
    timeframe: row.timeframe,
    requestedBars: row.requested_bars,
    actualBars: row.actual_bars,
    analysisAnchor: row.analysis_anchor,
    firstTimestamp: row.first_timestamp,
    lastTimestamp: row.last_timestamp,
    warning: row.warning ?? undefined,
    imagePath: row.image_path,
    sha256: row.sha256,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    rendererVersion: row.renderer_version,
    createdAt: row.created_at,
  };
}
