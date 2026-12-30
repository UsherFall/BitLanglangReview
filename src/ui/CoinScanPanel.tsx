import {
  MARKET_DATA_SOURCES,
  SCAN_SCOPES,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';
import { SCAN_SCOPE_LABELS, SCAN_SOURCE_LABELS } from './scan-snapshot-view';

/**
 * 选品参数表单 — CONTROLLED. 热度 is the only scan method.
 *
 * Everything the form shows (scope / source / anchor input / scanning / error /
 * warnings) comes from `useScanWorkspace` (via App) and every edit is reported
 * through a callback. The panel owns no scan state and never fetches:
 * validation, the `/api/scan` request and snapshot handling all live in the
 * workspace hook.
 */
export type CoinScanPanelProps = {
  /** 品种偏好 (加密 / 股票); recorded with the heat snapshot, not yet a pool filter. */
  scope: ScanScope;
  /** 行情源 the next scan will run against. */
  source: MarketDataSource;
  anchorInput: string;
  scanning: boolean;
  error: string | null;
  warnings: string[];
  onScopeChange: (scope: ScanScope) => void;
  onSourceChange: (source: MarketDataSource) => void;
  onAnchorInputChange: (value: string) => void;
  onScan: () => void | Promise<void>;
};

export function CoinScanPanel({
  scope,
  source,
  anchorInput,
  scanning,
  error,
  warnings,
  onScopeChange,
  onSourceChange,
  onAnchorInputChange,
  onScan,
}: CoinScanPanelProps) {
  return (
    <div className="coin-scan-panel">
      <div className="coin-scan-scope-row">
        <span>品种</span>
        <span className="coin-scan-scope">
          {SCAN_SCOPES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={candidate === scope ? 'selected' : ''}
              onClick={() => {
                if (candidate !== scope) onScopeChange(candidate);
              }}
            >
              {SCAN_SCOPE_LABELS[candidate]}
            </button>
          ))}
        </span>
      </div>
      <div className="coin-scan-scope-row">
        <span>行情源</span>
        <span className="coin-scan-scope">
          {MARKET_DATA_SOURCES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={candidate === source ? 'selected' : ''}
              onClick={() => {
                if (candidate !== source) onSourceChange(candidate);
              }}
            >
              {SCAN_SOURCE_LABELS[candidate]}
            </button>
          ))}
        </span>
      </div>
      <div className="coin-scan-scope-row">
        <span>方法</span>
        <span className="coin-scan-method">热度</span>
      </div>
      <div className="coin-scan-params">
        <label>
          扫描时间点
          <input type="datetime-local" value={anchorInput} onChange={(event) => onAnchorInputChange(event.target.value)} />
        </label>
      </div>
      <div className="panel-status hint coin-scan-help">
        <p>市场温度看整体（成交额 Top80），活跃榜帮你先看图（Top120）：按相对自身的成交额与波幅排序；近4h只提示加速/降温，不判断买卖点。</p>
        <p>热度按当前行情源的全市场活跃榜扫描（只剔除休市品种，开市的美股/韩股也在内）；「加密/股票」切换目前只记录偏好，按品种筛选待后续任务。</p>
      </div>
      <button className="save-button" disabled={scanning} onClick={() => void onScan()}>
        {scanning ? '扫描中…' : '扫描'}
      </button>
      {warnings.length > 0 && warnings.map((warning) => (
        <p key={warning} className="panel-status warn">{warning}</p>
      ))}
      {error && <p className="panel-status bad">{error}</p>}
    </div>
  );
}
