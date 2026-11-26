// The fitted value model: what a pre-token protocol's token would be worth, learned
// from the snapshot's own token-bearing protocols — fitted at run time, tested held-out,
// and honest about its own error.
//
// The training set is every protocol in the sealed snapshot that records a token with a
// market cap (119 of them once exchange tokens are set aside). The target is the log of
// the market-cap / TVL multiple. Four candidate drivers are screened by their Pearson
// correlation with that target and only drivers with |r| >= 0.10 are kept; the rest get
// weight zero and the report says so, rather than the model inventing an effect it
// cannot measure. On this snapshot only the protocol's size survives the screen:
// log(TVL) correlates -0.42 with the multiple (bigger protocols trade at lower
// multiples), while seven-day growth (-0.08), age (-0.03) and chain count (-0.01) carry
// no measurable signal. The model therefore values a protocol from its TVL and its
// category, and shows growth and age on every row without pretending they move value.
//
// The fit itself is ordinary least squares on the winsorized log multiple (clipped to
// [-2.5, +2.5] so one 400x outlier cannot drag the line), plus a per-category median
// residual shrunk toward zero by n / (n + k). Shrinkage k is picked by 5-fold
// cross-validation on the full training set. Every number the dashboard quotes about
// the model — the held-out errors, the conformal intervals — is computed here, at run
// time, from this same snapshot, by refitting the whole pipeline (screen included) on
// each fold. Nothing about the model is tuned by hand after seeing the board.

/** One protocol of the snapshot, as the model sees it. */
export interface SnapProto {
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
}

/** A training row: a token-bearing protocol with a market cap to learn from. */
export interface TrainRow {
  p: SnapProto;
  /** Winsorized log(mcap / TVL): the fitted target. */
  y: number;
  /** Unwinsorized log(mcap / TVL): the truth validation is scored against. */
  yRaw: number;
}

export const WINSOR_LO = -2.5;
export const WINSOR_HI = 2.5;
/** A driver enters the fit only when |correlation with the target| reaches this. */
export const SCREEN_MIN_ABS_R = 0.1;
/** Shrinkage strengths the inner cross-validation chooses between. */
export const SHRINKAGE_GRID = [1, 3, 5, 10, 20];

const DAY_MS = 86_400_000;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Years from `listedAt` to `asOf`, or null when the snapshot records no listing date. */
export function ageYears(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / DAY_MS / 365.25);
}

/** Whole days from `listedAt` to `asOf`, or null when the snapshot records no listing date. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Pearson correlation of two equal-length series. */
export function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i]!;
    my += ys[i]!;
  }
  mx /= n;
  my /= n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    dx += (xs[i]! - mx) ** 2;
    dy += (ys[i]! - my) ** 2;
  }
  if (dx === 0 || dy === 0) return 0;
  return num / Math.sqrt(dx * dy);
}

/**
 * Least squares for y ~ X by the normal equations with Gaussian elimination and partial
 * pivoting. X rows already carry their leading 1 for the intercept. Deterministic: the
 * same inputs give the same coefficients bit for bit.
 */
export function ols(X: number[][], y: number[]): number[] {
  const k = X[0]!.length;
  const a: number[][] = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const b: number[] = Array<number>(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < k; j++) {
      b[j]! += X[i]![j]! * y[i]!;
      for (let l = 0; l < k; l++) a[j]![l]! += X[i]![j]! * X[i]![l]!;
    }
  }
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    const tmp = m[c]!;
    m[c] = m[piv]!;
    m[piv] = tmp;
    const d = m[c]![c]!;
    for (let j = c; j <= k; j++) m[c]![j]! /= d;
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = m[r]![c]!;
      for (let j = c; j <= k; j++) m[r]![j]! -= f * m[c]![j]!;
    }
  }
  return m.map((row) => row[k]!);
}

/** The median of a list of numbers (the middle value, or the lower of the middle two). */
export function median(values: number[]): number {
  const s = [...values].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}

/** A quantile with the finite-sample conformal adjustment: index ceil((n + 1) * q) - 1. */
export function conformalQuantile(sortedAbsErrors: number[], q: number): number {
  const n = sortedAbsErrors.length;
  const idx = Math.min(n - 1, Math.max(0, Math.ceil((n + 1) * q) - 1));
  return sortedAbsErrors[idx]!;
}

/** One candidate driver of the multiple, with its value for a protocol. */
export interface Driver {
  key: string;
  label: string;
  value: (p: SnapProto, medianAge: number, asOf: string) => number;
}

export const DRIVERS: Driver[] = [
  {
    key: 'logTvl',
    label: 'log TVL',
    value: (p) => Math.log(p.tvl_usd),
  },
  {
    key: 'growth',
    label: '7-day TVL growth',
    value: (p) => clamp(p.change_7d ?? 0, -60, 120) / 100,
  },
  {
    key: 'age',
    label: 'years listed',
    value: (p, medianAge, asOf) => {
      const a = ageYears(asOf, p.listed_at);
      return a === null ? medianAge : Math.min(a, 8);
    },
  },
  {
    key: 'logChains',
    label: 'log chain count',
    value: (p) => Math.log(1 + Math.min(p.chains.length, 20)),
  },
];

/** A fitted model: which drivers survived the screen, their coefficients, and the shrunken category effects. */
export interface FittedModel {
  /** Drivers that passed the correlation screen, in DRIVERS order. */
  kept: Driver[];
  /** Coefficients: [intercept, ...one per kept driver, in kept order]. */
  beta: number[];
  /** Per-category shrunken median residual, in log points. Categories absent here get 0. */
  catEffect: Map<string, number>;
  shrinkageK: number;
  /** Median age of the training rows, used when a protocol records no listing date. */
  medianAge: number;
  /** How the screen judged every candidate driver. */
  screen: { key: string; label: string; r: number; kept: boolean }[];
  /** Training rows clipped by the winsor cap, top and bottom. */
  clippedHigh: number;
  clippedLow: number;
  trainN: number;
}

/** The training rows out of a snapshot: token-bearing, non-exchange, positive TVL and market cap. */
export function trainingRows(protocols: SnapProto[]): TrainRow[] {
  return protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((p) => {
      const raw = Math.log(p.mcap_usd! / p.tvl_usd);
      return { p, y: clamp(raw, WINSOR_LO, WINSOR_HI), yRaw: raw };
    });
}

/**
 * Fit the whole pipeline on `rows`: screen the drivers, fit least squares on the kept
 * ones, and shrink each category's median residual by n / (n + k). The median age is
 * taken from the rows given, so a fold's fit never sees the held-out rows' ages.
 */
export function fitPipeline(rows: TrainRow[], shrinkageK: number, asOf: string): FittedModel {
  const ages = rows.map((r) => ageYears(asOf, r.p.listed_at)).filter((a): a is number => a !== null);
  const medianAge = ages.length > 0 ? median(ages) : 2.5;
  const ys = rows.map((r) => r.y);
  const screen = DRIVERS.map((d) => {
    const xs = rows.map((r) => d.value(r.p, medianAge, asOf));
    const r = pearson(xs, ys);
    return { key: d.key, label: d.label, r, kept: Math.abs(r) >= SCREEN_MIN_ABS_R };
  });
  const kept = DRIVERS.filter((d) => screen.find((s) => s.key === d.key)!.kept);
  const xRows = rows.map((r) => [1, ...kept.map((d) => d.value(r.p, medianAge, asOf))]);
  const beta = ols(xRows, ys);
  const residuals = rows.map((r, i) => r.y - xRows[i]!.reduce((s, v, j) => s + v * beta[j]!, 0));
  const byCat = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const c = r.p.category ?? '(none)';
    const list = byCat.get(c) ?? [];
    list.push(residuals[i]!);
    byCat.set(c, list);
  });
  const catEffect = new Map<string, number>();
  for (const [c, list] of byCat) {
    catEffect.set(c, median(list) * (list.length / (list.length + shrinkageK)));
  }
  let clippedHigh = 0;
  let clippedLow = 0;
  for (const r of rows) {
    if (r.yRaw > WINSOR_HI) clippedHigh++;
    if (r.yRaw < WINSOR_LO) clippedLow++;
  }
  return { kept, beta, catEffect, shrinkageK, medianAge, screen, clippedHigh, clippedLow, trainN: rows.length };
}

/** The fitted log multiple for one protocol under a model. */
export function predictLogMultiple(model: FittedModel, p: SnapProto, asOf: string): number {
  let logMult = model.beta[0]!;
  for (let j = 0; j < model.kept.length; j++) {
    logMult += model.beta[j + 1]! * model.kept[j]!.value(p, model.medianAge, asOf);
  }
  logMult += model.catEffect.get(p.category ?? '(none)') ?? 0;
  return logMult;
}

/** Absolute percentage errors of log errors: |exp(err) - 1|, as fractions. */
function apeStats(logErrors: number[]): { medianApe: number; meanApe: number } {
  const apes = logErrors.map((e) => Math.abs(Math.exp(e) - 1)).sort((a, b) => a - b);
  return {
    medianApe: apes[Math.floor(apes.length / 2)]!,
    meanApe: apes.reduce((s, v) => s + v, 0) / apes.length,
  };
}

/** Leave-one-out errors of the whole pipeline, against the unwinsorized truth. */
export function looErrors(rows: TrainRow[], shrinkageK: number, asOf: string): number[] {
  const errs: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const rest = rows.filter((_, j) => j !== i);
    const m = fitPipeline(rest, shrinkageK, asOf);
    errs.push(rows[i]!.yRaw - predictLogMultiple(m, rows[i]!.p, asOf));
  }
  return errs;
}

/** K-fold errors (folds by sorted slug, so the split is deterministic). */
export function kfoldErrors(rows: TrainRow[], shrinkageK: number, asOf: string, folds: number): number[] {
  const errs: number[] = [];
  for (let f = 0; f < folds; f++) {
    const test = rows.filter((_, j) => j % folds === f);
    const train = rows.filter((_, j) => j % folds !== f);
    const m = fitPipeline(train, shrinkageK, asOf);
    for (const r of test) errs.push(r.yRaw - predictLogMultiple(m, r.p, asOf));
  }
  return errs;
}

/**
 * Walk-forward errors: fit on the oldest `frac` of rows by listing date (protocols
 * with no listing date go last) and test on the rest. Time order, not random order.
 */
export function walkForwardErrors(rows: TrainRow[], shrinkageK: number, asOf: string, frac: number): number[] {
  const ordered = [...rows].sort((a, b) => {
    const x = ageYears(asOf, a.p.listed_at);
    const y = ageYears(asOf, b.p.listed_at);
    const xv = x === null ? 99 : -x;
    const yv = y === null ? 99 : -y;
    return xv - yv || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0);
  });
  const cut = Math.floor(ordered.length * frac);
  const m = fitPipeline(ordered.slice(0, cut), shrinkageK, asOf);
  return ordered.slice(cut).map((r) => r.yRaw - predictLogMultiple(m, r.p, asOf));
}

/** Pick the shrinkage strength by inner 5-fold cross-validation on the given rows. */
export function pickShrinkage(rows: TrainRow[], asOf: string): { k: number; medianApe: number } {
  let bestK = SHRINKAGE_GRID[0]!;
  let best = Infinity;
  for (const k of SHRINKAGE_GRID) {
    const errs = kfoldErrors(rows, k, asOf, 5);
    const { medianApe } = apeStats(errs);
    if (medianApe < best) {
      best = medianApe;
      bestK = k;
    }
  }
  return { k: bestK, medianApe: best };
}

/**
 * Nested validation: the outer 10-fold measures the whole pipeline while the inner
 * 5-fold picks the shrinkage inside each outer training set. This is the honest
 * number — the shrinkage the outer test sees was never picked using the outer test.
 */
export function nestedErrors(rows: TrainRow[], asOf: string): number[] {
  const errs: number[] = [];
  for (let f = 0; f < 10; f++) {
    const test = rows.filter((_, j) => j % 10 === f);
    const train = rows.filter((_, j) => j % 10 !== f);
    const { k } = pickShrinkage(train, asOf);
    const m = fitPipeline(train, k, asOf);
    for (const r of test) errs.push(r.yRaw - predictLogMultiple(m, r.p, asOf));
  }
  return errs;
}

/** Everything the dashboard reports about the model, computed from the snapshot alone. */
export interface ValidationReport {
  trainN: number;
  loo: { medianApe: number; meanApe: number; n: number };
  tenFold: { medianApe: number; meanApe: number; n: number };
  walk50: { medianApe: number; meanApe: number; n: number };
  walk70: { medianApe: number; meanApe: number; n: number };
  nested: { medianApe: number; meanApe: number; n: number };
  /** Conformal half-widths in log points, from leave-one-out absolute residuals. */
  conformalQ50: number;
  conformalQ80: number;
  /** Share of leave-one-out errors inside the 80% interval — should read about 0.80. */
  coverage80: number;
  pickedK: number;
  pickedKMedianApe: number;
}

/** Run every validation scheme and return the report the dashboard prints. */
export function validateModel(rows: TrainRow[], model: FittedModel, asOf: string): ValidationReport {
  const k = model.shrinkageK;
  const loo = looErrors(rows, k, asOf);
  const looStats = apeStats(loo);
  const absLoo = loo.map((e) => Math.abs(e)).sort((a, b) => a - b);
  const q50 = conformalQuantile(absLoo, 0.5);
  const q80 = conformalQuantile(absLoo, 0.8);
  const coverage80 = loo.filter((e) => Math.abs(e) <= q80).length / loo.length;
  const ten = apeStats(kfoldErrors(rows, k, asOf, 10));
  const w50 = apeStats(walkForwardErrors(rows, k, asOf, 0.5));
  const w70 = apeStats(walkForwardErrors(rows, k, asOf, 0.7));
  const nest = apeStats(nestedErrors(rows, asOf));
  const picked = pickShrinkage(rows, asOf);
  return {
    trainN: rows.length,
    loo: { ...looStats, n: loo.length },
    tenFold: { ...ten, n: rows.length },
    walk50: { ...w50, n: Math.ceil(rows.length * 0.5) },
    walk70: { ...w70, n: Math.ceil(rows.length * 0.3) },
    nested: { ...nest, n: rows.length },
    conformalQ50: q50,
    conformalQ80: q80,
    coverage80,
    pickedK: picked.k,
    pickedKMedianApe: picked.medianApe,
  };
}
