// Farm plans: what to do, what it costs, and how long it takes — costed in dollars and
// hours, sized to the smallest capital that can still qualify, for every row.
//
// A plan is six steps. Every step names its action, its cash cost and its time, and the
// last step states the plan's economics outright: minimum capital, total gas budget,
// total hours, the dollars per hour the position earns under three airdrop-allocation
// scenarios (0.5%, 2%, 5% of the implied value), and the break-even allocation — the
// share of the implied value the airdrop must pay for the plan to cover its own costs.
// The scenarios are labelled as scenarios: the implied value is a median outcome, not
// a promise, and a farm that only pays at 5% is a worse farm than one that pays at 0.5%.
//
// The second step is the launch-readiness check. Three signals measured on 832,941 real
// token launches (DonPerro, 2026) move graduation odds by multiples, and all three are
// checkable at launch time — but none of them is in the snapshot, so the plan does not
// pretend to score them. It tells the reader to check them, with the measured base
// rates, before deploying capital:
//   - an official Telegram channel: graduation 1.485% vs 0.166% without one (~9x)
//   - dev-wallet on-chain reputation: 1.71% -> 12.01% (~7x, look-ahead-free, n=693,000)
//   - launch type: standard tokens graduate best; Mayhem-mode launches worst at 0.37%
// A protocol whose team has no public channel, a fresh dev wallet and a Mayhem launch
// is a farm to skip, whatever its TVL says.

import type { SnapProto } from './fit.ts';
import { ageDays } from './fit.ts';

/** One farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A plan's economics, computed from the protocol's own figures and its implied value. */
export interface FarmEconomics {
  /** Smallest capital that can still qualify for a position. */
  minCapitalUsd: number;
  /** Total gas budget for the whole plan (setup + weekly actions + claim). */
  gasBudgetUsd: number;
  /** Total time the plan takes, in hours. */
  hoursTotal: number;
  /** Holding window the plan asks for, in days. */
  holdDays: number;
  /** Dollars per hour under each airdrop-allocation scenario. */
  usdPerHour: { allocPct: number; value: number }[];
  /** The allocation share at which the plan exactly covers its cash costs. */
  breakEvenAllocPct: number;
  /** Cash outlay: capital plus gas. */
  totalCostUsd: number;
}

/** The three launch-readiness signals, with their measured base rates. */
export interface LaunchCheck {
  name: string;
  whatToCheck: string;
  /** What the measurement says, in plain words. */
  measured: string;
  /** Why it matters for this farm. */
  whyItMatters: string;
}

export const LAUNCH_CHECKS: LaunchCheck[] = [
  {
    name: 'Official Telegram channel',
    whatToCheck:
      'Find the protocol’s official Telegram channel from its own site or docs — never from a search result or a reply — and check it has real announcements, not only a link.',
    measured: 'Launches advertising a Telegram channel graduated at 1.485% vs 0.166% without one — about 9x — across 832,941 launches.',
    whyItMatters:
      'A team with no public channel to defend has little reputation at stake; a farm there is the first to be left unpaid.',
  },
  {
    name: 'Dev-wallet on-chain reputation',
    whatToCheck:
      'Look up the deployer wallet on a chain explorer and read its history: earlier launches, whether their tokens survived, and whether the wallet ever rugged or abandoned one.',
    measured: 'A dev wallet with a good on-chain record lifted graduation from 1.71% to 12.01% — about 7x — look-ahead-free, n = 693,000.',
    whyItMatters:
      'The wallet’s record is the closest thing to a credit score a launch has, and it is public before you spend anything.',
  },
  {
    name: 'Launch type — avoid Mayhem mode',
    whatToCheck:
      'Check how the token launches: a standard launch, or Mayhem mode. Skip Mayhem launches for farming unless you have a separate reason to trust the team.',
    measured: 'Standard tokens graduated best; Mayhem-mode launches graduated worst, at 0.37%.',
    whyItMatters:
      'Mayhem launches are built for speed and exit, not for holders; the farm’s holding window is exactly what they punish.',
  },
];

/** The smallest capital that can still qualify, from the protocol's own TVL. */
export function capitalFor(tvlUsd: number): number {
  if (tvlUsd >= 2_000_000_000) return 250;
  if (tvlUsd >= 500_000_000) return 200;
  if (tvlUsd >= 100_000_000) return 100;
  return 50;
}

/** The holding window, from the protocol's age: younger protocols get a longer window. */
export function holdDaysFor(ageDays: number | null): number {
  if (ageDays === null) return 45;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

/** The plan's economics for one protocol and its implied value. */
export function farmEconomics(p: SnapProto, impliedUsd: number, asOf: string): FarmEconomics {
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(ageDays(asOf, p.listed_at));
  // Gas: setup (2 actions, ~$4 each) + 12 weekly actions (~$2 each) + claim (~$4).
  const gas = 8 + 12 * 2 + 4;
  // Time: setup 15 min + 12 weekly actions at 10 min + claim 10 min + log 5 min.
  const hours = 0.25 + 12 * (10 / 60) + 10 / 60 + 5 / 60;
  const totalCost = capital + gas;
  const usdPerHour = [0.5, 2, 5].map((allocPct) => ({
    allocPct,
    value: (impliedUsd * allocPct) / 100 / hours,
  }));
  return {
    minCapitalUsd: capital,
    gasBudgetUsd: gas,
    hoursTotal: Math.round(hours * 10) / 10,
    holdDays: hold,
    usdPerHour,
    breakEvenAllocPct: (totalCost / impliedUsd) * 100,
    totalCostUsd: totalCost,
  };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapProto): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's one action, in words a farmer can follow. */
function actionFor(p: SnapProto, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm') || c.includes('liquidity'))
    return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge'))
    return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option'))
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('prediction'))
    return `Fund $${capital} and place one market position on ${name}, then leave it to resolve.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault'))
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable'))
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa'))
    return `Mint $${capital} of the protocol's yield-bearing asset on ${chain} and hold it.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('chain'))
    return `Use $${capital} of USDC in ${name}'s app on ${chain} and keep the position open.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

function money(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

/** A percentage with enough decimals to read: tiny break-evens need four, not two. */
function pctText(p: number): string {
  return p < 0.01 ? p.toFixed(4) : p.toFixed(2);
}

/** A step as one string: action, cost and time, inside the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is
 * derived from the protocol's own record (category, chains, TVL, age) and its implied
 * value — never from a hand-written list of names.
 */
export function farmSteps(p: SnapProto, econ: FarmEconomics, impliedUsd: number): FarmStep[] {
  const chain = chainOf(p);
  const capital = econ.minCapitalUsd;
  const hold = econ.holdDays;
  const mid = econ.usdPerHour[1]!;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: `Before you deposit, verify the launch signals: an official Telegram channel from the protocol's own site (launches with one graduated 9x more often), the deployer wallet's on-chain record (a good record lifted graduation 7x), and a standard launch, not Mayhem mode (worst at 0.37%). Skip the farm if all three fail.`,
      cost: 'nothing but the checking',
      time: '15 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $8 of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week for 12 weeks, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week, $24 in all',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot, then open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: `the $${capital} stays in the position; about $4 of gas to claim`,
      time: `${hold} days, then 10 minutes`,
    },
    {
      text: `Keep the economics in view: this plan needs ${money(econ.totalCostUsd)} in all ($${capital} capital plus $${econ.gasBudgetUsd} gas) over ${econ.hoursTotal} hours, so it pays ${money(mid.value)} an hour if the airdrop is ${mid.allocPct}% of the ${money(impliedUsd)} implied value, and breaks even at a ${pctText(econ.breakEvenAllocPct)}% allocation. Log every transaction so you can repeat or unwind the position.`,
      cost: `${money(econ.totalCostUsd)} in all`,
      time: `${econ.hoursTotal} hours over ${hold} days`,
    },
  ];
}
