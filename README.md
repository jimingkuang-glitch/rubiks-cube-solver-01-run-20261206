# Rubik's Cube solver — two-phase, length-optimised

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jimingkuang-glitch/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jimingkuang-glitch/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A self-contained `main.ts` (Node 22, no dependencies) that reads every
`<input>/<id>/cube.txt` (54 facelets, Kociemba order U,R,F,D,L,B) and writes
`<output>/<id>/solution.txt` with a half-turn-metric solution.

## Method

Herbert Kociemba's two-phase algorithm, implemented from the published
coordinate method:

- **Phase 1** drives the coordinates (twist, flip, slice) into the subgroup
  G1 = <U, D, R2, L2, F2, B2>, guided by two BFS pruning tables
  (twist×slice and flip×slice).
- **Phase 2** drives (cornerPerm, edgePerm, slicePerm) to the solved state
  using only G1 moves, guided by corner×slicePerm and edge×slicePerm tables.

All move and pruning tables are generated from the cubie definitions at
startup (nothing is shipped as data), which keeps the repository small.

On top of the textbook algorithm, the search **optimises total length**: it
enumerates phase-1 prefixes by increasing depth and accepts only phase-2
completions that beat the incumbent solution. It also solves several views of
the same cube — the cube itself, its inverse, and the two other choices of
UD axis obtained by whole-cube rotation (with colour renaming so the centres
sit home again) — maps every candidate back, merges adjacent turns of one
face, and keeps the shortest.

## Determinism and limits

Budgets are **node counts**, never the clock, and the search order is fixed,
so two runs produce byte-identical outputs. Per cube the search spends at
most 24M DFS nodes in total (at most 4M per view); a first complete solution
of at most 22 moves is always secured before optimisation starts, so every
instance is answered.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<dir with i001..i010/cube.txt> MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Credits and licence

The two-phase algorithm is Herbert Kociemba's (as popularised by his
Two-Phase-Algorithm solver and the cubejs port); the cube's facelet order and
move notation are the competition's, following Kociemba's convention. This
implementation was written from the algorithm's published coordinate
description. MIT licence — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=0sx12g61&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
