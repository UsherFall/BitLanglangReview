import { describe, expect, it } from 'vitest';
import {
  ALL_REVIEW_SOURCES,
  candleSourceForReviewSource,
  candleVenueLabel,
  DEFAULT_TRADE_REVIEW_SOURCE,
  LANGLANG_XLSX_SOURCE,
  reviewSourceKeyOf,
  reviewSourceLabel,
} from '../src/domain/review-source';
import { BITGET_HISTORY_POSITION_SOURCE } from '../src/domain/bitget-position';

describe('review source identity', () => {
  it('derives the source from id prefix: bg- = 个人 Bitget, bc- = 币coin 高手, sha256 hex = 浪浪 xlsx', () => {
    expect(reviewSourceKeyOf({ id: 'bg-abc', sourceNote: 'bitget:history-position' })).toBe(BITGET_HISTORY_POSITION_SOURCE);
    expect(reviewSourceKeyOf({ id: 'bc-abc', sourceNote: 'bcoin:Bit害害/Bitget-4' })).toBe('bcoin:Bit害害/Bitget-4');
    expect(reviewSourceKeyOf({ id: 'a'.repeat(64), sourceNote: '多次卖出' })).toBe(LANGLANG_XLSX_SOURCE);
    // xlsx 备注 values never leak into a source key.
    expect(reviewSourceKeyOf({ id: 'f'.repeat(64), sourceNote: 'bcoin:fake' })).toBe(LANGLANG_XLSX_SOURCE);
  });

  it('defaults the merged 交易复盘 module to 个人 · Bitget', () => {
    expect(DEFAULT_TRADE_REVIEW_SOURCE).toBe(BITGET_HISTORY_POSITION_SOURCE);
    expect(DEFAULT_TRADE_REVIEW_SOURCE).not.toBe(LANGLANG_XLSX_SOURCE);
    expect(ALL_REVIEW_SOURCES).toBe('all');
  });
});

describe('review source → candle source (single backend rule)', () => {
  it('charts 浪浪 xlsx on OKX, 个人 Bitget and Bitget-named 高手 on Bitget, Binance-named 高手 on Binance only', () => {
    expect(candleSourceForReviewSource(LANGLANG_XLSX_SOURCE)).toBe('okx');
    expect(candleSourceForReviewSource(BITGET_HISTORY_POSITION_SOURCE)).toBe('bitget');
    expect(candleSourceForReviewSource('bcoin:Bit害害/Bitget-4')).toBe('bitget');
    expect(candleSourceForReviewSource('bcoin:Bit害害/Binance-3')).toBe('binance-only');
    // Unknown keys fall back to the historical review default rather than guessing.
    expect(candleSourceForReviewSource('something-else')).toBe('okx');
  });

  it('labels each source and the venue shown in the detail header', () => {
    expect(reviewSourceLabel(LANGLANG_XLSX_SOURCE)).toBe('浪浪 · 交割单');
    expect(reviewSourceLabel(BITGET_HISTORY_POSITION_SOURCE)).toBe('个人 · Bitget');
    expect(reviewSourceLabel('bcoin:Bit害害/Bitget-4')).toBe('Bit害害 · Bitget-4');
    expect(reviewSourceLabel('bcoin:Bit害害/Binance-3')).toBe('Bit害害 · Binance-3');
    expect(reviewSourceLabel('raw-key')).toBe('raw-key');
    expect(candleVenueLabel('okx')).toBe('OKX');
    expect(candleVenueLabel('bitget')).toBe('Bitget');
    expect(candleVenueLabel('binance-only')).toBe('Binance');
  });
});
