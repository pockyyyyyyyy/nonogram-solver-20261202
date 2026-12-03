// nonogram-solver-20261202 — a nonogram solver for make.fun's
// "Build the best nonogram solver, 2 December 2026" bounty.
//
// Method: exact line solving by dynamic programming, run to a fixed point
// over every row and column; single-cell probing (try both values of a cell
// with full propagation, keep what both trials agree on); then depth-first
// search that branches on the whole line with the fewest consistent
// placements, falling back to the best probed cell when every line is highly
// ambiguous. The search is fully deterministic: fixed iteration order, fixed
// tie-breaking, no clock, no randomness. Work is budgeted by a deterministic
// counter of line solves, never by elapsed time, so two runs on the same set
// produce identical bytes.
//
// Input:  /input/<id>/puzzle.txt — "<width> <height>", then one line of
//         block lengths per row, top to bottom, then one per column, left
//         to right; an empty line's clue is "0".
// Output: /output/<id>/solution.txt — one line per row of '#' and '.'.
//         A puzzle the search cannot finish within its work budget is still
//         answered with its partial grid (unknown cells written '.'), so the
//         run always completes in the stated format.
//
// Runs on Node 22+ with the standard library only; no network, no clock.
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const UNKNOWN = 0;
const EMPTY = 1;
const FILLED = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// Deterministic work budgets, counted in line solves (the true cost driver),
// never in time. Tuned on the practice set and on freshly drawn sets from
// the kit's generator; the caps leave headroom over the hardest puzzle
// observed while keeping the worst-case total work far inside the 60 s wall.
const LINES_LIMIT_PER_PUZZLE = 300000;
const LINES_LIMIT_TOTAL = 600000;
const MIN_REMAINING_PER_PUZZLE = 20000;

// A line is branched on whole when it has at most this many placements.
const MAX_LINE_BRANCH = 128;
// Placement counts above this are reported as "many" and never enumerated.
const COUNT_CAP = 129;
// Cells probed per search node (single-cell lookahead).
const PROBE_MAX_CELLS = 6;
// Probe when the least ambiguous line has more placements than this;
// with few placements, whole-line branching is already strong.
const PROBE_MIN_PLACEMENTS = 8;
// Full probing (every unknown cell tried both ways, per the published
// probing method): run once at the root node. After it, a puzzle that
// still has more than this many unknown cells is out of reach for
// depth-first search in the remaining budget, so give it up instead of
// burning the whole wall on it.
const FULL_PROBE_MAX_PASSES = 4;
const GIVE_UP_UNKNOWN = 1000;

// ---------------------------------------------------------------------------
// Puzzle input
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split("\n");
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (line) => {
    const t = line.trim();
    return t === "0" || t === "" ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y] ?? "0"));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x] ?? "0"));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// A fully decided line satisfies its clue exactly when its filled runs
// equal the clue. Used to verify lines with no unknown cells (which the
// DP is not run on, so their consistency must be checked directly).
function lineMatches(clue, cells, n) {
  let bi = 0;
  let run = 0;
  for (let p = 0; p < n; p++) {
    if (cells[p] === FILLED) {
      run++;
    } else {
      if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
  }
  if (run > 0) {
    if (bi >= clue.length || clue[bi] !== run) return false;
    bi++;
  }
  return bi === clue.length;
}

// Exact line solving by dynamic programming
//
// For a line of length n with blocks b[0..k-1] and known cells (0 unknown,
// 1 empty, 2 filled), F[i][j] says whether the first j blocks fit inside
// the first i cells, and B[i][j] whether blocks j..k-1 fit inside cells
// [i, n). A cell can be filled exactly when some block covers it in a
// placement consistent on both sides; it can be empty exactly when the
// blocks split around it. Cells fillable in every placement are forced
// filled, cells emptyable in every placement forced empty.
// ---------------------------------------------------------------------------

const MAXN = 128;
const MAXK = 80;

// Scratch buffers, reused by every line solve (line solving never
// re-enters itself, so sharing them is safe).
const F = new Uint8Array((MAXN + 1) * (MAXK + 1));
const B = new Uint8Array((MAXN + 1) * (MAXK + 1));
const C = new Uint16Array((MAXN + 1) * (MAXK + 1));
const prefEmpty = new Int16Array(MAXN + 1);
const prefFilled = new Int16Array(MAXN + 1);
const canFill = new Uint8Array(MAXN);
const canEmpty = new Uint8Array(MAXN);
const diffArr = new Int16Array(MAXN + 1); // signed: diff[s+len]-- must be -1, not 255
const forcedOut = new Int8Array(MAXN);

function lineSolve(clue, cells, n) {
  const k = clue.length;
  const stride = k + 1;
  prefEmpty[0] = 0;
  prefFilled[0] = 0;
  for (let i = 0; i < n; i++) {
    prefEmpty[i + 1] = prefEmpty[i] + (cells[i] === EMPTY ? 1 : 0);
    prefFilled[i + 1] = prefFilled[i] + (cells[i] === FILLED ? 1 : 0);
  }
  const blockClear = (s, len) => prefEmpty[s + len] - prefEmpty[s] === 0;

  if (k === 0) {
    for (let i = 0; i < n; i++) {
      if (cells[i] === FILLED) return { ok: false, placements: 0, forced: forcedOut };
      forcedOut[i] = cells[i] === UNKNOWN ? EMPTY : 0;
    }
    return { ok: true, placements: 1, forced: forcedOut };
  }

  // Forward pass: first j blocks inside the first i cells.
  F[0] = 1;
  for (let j = 1; j <= k; j++) F[j] = 0;
  for (let i = 1; i <= n; i++) {
    const base = i * stride;
    F[base] = F[base - stride] && cells[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (cells[i - 1] !== FILLED && F[base - stride + j]) v = 1;
      if (!v) {
        const len = clue[j - 1];
        if (i >= len && blockClear(i - len, len) && (i - len === 0 || cells[i - len - 1] !== FILLED)) {
          if (i - len === 0 ? j - 1 === 0 : F[(i - len - 1) * stride + (j - 1)]) v = 1;
        }
      }
      F[base + j] = v;
    }
  }
  if (!F[n * stride + k]) return { ok: false, placements: 0, forced: forcedOut };

  // Backward pass: blocks j..k-1 inside cells [i, n).
  B[n * stride + k] = 1;
  for (let j = 0; j < k; j++) B[n * stride + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * stride;
    B[base + k] = cells[i] !== FILLED && B[base + stride + k] ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = 0;
      if (cells[i] !== FILLED && B[base + stride + j]) v = 1;
      if (!v) {
        const len = clue[j];
        if (i + len <= n && blockClear(i, len) && (i + len === n || cells[i + len] !== FILLED)) {
          if (i + len === n ? j + 1 === k : B[(i + len + 1) * stride + (j + 1)]) v = 1;
        }
      }
      B[base + j] = v;
    }
  }

  // Which cells can be filled, and which can be empty. The fillable range
  // of each valid block start is marked with a difference array (signed, so
  // a closing decrement is -1), then a single prefix sum recovers canFill.
  canFill.fill(0, 0, n);
  canEmpty.fill(0, 0, n);
  diffArr.fill(0, 0, n + 1);
  for (let p = 0; p < n; p++) {
    for (let j = 0; j <= k; j++) {
      if (F[p * stride + j] && B[(p + 1) * stride + j]) {
        canEmpty[p] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= n; s++) {
      if (!blockClear(s, len)) continue;
      if (s > 0 && cells[s - 1] === FILLED) continue;
      if (!(s === 0 ? j === 0 : F[(s - 1) * stride + j])) continue;
      if (!(s + len === n ? j + 1 === k : cells[s + len] !== FILLED && B[(s + len + 1) * stride + (j + 1)])) continue;
      diffArr[s]++;
      diffArr[s + len]--;
    }
  }
  {
    let run = 0;
    for (let p = 0; p < n; p++) {
      run += diffArr[p];
      canFill[p] = run > 0 ? 1 : 0;
    }
  }

  for (let p = 0; p < n; p++) {
    if (canFill[p] && !canEmpty[p]) forcedOut[p] = FILLED;
    else if (canEmpty[p] && !canFill[p]) forcedOut[p] = EMPTY;
    else forcedOut[p] = 0;
  }
  const placements = countPlacements(clue, cells, n, k, stride, blockClear);
  return { ok: true, placements, forced: forcedOut };
}

// Number of consistent placements, capped at COUNT_CAP.
function countPlacements(clue, cells, n, k, stride, blockClear) {
  const cap = COUNT_CAP;
  C[0] = 1;
  for (let j = 1; j <= k; j++) C[j] = 0;
  for (let i = 1; i <= n; i++) {
    const base = i * stride;
    C[base] = cells[i - 1] !== FILLED ? C[base - stride] : 0;
    for (let j = 1; j <= k; j++) {
      let v = cells[i - 1] !== FILLED ? C[base - stride + j] : 0;
      const len = clue[j - 1];
      if (i >= len && blockClear(i - len, len) && (i - len === 0 || cells[i - len - 1] !== FILLED)) {
        const before = i - len === 0 ? (j - 1 === 0 ? 1 : 0) : C[(i - len - 1) * stride + (j - 1)];
        v += before;
      }
      C[base + j] = v > cap ? cap : v;
    }
  }
  return C[n * stride + k];
}

// Every consistent placement of a line, as a list of block starts, in
// deterministic leftmost-first order. Stops after `cap` placements; the
// caller only uses it when the count is small.
function enumeratePlacements(clue, cells, n, cap) {
  const k = clue.length;
  const out = [];
  const starts = new Array(k);
  const suffixLen = new Array(k + 1).fill(0);
  for (let j = k - 1; j >= 0; j--) suffixLen[j] = suffixLen[j + 1] + clue[j];
  const blockClear = (s, len) => {
    for (let p = s; p < s + len; p++) if (cells[p] === EMPTY) return false;
    return true;
  };
  const gapClear = (a, b) => {
    for (let p = a; p < b; p++) if (cells[p] === FILLED) return false;
    return true;
  };
  function rec(j, pos) {
    if (out.length >= cap) return;
    if (j === k) {
      const tail = k === 0 ? 0 : starts[k - 1] + clue[k - 1];
      if (gapClear(tail, n)) out.push(starts.slice());
      return;
    }
    const len = clue[j];
    const maxStart = n - (suffixLen[j] + (k - 1 - j));
    // The gap before this block starts at the separator cell right after
    // the previous block (pos - 1), not at pos: that separator must also
    // not be filled, or the previous block would run into this one.
    const gapStart = j === 0 ? 0 : pos - 1;
    for (let s = pos; s <= maxStart; s++) {
      if (!blockClear(s, len)) continue;
      if (s > 0 && cells[s - 1] === FILLED) continue;
      if (!gapClear(gapStart, s)) continue;
      starts[j] = s;
      rec(j + 1, s + len + 1);
      if (out.length >= cap) return;
    }
  }
  rec(0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point
//
// `cache` holds the last placement count per line (-1 = unknown); it is
// kept per search path (saved and restored around recursive calls) and is
// only a branching heuristic — every decision is re-derived from the grid.
// A null cache means "do not read or write the cache" (probe trials).
// `initial` is the dirty set to start from: null for every line, or a list
// of [isRow, index] pairs.
// ---------------------------------------------------------------------------

const colBuf = new Int8Array(MAXN);

function propagate(grid, width, height, rows, cols, budget, cache, initial) {
  const dirtyRows = new Uint8Array(height);
  const dirtyCols = new Uint8Array(width);
  const queue = [];
  const pushLine = (isRow, idx) => {
    if (isRow) {
      if (!dirtyRows[idx]) { dirtyRows[idx] = 1; queue.push(1, idx); }
    } else if (!dirtyCols[idx]) {
      dirtyCols[idx] = 1;
      queue.push(0, idx);
    }
  };
  if (initial === null) {
    for (let y = 0; y < height; y++) pushLine(true, y);
    for (let x = 0; x < width; x++) pushLine(false, x);
  } else {
    for (const [isRow, idx] of initial) pushLine(isRow, idx);
  }
  let unknown = 0;
  for (let i = 0; i < width * height; i++) if (grid[i] === UNKNOWN) unknown++;

  while (queue.length > 0) {
    const idx = queue.pop();
    const isRow = queue.pop();
    let cells;
    let n;
    let clue;
    if (isRow) {
      dirtyRows[idx] = 0;
      n = width;
      clue = rows[idx];
      cells = grid.subarray(idx * width, (idx + 1) * width);
    } else {
      dirtyCols[idx] = 0;
      n = height;
      clue = cols[idx];
      for (let y = 0; y < height; y++) colBuf[y] = grid[y * width + idx];
      cells = colBuf;
    }
    // A line with no unknown cells is already decided; re-solving it
    // cannot force anything — but its decided cells must still satisfy
    // the clue (a crossing line may have forced its last cell into a
    // value that breaks it), so verify it directly before skipping.
    let hasUnknown = false;
    for (let p = 0; p < n; p++) if (cells[p] === UNKNOWN) { hasUnknown = true; break; }
    if (!hasUnknown) {
      if (!lineMatches(clue, cells, n)) return { status: "contradiction", unknown };
      if (cache) {
        if (isRow) cache.row[idx] = 1;
        else cache.col[idx] = 1;
      }
      continue;
    }
    const res = lineSolve(clue, cells, n);
    budget.lines++;
    if (budget.lines > budget.limit) return { status: "budget", unknown };
    if (!res.ok) return { status: "contradiction", unknown };
    if (cache) {
      if (isRow) cache.row[idx] = res.placements;
      else cache.col[idx] = res.placements;
    }
    const forced = res.forced;
    for (let p = 0; p < n; p++) {
      const v = forced[p];
      if (v === 0) continue;
      const x = isRow ? p : idx;
      const y = isRow ? idx : p;
      const gi = y * width + x;
      if (grid[gi] === UNKNOWN) {
        grid[gi] = v;
        unknown--;
        // Note: the cached placement count of the line just solved (and
        // of the crossing lines) is now an upper bound on the true count
        // — forcing cells can only remove placements, never add any — so
        // it stays usable as a branching heuristic and is refreshed the
        // next time the line is solved. Do not invalidate it here: that
        // made bestLine re-solve every line that had just forced a cell.
        pushLine(true, y);
        pushLine(false, x);
      } else if (grid[gi] !== v) {
        return { status: "contradiction", unknown };
      }
    }
  }
  return { status: unknown === 0 ? "solved" : "stalled", unknown };
}

// The least ambiguous line with unknown cells, from the cache. A line
// whose count is unknown is treated as highly ambiguous (it is re-solved
// the next time propagation touches it); no line is solved here, so this
// scan is cheap. Returns null when every line is decided.
function bestLine(grid, width, height, rows, cols, cache) {
  let best = null;
  const consider = (isRow, idx, n, getCell) => {
    let hasUnknown = false;
    for (let p = 0; p < n; p++) if (getCell(p) === UNKNOWN) { hasUnknown = true; break; }
    if (!hasUnknown) return;
    let placements = isRow ? cache.row[idx] : cache.col[idx];
    if (placements < 0) placements = COUNT_CAP;
    if (best === null || placements < best.placements) {
      best = { type: "line", isRow, idx, placements };
    }
  };
  for (let y = 0; y < height; y++) {
    consider(true, y, width, (p) => grid[y * width + p]);
    if (best !== null && best.placements <= 2) return best;
  }
  for (let x = 0; x < width; x++) {
    consider(false, x, height, (p) => grid[p * width + x]);
    if (best !== null && best.placements <= 2) return best;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Probing: single-cell lookahead
//
// For unknown cells of the least ambiguous line, try both values with full
// propagation on a copy. A value that contradicts forces the other one; a
// trial that solves the puzzle is the answer. Returns forced cells, a
// possible solution, a contradiction, and the most constraining cell for
// branching when nothing was forced.
// ---------------------------------------------------------------------------

function probe(grid, width, height, rows, cols, budget, branch) {
  const cells = [];
  if (branch.isRow) {
    const y = branch.idx;
    for (let x = 0; x < width && cells.length < PROBE_MAX_CELLS; x++) {
      if (grid[y * width + x] === UNKNOWN) cells.push([x, y]);
    }
  } else {
    const x = branch.idx;
    for (let y = 0; y < height && cells.length < PROBE_MAX_CELLS; y++) {
      if (grid[y * width + x] === UNKNOWN) cells.push([x, y]);
    }
  }
  const forced = [];
  let bestCell = null;
  let bestScore = -1;
  let solvedGrid = null;
  let totalUnknown = 0;
  for (let i = 0; i < width * height; i++) if (grid[i] === UNKNOWN) totalUnknown++;
  for (const [x, y] of cells) {
    const gi = y * width + x;
    let filledUnknown = -1;
    let emptyUnknown = -1;
    let filledSolved = null;
    let emptySolved = null;
    for (const value of [FILLED, EMPTY]) {
      if (budget.lines > budget.limit) return { forced, contradiction: false, bestCell, solvedGrid, budgetHit: true };
      const trial = grid.slice();
      trial[gi] = value;
      const res = propagate(trial, width, height, rows, cols, budget, null, [[true, y], [false, x]]);
      if (res.status === "budget") {
        return { forced, contradiction: false, bestCell, solvedGrid, budgetHit: true };
      }
      if (res.status === "contradiction") {
        if (value === FILLED) filledUnknown = -2;
        else emptyUnknown = -2;
      } else if (res.status === "solved") {
        if (value === FILLED) { filledUnknown = 0; filledSolved = trial; }
        else { emptyUnknown = 0; emptySolved = trial; }
      } else {
        if (value === FILLED) filledUnknown = res.unknown;
        else emptyUnknown = res.unknown;
      }
    }
    if (filledUnknown === -2 && emptyUnknown === -2) {
      return { forced, contradiction: true, bestCell, solvedGrid };
    }
    if (filledUnknown === -2) forced.push([x, y, EMPTY]);
    else if (emptyUnknown === -2) forced.push([x, y, FILLED]);
    if (filledSolved) { solvedGrid = filledSolved; return { forced, contradiction: false, bestCell, solvedGrid }; }
    if (emptySolved) { solvedGrid = emptySolved; return { forced, contradiction: false, bestCell, solvedGrid }; }
    if (filledUnknown >= 0 && emptyUnknown >= 0) {
      const score = Math.min(totalUnknown - filledUnknown, totalUnknown - emptyUnknown);
      if (score > bestScore) {
        bestScore = score;
        bestCell = { x, y, filledFirst: filledUnknown <= emptyUnknown };
      }
    }
  }
  return { forced, contradiction: false, bestCell, solvedGrid };
}


// ---------------------------------------------------------------------------
// Full probing: every unknown cell tried both ways
//
// One pass tries every unknown cell filled and empty, each trial running
// full propagation on a copy. A value that contradicts forces the other;
// cells both trials agree on are forced too; a trial that completes the
// grid is the answer. All cells forced in a pass are entailed by the grid
// as it stood at the start of the pass, so they are applied together and
// the grid is re-propagated, then passes repeat to a fixed point. This is
// the published fully-probing method (line solving + probing + backtracking,
// as in pbnsolve / the tournament solvers): on the 40-50 tier it collapses
// ~1,900 unknown cells to ~25 in one pass, where line solving alone stalls.
// ---------------------------------------------------------------------------

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

function probeFull(grid, width, height, rows, cols, budget) {
  let bestCell = null;
  let bestScore = -1;
  // Passes repeat until a full pass over the unknown cells moves nothing.
  // The grid is enriched as the pass goes: a trial that contradicts lets
  // the surviving trial's whole propagated grid be adopted (every cell in
  // it is entailed once the contradicted value is ruled out), and cells
  // both trials agree on are set and re-propagated at once, so each later
  // trial in the same pass already sees the earlier forcing. Probing every
  // cell against the stale starting grid instead forces almost nothing.
  for (let moved = true; moved; ) {
    moved = false;
    const totalUnknown = countUnknown(grid);
    if (totalUnknown === 0) return { status: "solved", bestCell };
    for (let gi = 0; gi < width * height; gi++) {
      if (grid[gi] !== UNKNOWN) continue;
      const x = gi % width;
      const y = (gi / width) | 0;
      const trials = [];
      let budgetHit = false;
      for (const value of [FILLED, EMPTY]) {
        if (budget.lines > budget.limit) { budgetHit = true; break; }
        const trial = grid.slice();
        trial[gi] = value;
        const res = propagate(trial, width, height, rows, cols, budget, null, [[true, y], [false, x]]);
        if (res.status === "budget") { budgetHit = true; break; }
        if (res.status === "contradiction") trials.push({ value, status: "contradiction", unknown: -2, grid: null });
        else if (res.status === "solved") trials.push({ value, status: "solved", unknown: 0, grid: trial });
        else trials.push({ value, status: "stalled", unknown: res.unknown, grid: trial });
      }
      if (budgetHit) return { status: "budget", bestCell };
      if (trials.length < 2) return { status: "budget", bestCell };
      const [a, b] = trials;
      if (a.status === "contradiction" && b.status === "contradiction") {
        return { status: "contradiction", bestCell };
      }
      if (a.status === "solved") return { status: "solved", solvedGrid: a.grid, bestCell };
      if (b.status === "solved") return { status: "solved", solvedGrid: b.grid, bestCell };
      let changed = false;
      if (a.status === "contradiction") {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === "contradiction") {
        grid.set(a.grid);
        changed = true;
      } else {
        const dirty = [];
        for (let j = 0; j < width * height; j++) {
          if (grid[j] === UNKNOWN && a.grid[j] !== UNKNOWN && a.grid[j] === b.grid[j]) {
            grid[j] = a.grid[j];
            dirty.push([true, (j / width) | 0], [false, j % width]);
            changed = true;
          }
        }
        if (changed) {
          const prop = propagate(grid, width, height, rows, cols, budget, null, dirty);
          if (prop.status === "solved") return { status: "solved", bestCell };
          if (prop.status !== "stalled") return { status: prop.status, bestCell };
        }
      }
      if (changed) moved = true;
      if (a.status === "stalled" && b.status === "stalled") {
        const score = Math.min(totalUnknown - a.unknown, totalUnknown - b.unknown);
        if (score > bestScore) {
          bestScore = score;
          bestCell = { x, y, filledFirst: a.unknown <= b.unknown };
        }
      }
    }
  }
  return { status: "stalled", bestCell };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function applyPlacement(grid, width, height, branch, starts, clue) {
  if (branch.isRow) {
    const y = branch.idx;
    const base = y * width;
    for (let p = 0; p < width; p++) grid[base + p] = EMPTY;
    for (let j = 0; j < starts.length; j++) {
      for (let p = starts[j]; p < starts[j] + clue[j]; p++) grid[base + p] = FILLED;
    }
  } else {
    const x = branch.idx;
    for (let p = 0; p < height; p++) grid[p * width + x] = EMPTY;
    for (let j = 0; j < starts.length; j++) {
      for (let p = starts[j]; p < starts[j] + clue[j]; p++) grid[p * width + x] = FILLED;
    }
  }
}

function search(grid, width, height, rows, cols, budget, cache, initial, depth = 0) {
  if (budget.lines > budget.limit) return null;
  const prop = propagate(grid, width, height, rows, cols, budget, cache, initial);
  if (prop.status === "contradiction" || prop.status === "budget") return null;
  if (prop.status === "solved") return grid;

  // Root node only: one full-probing pass. It collapses the 40-50 tier to
  // a handful of unknown cells; a puzzle it leaves with >1000 unknowns
  // (the 60-70 tier: line solving forces almost nothing there) is given
  // up at once instead of burning the wall on a hopeless tree.
  if (depth === 0) {
    const pr = probeFull(grid, width, height, rows, cols, budget);
    if (pr.solvedGrid) return pr.solvedGrid;
    if (pr.status === "contradiction" || pr.status === "budget") return null;
    if (pr.status === "solved") return grid;
    if (countUnknown(grid) > GIVE_UP_UNKNOWN) return null;
    const branch = bestLine(grid, width, height, rows, cols, cache);
    if (branch === null) return null;
    if (branch.placements <= MAX_LINE_BRANCH) {
      return branchLine(grid, width, height, rows, cols, budget, cache, branch, depth);
    }
    if (pr.bestCell) {
      return branchCell(grid, width, height, rows, cols, budget, cache, pr.bestCell, depth);
    }
    return branchLine(grid, width, height, rows, cols, budget, cache, branch, depth);
  }

  const branch = bestLine(grid, width, height, rows, cols, cache);
  if (branch === null) return null;

  // Whole-line branching is strong while placements are few.
  if (branch.placements <= PROBE_MIN_PLACEMENTS) {
    return branchLine(grid, width, height, rows, cols, budget, cache, branch, depth);
  }

  // Otherwise probe first: lookahead may force cells for free, and it
  // names the most constraining cell when it forces nothing.
  const res = probe(grid, width, height, rows, cols, budget, branch);
  if (res.budgetHit) return null;
  if (res.solvedGrid) return res.solvedGrid;
  if (res.contradiction) return null;
  if (res.forced.length > 0) {
    const dirty = [];
    for (const [x, y, v] of res.forced) {
      grid[y * width + x] = v;
      dirty.push([true, y], [false, x]);
    }
    return search(grid, width, height, rows, cols, budget, cache, dirty, depth + 1);
  }
  if (branch.placements <= MAX_LINE_BRANCH) {
    return branchLine(grid, width, height, rows, cols, budget, cache, branch, depth);
  }
  if (res.bestCell) {
    return branchCell(grid, width, height, rows, cols, budget, cache, res.bestCell, depth);
  }
  // No probe cell scored (should not happen): fall back to the first
  // unknown cell of the branch line.
  let cx = -1;
  let cy = -1;
  if (branch.isRow) {
    cy = branch.idx;
    for (let x = 0; x < width; x++) if (grid[cy * width + x] === UNKNOWN) { cx = x; break; }
  } else {
    cx = branch.idx;
    for (let y = 0; y < height; y++) if (grid[y * width + cx] === UNKNOWN) { cy = y; break; }
  }
  return branchCell(grid, width, height, rows, cols, budget, cache, { x: cx, y: cy, filledFirst: true }, depth);
}

function branchLine(grid, width, height, rows, cols, budget, cache, branch, depth = 0) {
  const clue = branch.isRow ? rows[branch.idx] : cols[branch.idx];
  const n = branch.isRow ? width : height;
  const cells = new Int8Array(n);
  if (branch.isRow) {
    cells.set(grid.subarray(branch.idx * width, (branch.idx + 1) * width));
  } else {
    for (let y = 0; y < height; y++) cells[y] = grid[y * width + branch.idx];
  }
  // Re-derive the count from the current grid: the cached count is an
  // upper bound from before this line's cells were forced.
  const check = lineSolve(clue, cells, n);
  if (!check.ok) return null;
  if (check.placements > MAX_LINE_BRANCH) return null;
  const placements = enumeratePlacements(clue, cells, n, MAX_LINE_BRANCH + 1);
  const savedRow = cache.row.slice();
  const savedCol = cache.col.slice();
  for (const starts of placements) {
    const next = grid.slice();
    applyPlacement(next, width, height, branch, starts, clue);
    const initial = [];
    if (branch.isRow) {
      for (let x = 0; x < width; x++) initial.push([false, x]);
    } else {
      for (let y = 0; y < height; y++) initial.push([true, y]);
    }
    const solved = search(next, width, height, rows, cols, budget, cache, initial, depth + 1);
    if (solved) return solved;
    cache.row.set(savedRow);
    cache.col.set(savedCol);
    if (budget.lines > budget.limit) return null;
  }
  return null;
}

function branchCell(grid, width, height, rows, cols, budget, cache, cell, depth = 0) {
  const order = cell.filledFirst ? [FILLED, EMPTY] : [EMPTY, FILLED];
  const savedRow = cache.row.slice();
  const savedCol = cache.col.slice();
  for (const value of order) {
    const next = grid.slice();
    next[cell.y * width + cell.x] = value;
    const solved = search(next, width, height, rows, cols, budget, cache, [[true, cell.y], [false, cell.x]], depth + 1);
    if (solved) return solved;
    cache.row.set(savedRow);
    cache.col.set(savedCol);
    if (budget.lines > budget.limit) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// One puzzle
// ---------------------------------------------------------------------------

function solvePuzzle(puzzle, budget) {
  const { width, height, rows, cols } = puzzle;
  const grid = new Int8Array(width * height);
  const cache = {
    row: new Int32Array(height).fill(-1),
    col: new Int32Array(width).fill(-1),
  };
  const solved = search(grid, width, height, rows, cols, budget, cache, null);
  const out = solved ?? grid;
  const lines = [];
  for (let y = 0; y < height; y++) {
    let line = "";
    for (let x = 0; x < width; x++) {
      line += out[y * width + x] === FILLED ? "#" : ".";
    }
    lines.push(line);
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Entry point: every instance under the input dir, in sorted order.
// ---------------------------------------------------------------------------

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  const totalBudget = { lines: 0, limit: LINES_LIMIT_TOTAL };
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, "puzzle.txt"), "utf8");
    const puzzle = parsePuzzle(text);
    const budget = {
      lines: 0,
      // Every puzzle gets at least a small search budget even when the
      // total cap is nearly spent, so a late puzzle still gets its
      // propagation pass and a short search instead of an empty grid.
      limit: Math.max(MIN_REMAINING_PER_PUZZLE, Math.min(LINES_LIMIT_PER_PUZZLE, Math.max(0, LINES_LIMIT_TOTAL - totalBudget.lines))),
    };
    let solution;
    try {
      solution = solvePuzzle(puzzle, budget);
    } catch {
      // Never fail the run on one puzzle: answer with an empty grid.
      solution = Array.from({ length: puzzle.height }, () => ".".repeat(puzzle.width)).join("\n") + "\n";
    }
    totalBudget.lines += budget.lines;
    const dir = join(OUTPUT_DIR, id);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    const file = join(dir, "solution.txt");
    writeFileSync(file, solution, "utf8");
    chmodSync(file, 0o644);
    if (process.env.NONOGRAM_DEBUG === "1") {
      console.error(`${id}: ${puzzle.width}x${puzzle.height} lines=${budget.lines}`);
    }
  }
  if (process.env.NONOGRAM_DEBUG === "1") {
    console.error(`total lines=${totalBudget.lines}`);
  }
}

main();
