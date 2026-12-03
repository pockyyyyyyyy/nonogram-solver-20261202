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
2. **Full probing at the root node.** Every unknown cell is tried both ways
   with full propagation on a copy: a value that contradicts forces the
   other, cells both trials agree on are forced too, and a trial that
   completes the grid is the answer. Forcing is applied as the pass goes,
   so each later trial already sees the earlier forcing — probing every
   cell against the stale starting grid instead forces almost nothing.
   On the 40-50 tier this collapses ~1,900 unknown cells to ~25 in one
   pass, where line solving alone stalls.
3. **Single-cell probing deeper in the tree.** When propagation stalls
   below the root, a few cells of the least ambiguous line are tried both
   ways with full propagation: a value that contradicts forces the other,
   and a trial that completes the grid is the answer.
4. **Depth-first search.** The solver branches on the line with the fewest
   consistent placements (enumerated leftmost-first), falling back to the
   best probed cell when every line is highly ambiguous.

The search is fully deterministic: fixed iteration order, fixed
tie-breaking, no clock, no randomness. Work is budgeted by a deterministic
counter of line solves (300,000 per puzzle, 600,000 total for the set), so
the whole set finishes well inside the 60-second wall budget.

A puzzle the root probe leaves with more than 1,000 unknown cells is
given up at once: that is the 60-70 tier, where line solving forces almost
nothing (a 61x66 practice puzzle leaves 4,024 of 4,026 cells unknown) and
depth-first search with probing burns 1,000,000 line solves in 37 seconds
without finding a solution, so chasing it would only eat the wall budget
the other puzzles need.

## Results

On the competition's practice set it scores **600,000** (solves 6 of 10:
the four smaller puzzles and both 40-50 puzzles) in about 16 seconds.
On two freshly drawn sets from the same generator it scores 600,000 and
500,000 (the second set's 45x40 puzzle resists even full probing: the
reference prober leaves 1,739 cells unknown there, and its own
probe-at-every-node search needs 2,000,000 line solves, 42 seconds for
that one puzzle alone — outside the 60-second wall for a set of ten).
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
