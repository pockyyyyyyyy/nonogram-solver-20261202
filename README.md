[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/pockyyyyyyyy/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/pockyyyyyyyy/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

# Nonogram Solver — make.fun bounty entry

An entry for [Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202) ($150).

## What it does

`main.ts` solves a whole set of nonogram puzzles in one run. It reads every
`puzzle.txt` under the input directory and writes a `solution.txt` for each
one under the output directory, using only the Node standard library.

Input format (`puzzle.txt`): a first line `<width> <height>`, then one line
of block lengths per row (top to bottom), then one per column (left to right);
an empty line's clue is `0`.

Output format (`solution.txt`): one line per row of `#` (filled) and `.`
(empty), with a newline after each line.

## How it solves

1. **Exact line solving by dynamic programming.** For each row and column,
   forward/backward passes over the clue compute exactly which cells are
   forced to filled or empty in every consistent placement, and how many
   placements there are. Lines are re-solved to a fixed point through a
   dirty-line queue. A fully decided line is verified directly against its
   clue, so a grid is only reported solved when every row *and* every column
   matches.
2. **Single-cell probing.** When propagation stalls, a cell is tried both
   ways with full propagation on a copy: a value that contradicts forces the
   other, and a trial that completes the grid is the answer.
3. **Depth-first search.** The solver branches on the line with the fewest
   consistent placements (enumerated leftmost-first), falling back to the
   best probed cell when every line is highly ambiguous.

The search is fully deterministic: fixed iteration order, fixed
tie-breaking, no clock, no randomness. Work is budgeted by a deterministic
counter of line solves (300,000 per puzzle, 600,000 total for the set), so
the whole set finishes well inside the 60-second wall budget.

## Results

On the competition's practice set it scores **500,000** (solves 5 of 10:
the four smaller puzzles and one medium one) in about 15 seconds. On two
further sets drawn from the same generator it scores 500,000 and 600,000.
The house baseline (`line-guess`) scores 200,000 on the practice set.

## Run it

```sh
node main.ts
```

It reads `/input` and writes `/output` by default; set `MAKEFUN_INPUT_DIR`
and `MAKEFUN_OUTPUT_DIR` to point elsewhere. Set `NONOGRAM_DEBUG=1` to log
the line-solve count per puzzle to stderr (it does not affect the outputs).

## License

MIT — see [LICENSE](LICENSE).
