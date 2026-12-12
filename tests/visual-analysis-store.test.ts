import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildVisualAnalysisObservationPool } from '../src/domain/visual-analysis';
import { visualBaselineMappings } from '../src/server/visual-analysis-config';
import {
  VisualAnalysisActiveRunError,
  VisualAnalysisStore,
  VisualAnalysisUnsafeImagePathError,
} from '../src/server/visual-analysis-store';
import type { RenderedVisualChart } from '../src/server/visual-chart-renderer';

const anchor = Date.UTC(2026, 5, 15, 12, 5);

function fakeChart(viewId: string, timeframe: '1D' | '4H' | '1H' | '15m' = '15m', bars = 17): RenderedVisualChart {
  const png = Buffer.alloc(64, 7);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(768, 20);
  return {
    png,
    sha256: createHash('sha256').update(png).digest('hex'),
    width: 1200,
    height: 768,
    rendererVersion: 'fake-renderer-v1',
    metadata: {
      viewId,
      source: 'okx',
      instrument: 'BTC-USDT-SWAP',
      timeframe,
      requestedBars: bars,
      actualBars: Math.min(7, bars),
      analysisAnchor: anchor,
      firstTimestamp: anchor - 8 * 15 * 60_000,
      lastTimestamp: anchor - 15 * 60_000,
      rendererVersion: 'fake-renderer-v1',
    },
  };
}

function observationItems() {
  return buildVisualAnalysisObservationPool({
    source: 'okx', anchor, heatLimit: 5, heatRows: [], baselineMappings: visualBaselineMappings('okx'),
  });
}

describe('VisualAnalysisStore', () => {
  let directory: string;
  let databasePath: string;
  let imageRoot: string;
  let store: VisualAnalysisStore;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-analysis-store-'));
    databasePath = path.join(directory, 'review.sqlite');
    imageRoot = path.join(directory, 'visual-analysis');
    store = new VisualAnalysisStore(databasePath, { imageRoot });
  });

  afterEach(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('uses WAL and independent tables without modifying an existing business table', () => {
    store.close();
    const seed = new Database(databasePath);
    seed.exec('create table existing_business_rows (id text primary key, value text)');
    seed.prepare('insert into existing_business_rows values (?, ?)').run('keep', 'unchanged');
    seed.close();
    store = new VisualAnalysisStore(databasePath, { imageRoot });

    const db = new Database(databasePath, { readonly: true });
    const tables = (db.prepare("select name from sqlite_master where type='table'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(tables).toEqual(expect.arrayContaining([
      'existing_business_rows', 'visual_analysis_runs', 'visual_analysis_items', 'visual_analysis_views', 'visual_analysis_events',
    ]));
    expect(db.prepare('select * from existing_business_rows').get()).toEqual({ id: 'keep', value: 'unchanged' });
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('round-trips the frozen pool, result, raw evidence, usage and PNG metadata with only a relative image path', () => {
    const run = store.createRun({ id: 'run-one', source: 'okx', anchor, heatLimit: 5, items: observationItems(), promptVersion: 'prompt-v1' });
    const item = store.listItems(run.id)[0];
    const chart = fakeChart('view-one');
    const view = store.persistView({ runId: run.id, itemId: item.id, viewId: 'view-one', chart });

    expect(view.imagePath).toBe('run-one/view-one.png');
    expect(path.isAbsolute(view.imagePath)).toBe(false);
    expect(fs.existsSync(path.join(imageRoot, 'run-one', 'view-one.png'))).toBe(true);
    expect(store.findView({ runId: run.id, itemId: item.id, timeframe: '15m', bars: 17, anchor })?.id).toBe('view-one');
    expect(store.readViewImage('view-one')?.png.equals(chart.png)).toBe(true);

    store.updateItem(item.id, {
      status: 'completed',
      analysis: { summary: 'summary', timeframeResults: [] },
      viewsUsed: [view.id],
      rawText: [{ provider: 'p', model: 'm', text: 'raw model text', textBlocks: ['raw model text'], stopReason: 'stop', usage: {
        input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      } }],
      usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      endPayload: { saved: true },
    });
    store.appendEvent({ runId: run.id, itemId: item.id, type: 'tool', payload: { sequence: 1, viewId: view.id } });
    store.updateRun(run.id, { status: 'partial', rendererVersions: [view.rendererVersion], finishedAt: new Date().toISOString() });

    const persisted = store.listItems(run.id)[0];
    expect(persisted.rawText[0].text).toBe('raw model text');
    expect(persisted.usage?.totalTokens).toBe(5);
    expect(persisted.viewsUsed).toEqual([view.id]);
    expect(store.getRun(run.id)?.observationPool).toHaveLength(3);
    expect(store.getRun(run.id)?.rendererVersions).toEqual(['fake-renderer-v1']);
    expect(store.listEvents(run.id).find((event) => event.type === 'tool')?.payload).toEqual({ sequence: 1, viewId: view.id });
    expect(store.listEvents(run.id).find((event) => event.type === 'run_created')?.payload).toMatchObject({ itemCount: 3 });
  });

  it('enforces one queued/running run across Store callers and releases the slot at a terminal state', () => {
    store.createRun({ id: 'run-one', source: 'okx', anchor, heatLimit: 5, items: observationItems() });
    expect(() => store.createRun({ id: 'run-two', source: 'okx', anchor, heatLimit: 5, items: observationItems() })).toThrow(VisualAnalysisActiveRunError);
    store.updateRun('run-one', { status: 'failed' });
    expect(store.createRun({ id: 'run-two', source: 'okx', anchor, heatLimit: 5, items: observationItems() }).status).toBe('queued');
  });

  it('rolls back the queued row when its initial audit event cannot be committed', () => {
    const trigger = new Database(databasePath);
    trigger.exec(`
      create trigger reject_visual_run_created
      before insert on visual_analysis_events
      when new.event_type = 'run_created'
      begin select raise(ABORT, 'reject run_created'); end;
    `);
    trigger.close();

    expect(() => store.createRun({ id: 'run-one', source: 'okx', anchor, heatLimit: 5, items: observationItems() }))
      .toThrow('reject run_created');
    expect(store.getRun('run-one')).toBeNull();
    expect(store.getActiveRun()).toBeNull();

    const cleanup = new Database(databasePath);
    cleanup.exec('drop trigger reject_visual_run_created');
    cleanup.close();
    expect(store.createRun({ id: 'run-two', source: 'okx', anchor, heatLimit: 5, items: observationItems() }).status).toBe('queued');
  });

  it('redacts credentials from events, raw text, end payloads and errors', () => {
    const secret = 'do-not-persist-this-value';
    store.createRun({ id: 'run-one', source: 'okx', anchor, heatLimit: 5, items: observationItems() });
    const item = store.listItems('run-one')[0];
    store.appendEvent({ runId: 'run-one', itemId: item.id, type: 'secret-test', payload: {
      apiKey: secret, auth: secret, token: secret, nested: `Authorization: Bearer ${secret}`, public: 'BTC', totalTokens: 12,
    } });
    store.updateItem(item.id, {
      error: `request failed with api_key=${secret}`,
      rawText: [{ provider: 'p', model: 'm', text: `Bearer ${secret}`, textBlocks: [`Bearer ${secret}`], stopReason: 'error', usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      } }],
      endPayload: { refresh_token: secret },
    });

    const serialized = JSON.stringify({ events: store.listEvents('run-one'), item: store.getItem(item.id) });
    expect(serialized).not.toContain(secret);
    expect(serialized).toContain('[REDACTED]');
    expect(store.listEvents('run-one').find((event) => event.type === 'secret-test')?.payload).toMatchObject({ apiKey: '[REDACTED]', auth: '[REDACTED]', token: '[REDACTED]', public: 'BTC', totalTokens: 12 });
  });

  it('rejects a tampered path that escapes the image root and returns null for unknown/path-like ids', () => {
    store.createRun({ id: 'run-one', source: 'okx', anchor, heatLimit: 5, items: observationItems() });
    const item = store.listItems('run-one')[0];
    store.persistView({ runId: 'run-one', itemId: item.id, viewId: 'view-one', chart: fakeChart('view-one') });
    const outside = path.resolve(imageRoot, '..', 'outside.png');
    fs.writeFileSync(outside, 'must not be read');
    const db = new Database(databasePath);
    db.prepare('update visual_analysis_views set image_path = ? where id = ?').run('../outside.png', 'view-one');
    db.close();

    expect(() => store.readViewImage('view-one')).toThrow(VisualAnalysisUnsafeImagePathError);
    expect(store.readViewImage('../../outside.png')).toBeNull();
  });
});
