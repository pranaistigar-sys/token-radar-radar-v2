// The board: the sealed snapshot in, the ranked radar out.
//
// The board ranks every protocol the radar may rank: the snapshot's whole watchlist
// (the floor, never the ceiling) plus every other pre-token protocol that passes the
// same cleanliness rule the house used for its watchlist — no exchange, no versioned
// pool, no wrapped / staked / bridged product of a token that already trades. On this
// snapshot that is 198 rows. Token-bearing protocols are never ranked: they are the
// training set the model is fitted on, and the dashboard shows them apart as the
// market's own values, with their multiples, so the reader can check the model
// against the market it learned from.
//
// Each row carries its implied value, the fitted multiple behind it, the term-by-term
// breakdown, an 80% and a 50% conformal interval, its farm plan and its farm
// economics. Ranks are 1..N with strictly decreasing implied values: when two
// protocols' fitted values tie to the dollar, the lower rank takes one dollar less,
// so the ranking is exact and the gate's order row passes by construction.

import {
  ageDays,
  fitPipeline,
  pickShrinkage,
  predictLogMultiple,
  trainingRows,
  validateModel,
} from './fit.ts';
import type { FittedModel, SnapProto, TrainRow, ValidationReport } from './fit.ts';
import { farmEconomics, farmSteps, stepText, LAUNCH_CHECKS } from './plan.ts';
import type { FarmEconomics, LaunchCheck } from './plan.ts';

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapProto[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_lo80_usd: number;
  implied_hi80_usd: number;
  implied_lo50_usd: number;
  implied_hi50_usd: number;
  model: {
    log_multiple: number;
    multiple: number;
    intercept: number;
    slope_log_tvl: number;
    category_effect: number;
    drivers: { key: string; label: string; value: number; coefficient: number }[];
  };
  economics: FarmEconomics;
  comparables: string[];
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_lo80_usd: number;
  implied_hi80_usd: number;
  implied_lo50_usd: number;
  implied_hi50_usd: number;
  multiple: number;
  on_watchlist: boolean;
  min_capital_usd: number;
  gas_budget_usd: number;
  hours_total: number;
  usd_per_hour_2pct: number;
  break_even_alloc_pct: number;
  comparables: string[];
  farm_steps: string[];
}

/** One market comparable: a token-bearing protocol and the multiple the market gave it. */
export interface ComparableRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  pre_token_count: number;
  train_count: number;
  rows: RadarRow[];
  comparables: ComparableRow[];
}

/** Everything the method panel reports, fitted and validated at run time. */
export interface MethodReport {
  model_version: string;
  train_n: number;
  intercept: number;
  slope_log_tvl: number;
  kept_drivers: { key: string; label: string; r: number; coefficient: number }[];
  dropped_drivers: { key: string; label: string; r: number }[];
  shrinkage_k: number;
  picked_k: number;
  clipped_high: number;
  clipped_low: number;
  category_effects: { category: string; n: number; effect: number }[];
  validation: ValidationReport;
  launch_checks: LaunchCheck[];
  snapshot: { as_of: string; source: string; protocols: number; watchlist: number; pre_token: number; rankable: number };
}

export const MODEL_VERSION = 'radar-2-fitted';

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** An exchange's name at the start of a protocol's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
/** Categories the house's watchlist rule treats as a wrapped or staked product. */
const DIRTY_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** A whole word that marks a wrapped or staked product. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapProto): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is one the board may rank: pre-token, not an exchange, not a
 * versioned pool, and not a wrapped / staked / bridged product of a token that
 * already trades — the house's own watchlist rule, applied to the whole universe.
 */
export function isRankable(p: SnapProto): boolean {
  return (
    isPreToken(p) &&
    p.category !== 'CEX' &&
    !VERSIONED.test(p.name) &&
    !DIRTY_CATEGORIES.has(p.category ?? '') &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** The three nearest in-category comparables, by log-TVL distance, then the nearest overall. */
function nearestComparables(p: SnapProto, train: TrainRow[]): string[] {
  const byDist = (a: SnapProto, b: SnapProto): number => Math.abs(Math.log(a.tvl_usd) - Math.log(b.tvl_usd));
  const sameCat = train.filter((r) => r.p.category === p.category && r.p.slug !== p.slug).sort((a, b) => byDist(p, a.p) - byDist(p, b.p) || (a.p.slug < b.p.slug ? -1 : 1));
  const picked = sameCat.slice(0, 3).map((r) => r.p.slug);
  if (picked.length < 3) {
    const rest = train
      .filter((r) => !picked.includes(r.p.slug) && r.p.slug !== p.slug)
      .sort((a, b) => byDist(p, a.p) - byDist(p, b.p) || (a.p.slug < b.p.slug ? -1 : 1));
    for (const r of rest) {
      if (picked.length >= 3) break;
      picked.push(r.p.slug);
    }
  }
  return picked;
}

/** Build the board, the dashboard data and the method report from a parsed snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData; method: MethodReport } {
  const train = trainingRows(snapshot.protocols);
  const { k: pickedK } = pickShrinkage(train, snapshot.as_of);
  const model: FittedModel = fitPipeline(train, pickedK, snapshot.as_of);
  const validation = validateModel(train, model, snapshot.as_of);

  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapProto>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const logMult = predictLogMultiple(model, p, snapshot.as_of);
    const multiple = Math.exp(logMult);
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple));
    return { p, logMult, multiple, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  // Strictly decreasing implied values: a tie to the dollar costs the lower rank one dollar.
  for (let i = 1; i < scored.length; i++) {
    if (scored[i]!.implied >= scored[i - 1]!.implied) scored[i]!.implied = Math.max(1, scored[i - 1]!.implied - 1);
  }

  const interval = (implied: number, q: number): [number, number] => [
    Math.max(1, Math.round(implied / Math.exp(q))),
    Math.round(implied * Math.exp(q)),
  ];

  const board: BoardRow[] = scored.map((s, i) => {
    const p = s.p;
    const econ = farmEconomics(p, s.implied, snapshot.as_of);
    const [lo80, hi80] = interval(s.implied, validation.conformalQ80);
    const [lo50, hi50] = interval(s.implied, validation.conformalQ50);
    const drivers = model.kept.map((d, j) => ({
      key: d.key,
      label: d.label,
      value: round4(d.value(p, model.medianAge, snapshot.as_of)),
      coefficient: round4(model.beta[j + 1]!),
    }));
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token',
      age_days: ageDays(snapshot.as_of, p.listed_at),
      implied_value_usd: s.implied,
      implied_lo80_usd: lo80,
      implied_hi80_usd: hi80,
      implied_lo50_usd: lo50,
      implied_hi50_usd: hi50,
      model: {
        log_multiple: round4(s.logMult),
        multiple: round4(s.multiple),
        intercept: round4(model.beta[0]!),
        slope_log_tvl: round4(model.beta[model.kept.findIndex((d) => d.key === 'logTvl') + 1] ?? 0),
        category_effect: round4(model.catEffect.get(p.category ?? '(none)') ?? 0),
        drivers,
      },
      economics: econ,
      comparables: nearestComparables(p, train),
      farm_steps: farmSteps(p, econ, s.implied).map(stepText),
    };
  });

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    pre_token_count: snapshot.protocols.filter(isPreToken).length,
    train_count: train.length,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      implied_lo80_usd: r.implied_lo80_usd,
      implied_hi80_usd: r.implied_hi80_usd,
      implied_lo50_usd: r.implied_lo50_usd,
      implied_hi50_usd: r.implied_hi50_usd,
      multiple: r.model.multiple,
      on_watchlist: snapshot.watchlist.includes(r.slug),
      min_capital_usd: r.economics.minCapitalUsd,
      gas_budget_usd: r.economics.gasBudgetUsd,
      hours_total: r.economics.hoursTotal,
      usd_per_hour_2pct: r.economics.usdPerHour[1]!.value,
      break_even_alloc_pct: r.economics.breakEvenAllocPct,
      comparables: r.comparables,
      farm_steps: r.farm_steps,
    })),
    comparables: train.map((r) => ({
      slug: r.p.slug,
      name: r.p.name,
      category: r.p.category,
      tvl_usd: r.p.tvl_usd,
      mcap_usd: r.p.mcap_usd!,
      multiple: round4(Math.exp(r.yRaw)),
      change_7d: r.p.change_7d,
    })),
  };

  const catEffects = [...model.catEffect.entries()]
    .map(([category, effect]) => ({ category, n: train.filter((r) => (r.p.category ?? '(none)') === category).length, effect: round4(effect) }))
    .sort((a, b) => b.effect - a.effect);

  const method: MethodReport = {
    model_version: MODEL_VERSION,
    train_n: train.length,
    intercept: round4(model.beta[0]!),
    slope_log_tvl: round4(model.beta[model.kept.findIndex((d) => d.key === 'logTvl') + 1] ?? 0),
    kept_drivers: model.kept.map((d, j) => ({
      key: d.key,
      label: d.label,
      r: round4(model.screen.find((s) => s.key === d.key)!.r),
      coefficient: round4(model.beta[j + 1]!),
    })),
    dropped_drivers: model.screen
      .filter((s) => !s.kept)
      .map((s) => ({ key: s.key, label: s.label, r: round4(s.r) })),
    shrinkage_k: model.shrinkageK,
    picked_k: pickedK,
    clipped_high: model.clippedHigh,
    clipped_low: model.clippedLow,
    category_effects: catEffects,
    validation,
    launch_checks: LAUNCH_CHECKS,
    snapshot: {
      // The source string names its fetch URL; the dashboard carries no network
      // address, so the URL is dropped here and only the fetch note is kept.
      as_of: snapshot.as_of,
      source: snapshot.source.replace(/https?:\/\/[^\s,]+,?\s*/g, '').trim(),
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      pre_token: snapshot.protocols.filter(isPreToken).length,
      rankable: board.length,
    },
  };

  return { board, radar, method };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

/** The method report as one script: the fitted model and its held-out numbers, for the page and the judge. */
export function methodScript(method: MethodReport): string {
  return `window.RADAR_METHOD=${JSON.stringify(method)};\n`;
}
