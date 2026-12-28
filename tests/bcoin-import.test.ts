import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bcoinDirection, bcoinLeaderKey, bcoinLeaderLabel, bcoinOperationRowKey } from '../src/domain/bcoin-operation';
import { bcoinOperationToTrade, makeBcoinTradeId } from '../src/server/bcoin-import';
import type { BcoinOperationRow } from '../src/domain/bcoin-operation';

/** A real-shaped row (Bit害害 Bitget-4, 2026-12-26 平空 BTCUSDT). */
function makeRow(overrides: Partial<BcoinOperationRow> = {}): BcoinOperationRow {
  return {
    id: '2187682/BTCUSDT/2026-12-26 10:10:38',
    firstTime: 1798251038506,
    firstTimeStr: '2026-12-26 10:10',
    furture: 'BTCUSDT',
    type: '2',
    openPrice: 49959.9,
    closePrice: 49395.8,
    maxPosition: 0.1,
    maxPositionPrice: 4996,
    leveager: 30,
    margin: 167,
    fee: -5.961342,
    benifitRateCoin: 33.873168,
    minBenifit: 56.41,
    tradeAmount: '9936',
    _leaderId: '2187682',
    _exchange: 'Bitget-4',
    _userName: 'Bit害害',
    ...overrides,
  };
}

describe('bcoinOperationToTrade', () => {
  it('maps one operation row to a review trade on the row side', () => {
    const trade = bcoinOperationToTrade(makeRow(), 7);
    expect(trade).toMatchObject({
      sequence: 7,
      instrument: 'BTCUSDT',
      direction: '空',
      leverage: 30,
      margin: 167,
      entryPrice: 49959.9,
      exitPrice: 49395.8,
      // 币coin reports percent; the queue prints value×100.
      returnRate: 0.33873168,
      profit: 56.41,
      turnover: 9936,
      size: 0.1,
      maxPositionValue: 4996,
      // Fee is reported negative; the review convention keeps it positive.
      fee: 5.961342,
      holdingMinutes: 0,
      sourceNote: 'bcoin:Bit害害/Bitget-4',
    });
    // The feed has no open time: both anchors are the action time (Shanghai).
    expect(trade?.entryTime).toBe('2026-12-26T10:10:38.000+08:00');
    expect(trade?.exitTime).toBe(trade?.entryTime);
    // Review id is prefixed and content-keyed, not sequence-keyed.
    expect(trade?.id.startsWith('bc-')).toBe(true);
    expect(bcoinOperationToTrade(makeRow(), 99)?.id).toBe(trade?.id);
  });

  it('maps type 1 to the long side', () => {
    const trade = bcoinOperationToTrade(makeRow({ type: '1', furture: 'SOLUSDT' }), 1);
    expect(trade?.direction).toBe('多');
  });

  it('skips rows that cannot be mapped', () => {
    expect(bcoinOperationToTrade(null, 1)).toBeNull();
    expect(bcoinOperationToTrade('nope', 1)).toBeNull();
    expect(bcoinOperationToTrade(makeRow({ type: '3' }), 1)).toBeNull();
    expect(bcoinOperationToTrade(makeRow({ openPrice: undefined }), 1)).toBeNull();
    expect(bcoinOperationToTrade(makeRow({ minBenifit: undefined }), 1)).toBeNull();
    expect(bcoinOperationToTrade(makeRow({ firstTime: 'soon' as unknown as number }), 1)).toBeNull();
    expect(bcoinOperationToTrade(makeRow({ furture: '' }), 1)).toBeNull();
  });

  it('falls back to the leader id when the fetcher annotations are missing', () => {
    const trade = bcoinOperationToTrade(makeRow({ _userName: undefined, _exchange: undefined, _leaderId: '2095063' }), 1);
    expect(trade?.sourceNote).toBe('bcoin:2095063/未知账户');
  });
});

describe('bcoin domain helpers', () => {
  it('derives the trade id from the stable row key', () => {
    const row = makeRow();
    expect(makeBcoinTradeId(row)).toBe(`bc-${createHash('sha256').update(bcoinOperationRowKey(row)).digest('hex')}`);
    expect(makeBcoinTradeId(makeRow({ id: '2187682/BTCUSDT/2026-12-26 10:10:39' }))).not.toBe(makeBcoinTradeId(row));
  });

  it('maps direction from the side values and formats leader keys', () => {
    expect(bcoinDirection('1')).toBe('多');
    expect(bcoinDirection(2)).toBe('空');
    expect(bcoinDirection('3')).toBeNull();
    expect(bcoinDirection(undefined)).toBeNull();
    expect(bcoinLeaderKey({ _leaderId: '1', _exchange: 'Binance-3', _userName: 'Bit害害' })).toBe('bcoin:Bit害害/Binance-3');
    expect(bcoinLeaderLabel('bcoin:Bit害害/Binance-3')).toBe('Bit害害 · Binance-3');
    expect(bcoinLeaderLabel('bitget:history-position')).toBe('bitget:history-position');
  });
});
