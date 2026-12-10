// Pure rules behind the scan bar and label. No DOM, no state: inputs in, { mode, pct, label } out.
// mode 'exact'    : the worker-thread count is done, pct = items / counted items
// mode 'estimate' : after 5 s with the count still running or failed, pct against the last scan of
//                   the folder or the used space of the volume
// mode 'about'    : more than the reference was found, no percentage
// mode 'activity' : no honest percentage yet, only what has been found
// pct is never above 99; 100 % belongs to the finished result, which the caller shows.
// Display rule: "as soon as the real data is captured, the display shows it" - so the switch from
// estimate to exact may lower the bar (53 % -> 18 %); held() only keeps the bar within one mode.
import { fmt, fmtDate } from './format.js';

const ESTIMATE_AFTER_MS = 5000;
const PCT_CAP = 99;

const num = (v) => (Number.isFinite(v) ? Math.max(v, 0) : 0);
const N = (x) => x.toLocaleString('en-US');

function held(prev, mode, pct) {
  return prev && prev.mode === mode && Number.isFinite(prev.pct) ? Math.max(pct, prev.pct) : pct;
}

export function progressView({ elapsedMs, items, bytes, count, estimate, prev } = {}) {
  const elapsed = num(elapsedMs);
  const it = num(items);
  const by = num(bytes);
  const found = `${fmt(by)} found · ${N(it)} files`;
  const about = { mode: 'about', pct: null, label: `${found} · more than expected` };

  if (count && count.state === 'done' && count.items > 0) {
    if (it > count.items) return about;
    const pct = held(prev, 'exact', Math.min(PCT_CAP, (it * 100) / count.items));
    return { mode: 'exact', pct, label: `${Math.floor(pct)} % · ${N(it)} of ${N(count.items)} items` };
  }

  if (elapsed >= ESTIMATE_AFTER_MS && count && (count.state === 'running' || count.state === 'failed') && estimate) {
    if (estimate.kind === 'last' && estimate.items > 0) {
      if (it > estimate.items) return about;
      const pct = held(prev, 'estimate', Math.min(PCT_CAP, (it * 100) / estimate.items));
      return { mode: 'estimate', pct, label: `~ ${Math.floor(pct)} % (based on last scan, ${fmtDate(estimate.date)})` };
    }
    if (estimate.kind === 'volume' && estimate.bytes > 0) {
      if (by > estimate.bytes) return about;
      const pct = held(prev, 'estimate', Math.min(PCT_CAP, (by * 100) / estimate.bytes));
      return { mode: 'estimate', pct, label: `~ ${Math.floor(pct)} % of used disk space` };
    }
  }

  return { mode: 'activity', pct: null, label: found };
}
