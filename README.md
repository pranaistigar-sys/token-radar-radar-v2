# Token Radar — pre-token protocols ranked by a fitted, held-out-validated implied value

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/pranaistigar-sys/token-radar-radar-v2/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/pranaistigar-sys/token-radar-radar-v2/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for the [make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01):
build the best token launch radar. The program reads the sealed DefiLlama snapshot,
ranks every rankable pre-token protocol by what its token would be worth, and hands
the reader a costed farm plan for each one.

## What is different here

Most radar entries assert a value model. This one fits it — at run time, from the
snapshot's own token-bearing protocols — and then proves it held-out:

- **Fitted, not asserted.** Least squares on log(market cap / TVL) over the 119
  token-bearing protocols in the snapshot, after a correlation screen keeps only the
  drivers that measurably move the multiple. Only log TVL survives (r = −0.42):
  bigger protocols trade at lower multiples. Seven-day growth (r = −0.03), age
  (r = −0.05) and chain count (r = −0.07) carry no signal, so they get zero weight
  instead of an invented one — and the board still shows them on every row.
- **Tested four ways.** Leave-one-out, ten-fold, walk-forward (oldest → newest) and
  nested cross-validation, each refitting the whole pipeline and scored against the
  unwinsorized truth. Held-out median error ≈ 86–94% across the four schemes, against 93% for the plain
  category-median multiple.
- **Range honesty.** Every implied value carries a 50% and an 80% conformal interval
  from the leave-one-out residuals. The 80% interval is wide (about ×16) because the
  market's own multiples span 0.01× to 400× — and it covered 80.7% of held-out
  protocols, so the width is calibrated, not guessed.
- **Farm plans costed in $/hour.** Minimum capital, gas budget, hours, dollars per
  hour under 0.5% / 2% / 5% airdrop scenarios, and the break-even allocation — per
  protocol, on its detail view and in its farm steps.
- **Launch signals the snapshot cannot see.** Telegram presence (~9× graduation),
  dev-wallet reputation (~7×) and non-Mayhem launch type are measured on 832,941
  real launches, but the snapshot carries no field for any of them. The plan makes
  them a verification step with the measured base rates, and scores nothing it
  cannot see.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

Node 22+, standard library only, no network. The program writes `board.json`,
`data.js`, `dashboard/` (with the generated `method.js` carrying the fitted model
and its validation numbers) and `screenshots/` to the output directory, plus
`dossier.json` — the summary the judge reads. Run it twice: the bytes are
identical.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out.
- `lib/fit.ts` — the fitted model: correlation screen, least squares, shrunken
  category effects, all four validations, conformal intervals.
- `lib/board.ts` — snapshot parsing, the rankable set, the board, the comparables.
- `lib/plan.ts` — farm plans, farm economics, launch-readiness checks.
- `dashboard/` — the page: sortable/filterable board, a detail view per protocol,
  the market comparables, and the method & validation panels.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte-for-byte
  from the kit.
