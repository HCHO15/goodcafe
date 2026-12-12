// 穴埋め用家具（生徒誘引効果なし）の配置計算。
// 絆効率の最適化とは無関係に、最後に残った空きマスを「個数の合計が最小」になるよう長方形で埋める。
export const FILLER_SHAPES = [[4, 3], [3, 4], [3, 2], [2, 3], [2, 2], [1, 1]];
const PIECE_COST = 1000; // 個数を最優先で減らす。同数なら1×1が少ない方を選ぶ。
const NODE_LIMIT = 100000;

/**
 * blocked[y][x] が true のマス（家具・設置済み・ポップアップ用空きマス）以外を、長方形で隙間なく埋める。
 * 返り値: { pieces: [{x,y,width,height}], optimal }
 */
export function planGapFillers(blocked, size = 20) {
  const filled = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => Boolean(blocked[y]?.[x])));
  const pieces = [];
  const seen = new Set();
  // 連結した空き領域ごとに解く（領域が小さいほど厳密解を出しやすい）。
  for (let y0 = 0; y0 < size; y0++) for (let x0 = 0; x0 < size; x0++) {
    if (filled[y0][x0] || seen.has(y0 * size + x0)) continue;
    const cells = [];
    const stack = [[x0, y0]];
    seen.add(y0 * size + x0);
    while (stack.length) {
      const [x, y] = stack.pop();
      cells.push([x, y]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || filled[ny][nx] || seen.has(ny * size + nx)) continue;
        seen.add(ny * size + nx);
        stack.push([nx, ny]);
      }
    }
    pieces.push(...solveRegion(cells, size));
  }
  return { pieces: pieces.map(p => ({ x: p.x, y: p.y, width: p.width, height: p.height })), optimal: pieces.every(p => p.optimal !== false) };
}

function solveRegion(cells, size) {
  const inRegion = new Uint8Array(size * size);
  for (const [x, y] of cells) inRegion[y * size + x] = 1;
  const order = cells.map(([x, y]) => y * size + x).sort((a, b) => a - b);
  const fits = (covered, x, y, w, h) => {
    if (x + w > size || y + h > size) return false;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = (y + j) * size + x + i;
      if (!inRegion[k] || covered[k]) return false;
    }
    return true;
  };
  const mark = (covered, x, y, w, h, v) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) covered[(y + j) * size + x + i] = v;
  };
  const covered = new Uint8Array(size * size);
  const memo = new Map();
  let nodes = 0, exceeded = false;
  // 最小の未被覆マスは、必ず置く長方形の左上になる。
  function solve(start) {
    let idx = start;
    while (idx < order.length && covered[order[idx]]) idx++;
    if (idx >= order.length) return { cost: 0, shape: null };
    const pos = order[idx];
    const x = pos % size, y = Math.floor(pos / size);
    let key = String(pos) + ":";
    for (let k = pos; k < Math.min(size * size, pos + size * 3 + 4); k++) key += covered[k] ? "1" : "0";
    const hit = memo.get(key);
    if (hit) return hit;
    if (++nodes > NODE_LIMIT) { exceeded = true; return { cost: Infinity, shape: null }; }
    let best = { cost: Infinity, shape: null };
    for (const [w, h] of FILLER_SHAPES) {
      if (!fits(covered, x, y, w, h)) continue;
      mark(covered, x, y, w, h, 1);
      const rest = solve(idx + 1);
      mark(covered, x, y, w, h, 0);
      const cost = rest.cost + PIECE_COST + (w === 1 && h === 1 ? 1 : 0);
      if (cost < best.cost) best = { cost, shape: [w, h] };
    }
    if (!exceeded) memo.set(key, best);
    return best;
  }
  const result = solve(0);
  if (exceeded || !Number.isFinite(result.cost)) return greedyRegion(order, inRegion, size);
  // 復元
  const out = [];
  let idx = 0;
  while (true) {
    while (idx < order.length && covered[order[idx]]) idx++;
    if (idx >= order.length) break;
    const pos = order[idx];
    const x = pos % size, y = Math.floor(pos / size);
    const choice = solve(idx);
    const [w, h] = choice.shape;
    out.push({ x, y, width: w, height: h });
    mark(covered, x, y, w, h, 1);
  }
  return out;
}

// 領域が大きすぎて厳密に解けないときの代替（大きい長方形から順に詰める）。
function greedyRegion(order, inRegion, size) {
  const covered = new Uint8Array(size * size);
  const out = [];
  for (const pos of order) {
    if (covered[pos]) continue;
    const x = pos % size, y = Math.floor(pos / size);
    for (const [w, h] of FILLER_SHAPES) {
      let ok = x + w <= size && y + h <= size;
      for (let j = 0; ok && j < h; j++) for (let i = 0; ok && i < w; i++) {
        const k = (y + j) * size + x + i;
        if (!inRegion[k] || covered[k]) ok = false;
      }
      if (!ok) continue;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) covered[(y + j) * size + x + i] = 1;
      out.push({ x, y, width: w, height: h, optimal: false });
      break;
    }
  }
  return out;
}
