import { validateCafeLayout, CAFE_GRID_SIZE, POPUP_EMPTY_CELL_COUNT } from './cafe_data.js?v=57';
import { simulateCafeVisits, calculateDailyCafeExp, createVisitSurrogate } from './cafe_probability.js?v=57';

// 画面に出るエラーで、実際に動いているコードの版を確認できるようにする
const OPTIMIZER_VERSION = 'v14-fixed-objects';
const BOX_IDS = ['white', 'blue', 'orange', 'purple'];
const RANK_TO_BOX = { 初級: 'white', 中級: 'blue', 上級: 'orange', 最上級: 'purple' };

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function integerCount(value, label) {
  const count = value ?? 0;
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`${label}は0以上の整数にしてください。`);
  return count;
}

function buildInventoryRequests({ furnitureData, ownedCounts = {}, selectionBoxCounts = {}, enabledSelectionBoxes = {} }, targetIds) {
  const requests = [];
  const skippedUnits = [];
  const targetSet = new Set(targetIds);
  for (const item of furnitureData.furniture) {
    if (!(item.studentIds ?? []).some(id => targetSet.has(id))) continue;
    const owned = integerCount(ownedCounts[item.id], `${item.name}の所持数`);
    for (let i = 0; i < owned; i++) requests.push({ kind: 'owned', furnitureId: item.id });
  }

  const boxCounts = {};
  for (const boxId of BOX_IDS) {
    const enabled = enabledSelectionBoxes[boxId] !== false;
    boxCounts[boxId] = enabled ? integerCount(selectionBoxCounts[boxId], `${boxId}選択ボックス数`) : 0;
    if (!boxCounts[boxId]) continue;
    const candidates = furnitureData.furniture
      .filter(item => RANK_TO_BOX[item.rank] === boxId && (item.studentIds ?? []).some(id => targetSet.has(id)))
      .map(item => item.id);
    if (!candidates.length) {
      // No furniture of this rank matches the target students: report it instead of dropping it silently.
      for (let i = 0; i < boxCounts[boxId]; i++) {
        skippedUnits.push({
          furnitureId: null, source: 'selection-box', selectionBox: boxId,
          reason: '育成対象の生徒に対応する、このランクの家具がありません。'
        });
      }
      continue;
    }
    for (let i = 0; i < boxCounts[boxId]; i++) requests.push({ kind: 'selection-box', selectionBox: boxId, candidates });
  }
  return { requests, boxCounts, skippedUnits };
}

function furnitureArea(item) {
  return Math.max(1, item.width * item.height);
}

/**
 * 「現在のカフェ」で設置済みとして入力されたオブジェクトを、動かせない疑似家具として扱う。
 * 各オブジェクトは、対象に選んだ生徒ぜんいんに対応する家具1個として数える。
 * fixedObjects = [[{x,y,width,height,studentIds}...] (1号店), [...] (2号店)]
 */
function buildFixedContext(cafeData, furnitureData, fixedObjects) {
  const perStore = [[], []];
  const output = [[], []];
  const pseudo = [];
  const size = CAFE_GRID_SIZE;
  for (const storeIndex of [0, 1]) {
    const list = Array.isArray(fixedObjects?.[storeIndex]) ? fixedObjects[storeIndex] : [];
    const occupied = new Set();
    let eligibleBlocked = 0;
    list.forEach((object, k) => {
      const { x, y, width, height } = object ?? {};
      const isPopup = object?.kind === 'popup';
      const label = isPopup ? `${storeIndex + 1}号店の生徒用空きマス` : `${storeIndex + 1}号店の設置済みオブジェクト${k + 1}`;
      if (isPopup && (!Number.isInteger(x) || !Number.isInteger(y) || y < 1 || x < 0 || x + width > size - 1 || y + height > size)) {
        throw new RangeError(`${label}は、上辺と右辺を除く場所に指定してください。`);
      }
      if (![x, y, width, height].every(Number.isInteger) || width < 1 || height < 1 || x < 0 || y < 0 || x + width > size || y + height > size) {
        throw new RangeError(`${label}が盤面の範囲外です。`);
      }
      for (let yy = y; yy < y + height; yy++) for (let xx = x; xx < x + width; xx++) {
        const key = `${xx},${yy}`;
        if (occupied.has(key)) throw new RangeError(`${label}が他のオブジェクトと重なっています。`);
        occupied.add(key);
        if (!isPopup && yy >= 1 && xx <= size - 2) eligibleBlocked++;
      }
      const studentIds = [...new Set((object.studentIds ?? []).filter(id => cafeData.studentsById.has(id)))];
      const item = {
        id: isPopup ? `fixed_s${storeIndex + 1}_popup${k + 1}` : `fixed_s${storeIndex + 1}_${k + 1}`,
        popupBlock: isPopup,
        name: isPopup ? '生徒用空きマス' : '設置済みオブジェクト',
        rank: '設置済み',
        type: '設置済み',
        width, height,
        rotatable: false,
        wallRequired: false,
        wallEdges: [],
        wallAlignedSideLength: null,
        studentIds,
        studentNames: studentIds.map(id => cafeData.studentsById.get(id).studentName),
        unresolvedStudentNames: [],
        fixedPosition: { x, y }
      };
      pseudo.push(item);
      perStore[storeIndex].push(item);
      if (!isPopup) output[storeIndex].push({ x, y, width, height, studentIds });
    });
    if ((size - 1) * (size - 1) - eligibleBlocked < POPUP_EMPTY_CELL_COUNT) {
      throw new RangeError(`${storeIndex + 1}号店の設置済みオブジェクトが多すぎて、ポップアップ用の空きマス${POPUP_EMPTY_CELL_COUNT}個を確保できません。`);
    }
  }
  if (!pseudo.length) return { cafeData, furnitureData, perStore, output };
  const furnitureById = new Map(cafeData.furnitureById);
  for (const item of pseudo) {
    furnitureById.set(item.id, { ...item, linkedStudents: item.studentIds.map(id => cafeData.studentsById.get(id)) });
  }
  return {
    cafeData: { ...cafeData, furniture: [...cafeData.furniture, ...pseudo], furnitureById },
    furnitureData: { ...furnitureData, furniture: [...furnitureData.furniture, ...pseudo] },
    perStore,
    output
  };
}

function newGrid() {
  const grid = Array.from({ length: CAFE_GRID_SIZE }, () => Array(CAFE_GRID_SIZE).fill(false));
  grid.freeInterior = (CAFE_GRID_SIZE - 1) * (CAFE_GRID_SIZE - 1);
  return grid;
}

function createEmptyStoreState() {
  const grid = newGrid();
  return {
    grid,
    placements: [],
    area: 0
  };
}

/**
 * Jointly chooses furniture, store and an actually free position.
 * A unit is never assigned to a store before its footprint has been checked.
 */
function planAndPlaceStores(requests, furnitureById, surrogate, random, population, fixedItems = [[], []]) {
  const states = [createEmptyStoreState(), createEmptyStoreState()];
  const surrogateStores = [surrogate.newStore(), surrogate.newStore()];
  const populationStores = [population.surrogate.newStore(), population.surrogate.newStore()];
  // 設置済みオブジェクトは最初に置き、対象生徒の家具として数える。
  fixedItems.forEach((items, storeIndex) => {
    for (const item of items) {
      const state = states[storeIndex];
      mark(state.grid, item.fixedPosition.x, item.fixedPosition.y, item.width, item.height, item.id);
      state.placements.push({ furnitureId: item.id, x: item.fixedPosition.x, y: item.fixedPosition.y, rotation: 0, inventorySource: 'fixed' });
      state.area += furnitureArea(item);
      surrogate.commit(surrogateStores, storeIndex, item);
      population.surrogate.commit(populationStores, storeIndex, item);
    }
  });
  const unplacedUnits = [];
  // Randomize a stable priority once per request. The previous comparator
  // sampled randomness during Array.sort, which is non-transitive and can
  // produce engine-dependent ordering. This keeps large items favored while
  // allowing materially different construction orders across search runs.
  const orderedRequests = requests.map((request, index) => {
    const ids = request.kind === 'owned' ? [request.furnitureId] : request.candidates;
    const maxArea = Math.max(0, ...ids.map(id => furnitureById.get(id)).filter(Boolean).map(furnitureArea));
    const priority = Math.log1p(maxArea) + (random() - 0.5) * 1.35;
    return { request, index, priority };
  }).sort((a, b) => b.priority - a.priority || a.index - b.index)
    .map(entry => entry.request);

  for (const request of orderedRequests) {
    const furnitureIds = request.kind === 'owned' ? [request.furnitureId] : request.candidates;
    let hasPositiveGain = false;
    let hasPlaceablePosition = false;
    let hasKnownFurniture = false;
    const options = [];
    for (const furnitureId of furnitureIds) {
      const item = furnitureById.get(furnitureId);
      if (!item) continue;
      hasKnownFurniture = true;
      const storeCandidates = Number.isInteger(request.preferredStoreIndex)
        ? [request.preferredStoreIndex] : [0, 1];
      for (const storeIndex of storeCandidates) {
        const state = states[storeIndex];
        const gain = surrogate.gain(surrogateStores, storeIndex, item);
        if (gain <= 1e-9) continue;
        hasPositiveGain = true;
        const positions = candidatePositions(item)
          .filter(candidate => canOccupy(state.grid, candidate.x, candidate.y, candidate.width, candidate.height));
        if (!positions.length) continue;
        hasPlaceablePosition = true;
        options.push({ item, furnitureId, storeIndex, gain, positions });
      }
    }

    // 育成対象への効果がほぼ同じ（0.2%以内）候補が複数あるときは、育成対象以外の生徒に訪問が集中しない方を選ぶ。
    let best = null;
    if (options.length) {
      const maxGain = Math.max(...options.map(o => o.gain));
      const tied = options.filter(o => o.gain >= maxGain - Math.max(1e-6, maxGain * 0.002));
      let chosen = tied[0];
      if (tied.length > 1) {
        for (const option of tied) {
          option.concentration = nonTargetConcentration(population, population.surrogate.studentVisitsAfter(populationStores, option.storeIndex, option.item));
        }
        const minConcentration = Math.min(...tied.map(o => o.concentration));
        const pool = tied.filter(o => o.concentration <= minConcentration + 1e-6);
        chosen = pool[0];
        let bestValue = -Infinity;
        for (const option of pool) {
          const state = states[option.storeIndex];
          const v = option.gain / (1 + furnitureArea(option.item) * 0.0008 + state.area * 0.000015) + random() * 0.00002;
          if (v > bestValue) { bestValue = v; chosen = option; }
        }
      }
      const state = states[chosen.storeIndex];
      for (const position of chosen.positions) {
        const contact = countContact(state.grid, position.x, position.y, position.width, position.height, chosen.item.id);
        const compactness = contact.total * 0.12 + contact.same * 0.3;
        const value = compactness * 0.0008 + random() * 0.00002;
        if (!best || value > best.value) best = { value, item: chosen.item, furnitureId: chosen.furnitureId, storeIndex: chosen.storeIndex, position };
      }
    }

    if (!best) {
      unplacedUnits.push({
        furnitureId: request.kind === 'owned' ? request.furnitureId : null,
        source: request.kind,
        // 追加の効果が無いだけの家具は、最後に「空きマス埋め」の候補として再検討する
        noGain: hasKnownFurniture && !hasPositiveGain,
        candidates: furnitureIds,
        ...(request.selectionBox ? { selectionBox: request.selectionBox } : {}),
        reason: !hasKnownFurniture
          ? '家具データに該当する候補がありません。'
          : !hasPositiveGain
            ? '育成対象への追加の効果がありません（対応する生徒の家具が各店舗で上限の4個に達しているか、対象外の生徒への誘引が増えて対象の訪問率が下がります）。'
            : !hasPlaceablePosition
              ? '両店舗に配置可能な空き領域がありません。'
              : '配置候補を確定できませんでした。'
      });
      continue;
    }

    const state = states[best.storeIndex];
    const position = best.position;
    mark(state.grid, position.x, position.y, position.width, position.height, best.item.id);
    state.placements.push({
      furnitureId: best.item.id,
      x: position.x,
      y: position.y,
      rotation: position.rotation,
      inventorySource: request.kind,
      ...(request.selectionBox ? { selectionBox: request.selectionBox } : {}),
      ...(position.wallEdge ? { wallEdge: position.wallEdge } : {})
    });
    state.area += furnitureArea(best.item);
    surrogate.commit(surrogateStores, best.storeIndex, best.item);
    population.surrogate.commit(populationStores, best.storeIndex, best.item);
  }

  return {
    store1: { placements: states[0].placements, popupEmptyCells: choosePopupCells(states[0].grid) },
    store2: { placements: states[1].placements, popupEmptyCells: choosePopupCells(states[1].grid) },
    unplacedUnits
  };
}

/** 育成対象以外の生徒への訪問の集中度（訪問確率の2乗和）。小さいほど、特定の生徒に偏っていない。 */
function nonTargetConcentration(population, visits) {
  let sum = 0;
  for (let i = 0; i < visits.length; i++) if (!population.isTarget[i]) sum += visits[i] * visits[i];
  return sum;
}

function dimensions(item, rotation, wallEdge) {
  if (item.wallRequired) {
    const longSide = Math.max(item.width, item.height);
    const shortSide = Math.min(item.width, item.height);
    return wallEdge === 'right'
      ? { width: shortSide, height: longSide }
      : { width: longSide, height: shortSide };
  }
  return rotation === 90
    ? { width: item.height, height: item.width }
    : { width: item.width, height: item.height };
}

// 上辺・右辺を除く空きマスの数。ポップアップ用の6マスを必ず残すため、grid.freeInterior で管理する。
function interiorCells(x, y, width, height) {
  // ポップアップ用に使える（＝置けない）マス：上辺と右辺を除く全マス
  let n = 0;
  for (let yy = y; yy < y + height; yy++) {
    for (let xx = x; xx < x + width; xx++) {
      if (xx >= 0 && yy >= 1 && xx <= CAFE_GRID_SIZE - 2 && yy <= CAFE_GRID_SIZE - 1) n++;
    }
  }
  return n;
}

function canOccupy(grid, x, y, width, height) {
  if (x < 0 || y < 0 || x + width > CAFE_GRID_SIZE || y + height > CAFE_GRID_SIZE) return false;
  for (let yy = y; yy < y + height; yy++) {
    for (let xx = x; xx < x + width; xx++) if (grid[yy][xx]) return false;
  }
  // 置いた後もポップアップ用の空きマス（POPUP_EMPTY_CELL_COUNT個）が残ること
  return grid.freeInterior - interiorCells(x, y, width, height) >= POPUP_EMPTY_CELL_COUNT;
}

function mark(grid, x, y, width, height, value) {
  grid.freeInterior -= interiorCells(x, y, width, height);
  if (typeof value === 'string' && /_popup\d*$/.test(value)) {
    // ユーザーが指定した生徒用空きマス：指定したマス数ぶん（最大6）は、追加の空きを確保しなくてよい。
    const credit = Math.min(width * height, POPUP_EMPTY_CELL_COUNT - (grid.popupCredit ?? 0));
    grid.popupCredit = (grid.popupCredit ?? 0) + credit;
    grid.freeInterior += credit;
    grid.popupCells ??= [];
    for (let yy = y; yy < y + height; yy++) for (let xx = x; xx < x + width; xx++) grid.popupCells.push({ x: xx, y: yy });
  }
  for (let yy = y; yy < y + height; yy++) {
    for (let xx = x; xx < x + width; xx++) grid[yy][xx] = value;
  }
}

function countContact(grid, x, y, width, height, furnitureId) {
  let total = 0;
  let same = 0;
  for (let yy = y; yy < y + height; yy++) {
    for (let xx = x; xx < x + width; xx++) {
      for (const [nx, ny] of [[xx - 1, yy], [xx + 1, yy], [xx, yy - 1], [xx, yy + 1]]) {
        if (nx < 0 || ny < 0 || nx >= CAFE_GRID_SIZE || ny >= CAFE_GRID_SIZE) continue;
        if (!grid[ny][nx]) continue;
        total++;
        if (grid[ny][nx] === furnitureId) same++;
      }
    }
  }
  return { total, same };
}

function candidatePositions(item) {
  if (item.fixedPosition) return [{ x: item.fixedPosition.x, y: item.fixedPosition.y, width: item.width, height: item.height, rotation: 0 }];
  const candidates = [];
  const orientations = item.wallRequired
    ? ['top', 'right']
    : (item.rotatable ? [0, 90] : [0]);
  for (const orientation of orientations) {
    const wallEdge = item.wallRequired ? orientation : undefined;
    const rotation = item.wallRequired ? 0 : orientation;
    const size = dimensions(item, rotation, wallEdge);
    if (item.wallRequired && wallEdge === 'top') {
      for (let x = 0; x <= CAFE_GRID_SIZE - size.width; x++) candidates.push({ x, y: 0, width: size.width, height: size.height, rotation, wallEdge });
    } else if (item.wallRequired && wallEdge === 'right') {
      for (let y = 0; y <= CAFE_GRID_SIZE - size.height; y++) candidates.push({ x: CAFE_GRID_SIZE - size.width, y, width: size.width, height: size.height, rotation, wallEdge });
    } else {
      for (let y = 0; y <= CAFE_GRID_SIZE - size.height; y++) {
        for (let x = 0; x <= CAFE_GRID_SIZE - size.width; x++) candidates.push({ x, y, width: size.width, height: size.height, rotation });
      }
    }
  }
  return candidates;
}

function positionCost(grid, candidate, furnitureId, random) {
  const { total, same } = countContact(grid, candidate.x, candidate.y, candidate.width, candidate.height, furnitureId);
  // Tight packing is preferred; matching furniture receives an additional
  // adjacency bonus. Small jitter keeps equally good layouts diverse.
  return -total * 0.12 - same * 0.3 + random() * 0.35;
}

function createStoreLayout(units, furnitureById, random) {
  const grid = newGrid();
  const placements = [];
  const ordered = units.map((unit, index) => {
    const item = furnitureById.get(unit.furnitureId);
    const priority = Math.log1p(furnitureArea(item)) + (random() - 0.5) * 1.35 + (item.fixedPosition ? 1000 : 0);
    return { unit, index, priority };
  }).sort((a, b) => b.priority - a.priority || a.index - b.index)
    .map(entry => entry.unit);

  for (const unit of ordered) {
    const item = furnitureById.get(unit.furnitureId);
    const candidates = candidatePositions(item)
      .filter(candidate => canOccupy(grid, candidate.x, candidate.y, candidate.width, candidate.height))
      .map(candidate => ({ ...candidate, cost: positionCost(grid, candidate, item.id, random) }))
      .sort((a, b) => a.cost - b.cost);
    if (!candidates.length) continue;
    // Randomly select among the best few positions to preserve diversity
    // without sacrificing the packing/adjacency heuristic.
    const shortlist = candidates.slice(0, Math.min(6, candidates.length));
    const chosen = shortlist[Math.floor(random() * shortlist.length)];
    mark(grid, chosen.x, chosen.y, chosen.width, chosen.height, item.id);
    placements.push({
      furnitureId: item.id,
      x: chosen.x,
      y: chosen.y,
      rotation: chosen.rotation,
      inventorySource: unit.source,
      ...(unit.selectionBox ? { selectionBox: unit.selectionBox } : {}),
      ...(chosen.wallEdge ? { wallEdge: chosen.wallEdge } : {})
    });
  }
  return { placements, popupEmptyCells: choosePopupCells(grid) };
}

function measureVisualQuality(store, furnitureById) {
  const occupied = new Map();
  let sameFurnitureAdjacency = 0;
  let minX = CAFE_GRID_SIZE;
  let minY = CAFE_GRID_SIZE;
  let maxX = -1;
  let maxY = -1;
  for (const placement of store.placements) {
    const item = furnitureById.get(placement.furnitureId);
    const size = dimensions(item, placement.rotation ?? 0, placement.wallEdge);
    for (let y = placement.y; y < placement.y + size.height; y++) {
      for (let x = placement.x; x < placement.x + size.width; x++) {
        occupied.set(`${x},${y}`, item.id);
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
    }
  }
  for (const [key, id] of occupied) {
    const [x, y] = key.split(',').map(Number);
    if (occupied.get(`${x + 1},${y}`) === id) sameFurnitureAdjacency++;
    if (occupied.get(`${x},${y + 1}`) === id) sameFurnitureAdjacency++;
  }

  // Count isolated interior empty cells and disconnected free-space regions.
  const isFree = (x, y) => !occupied.has(`${x},${y}`);
  let isolatedEmptyCells = 0;
  const visited = new Set();
  let freeComponents = 0;
  for (let y = 1; y < CAFE_GRID_SIZE - 1; y++) {
    for (let x = 1; x < CAFE_GRID_SIZE - 1; x++) {
      if (!isFree(x, y)) continue;
      const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].filter(([nx, ny]) => isFree(nx, ny)).length;
      if (neighbors <= 1) isolatedEmptyCells++;
      const key = `${x},${y}`;
      if (visited.has(key)) continue;
      freeComponents++;
      const stack = [[x, y]];
      visited.add(key);
      while (stack.length) {
        const [cx, cy] = stack.pop();
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          const next = `${nx},${ny}`;
          if (nx < 1 || ny < 1 || nx >= CAFE_GRID_SIZE - 1 || ny >= CAFE_GRID_SIZE - 1 || visited.has(next) || !isFree(nx, ny)) continue;
          visited.add(next); stack.push([nx, ny]);
        }
      }
    }
  }
  const boundingArea = maxX < 0 ? 0 : (maxX - minX + 1) * (maxY - minY + 1);
  return {
    sameFurnitureAdjacency,
    isolatedEmptyCells,
    freeComponents,
    boundingArea,
    score: -Math.max(0, freeComponents - 1) * 100 - isolatedEmptyCells * 1 - boundingArea * 0.005 + sameFurnitureAdjacency * 0.1
  };
}

function compareVisualQuality(a, b) {
  const qa = a.visualQuality.score;
  const qb = b.visualQuality.score;
  if (qa !== qb) return qa > qb;
  return a.occupiedCells < b.occupiedCells;
}

function evaluateCandidate({ cafeData, targetIds, store1, store2, sampleCount, seed, touchesPerUpdate }) {
  const estimate = simulateCafeVisits({
    cafeData,
    store1Placements: store1.placements,
    store2Placements: store2.placements,
    sampleCount,
    seed
  });
  const targetSet = new Set(targetIds);
  const targetVisitWeight = estimate.students
    .filter(student => targetSet.has(student.studentId))
    .reduce((sum, student) => sum + student.totalVisitProbability, 0);
  const dailyExp = calculateDailyCafeExp(estimate, touchesPerUpdate).dailyExpectedExp;
  const score = estimate.students
    .filter(student => targetSet.has(student.studentId))
    .reduce((sum, student) => sum + student.totalVisitProbability, 0) *
      (touchesPerUpdate[0] + touchesPerUpdate[1]) * 15;
  return { score, targetVisitWeight, targetExpectedDailyExp: score, totalExpectedDailyExp: dailyExp, estimate };
}

// ---------- きれいな並び・空きマス埋め（位置は訪問確率に影響しないため、見た目のための処理） ----------
const FILL_TOLERANCE = 0.003; // 空きマス埋めで許す、育成対象の期待訪問数の減少（現在値に対する割合）

/** 空きマス（家具のないマス）の評価用。島（つながっていない空き領域）の数と、下4行の外にある空きマスの数。 */
const GAP_BOTTOM_ROWS = 4;
function gapStats(grid) {
  const N = CAFE_GRID_SIZE;
  const seen = Array.from({ length: N }, () => Array(N).fill(false));
  let components = 0;
  let free = 0;
  let outsideBottom = 0;
  let outsideBottom2 = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (grid[y][x]) continue;
    free++;
    if (y < N - GAP_BOTTOM_ROWS) outsideBottom++;
    if (y < N - 2) outsideBottom2++;
    if (seen[y][x]) continue;
    components++;
    const stack = [[x, y]];
    seen[y][x] = true;
    while (stack.length) {
      const [cx, cy] = stack.pop();
      for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
        if (nx < 0 || ny < 0 || nx >= N || ny >= N || seen[ny][nx] || grid[ny][nx]) continue;
        seen[ny][nx] = true;
        stack.push([nx, ny]);
      }
    }
  }
  return { free, islands: Math.max(0, components - 1), outsideBottom, outsideBottom2 };
}

function rectOf(placement, item) {
  const size = dimensions(item, placement.rotation ?? 0, placement.wallEdge);
  return { id: item.id, x: placement.x, y: placement.y, width: size.width, height: size.height };
}

/** 同じ家具どうしの接し方：向きが同じで辺がぴったり重なる='aligned'、接しているがずれている/向きが違う='misaligned' */
function sameFurnitureRelation(a, b) {
  const touchX = a.x === b.x + b.width || a.x + a.width === b.x;
  const touchY = a.y === b.y + b.height || a.y + a.height === b.y;
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const sameSize = a.width === b.width && a.height === b.height;
  if (touchX && overlapY > 0) return sameSize && a.y === b.y ? 'aligned' : 'misaligned';
  if (touchY && overlapX > 0) return sameSize && a.x === b.x ? 'aligned' : 'misaligned';
  return null;
}

function perimeterContact(grid, c) {
  let n = 0;
  for (let y = c.y; y < c.y + c.height; y++) {
    for (const x of [c.x - 1, c.x + c.width]) {
      if (x < 0 || x >= CAFE_GRID_SIZE || grid[y][x]) n++;
    }
  }
  for (let x = c.x; x < c.x + c.width; x++) {
    for (const y of [c.y - 1, c.y + c.height]) {
      if (y < 0 || y >= CAFE_GRID_SIZE || grid[y][x]) n++;
    }
  }
  return n;
}

function layoutFromPlacements(placements, furnitureById) {
  const grid = newGrid();
  const rects = [];
  for (const placement of placements) {
    const item = furnitureById.get(placement.furnitureId);
    const rect = rectOf(placement, item);
    mark(grid, rect.x, rect.y, rect.width, rect.height, item.id);
    rects.push(rect);
  }
  return { placements: placements.map(p => ({ ...p })), grid, rects };
}

function chooseTidyPosition(layout, item, preferredRotation, random) {
  let best = null;
  for (const c of candidatePositions(item)) {
    if (!canOccupy(layout.grid, c.x, c.y, c.width, c.height)) continue;
    let aligned = 0;
    let misaligned = 0;
    for (const rect of layout.rects) {
      if (rect.id !== item.id) continue;
      const relation = sameFurnitureRelation(c, rect);
      if (relation === 'aligned') aligned++;
      else if (relation === 'misaligned') misaligned++;
    }
    const rotationPenalty = !item.wallRequired && preferredRotation != null && c.rotation !== preferredRotation ? 3 : 0;
    // 1×1の家具は「隣り合わせ」より「隙間を埋める」ことを優先する。
    const single = furnitureArea(item) === 1;
    const alignWeight = single ? 1.5 : 12;
    const misalignWeight = single ? 0.5 : 6;
    const contactWeight = single ? 1.6 : 0.5;
    // 上（家具を詰める側）から置くと、空きマスが下側に集まる。
    const gravity = (c.y + c.height - 1) * 0.35;
    const value = aligned * alignWeight - misaligned * misalignWeight + perimeterContact(layout.grid, c) * contactWeight - gravity - rotationPenalty + random() * 0.3;
    if (!best || value > best.value) best = { value, candidate: c };
  }
  return best ? best.candidate : null;
}

function commitToLayout(layout, item, c, unit) {
  mark(layout.grid, c.x, c.y, c.width, c.height, item.id);
  layout.rects.push({ id: item.id, x: c.x, y: c.y, width: c.width, height: c.height });
  layout.placements.push({
    furnitureId: item.id,
    x: c.x,
    y: c.y,
    rotation: c.rotation,
    inventorySource: unit.source,
    ...(unit.selectionBox ? { selectionBox: unit.selectionBox } : {}),
    ...(c.wallEdge ? { wallEdge: c.wallEdge } : {})
  });
}

/** 既存の盤面に1個足す。入らなければ false。同じ家具が既にあればその向きに揃える。 */
function placeIncremental(layout, unit, item, random) {
  const same = layout.placements.find(p => p.furnitureId === item.id);
  const c = chooseTidyPosition(layout, item, same ? (same.rotation ?? 0) : null, random);
  if (!c) return false;
  commitToLayout(layout, item, c, unit);
  return true;
}

function tidyPackOnce(units, furnitureById, random) {
  const groups = new Map();
  for (const unit of units) {
    if (!groups.has(unit.furnitureId)) groups.set(unit.furnitureId, []);
    groups.get(unit.furnitureId).push(unit);
  }
  const order = [...groups.entries()].map(([id, list]) => ({
    id, list,
    priority: Math.log1p(furnitureArea(furnitureById.get(id)) * list.length) + (random() - 0.5) * 0.8 + (furnitureById.get(id).fixedPosition ? 1000 : 0)
  })).sort((a, b) => b.priority - a.priority);
  const layout = { placements: [], grid: newGrid(), rects: [] };
  for (const group of order) {
    const item = furnitureById.get(group.id);
    let preferredRotation = item.rotatable ? (random() < 0.5 ? 0 : 90) : 0;
    for (const unit of group.list) {
      const c = chooseTidyPosition(layout, item, preferredRotation, random);
      if (!c) return null;
      commitToLayout(layout, item, c, unit);
      preferredRotation = c.rotation;
    }
  }
  return layout;
}

/** 同じ家具の整列度。alignedPairs=向きが同じで辺がぴったり重なる組、misalignedPairs=接しているがずれている組。 */
function tidyMetrics(layout, furnitureById) {
  const byId = new Map();
  for (const rect of layout.rects) {
    if (!byId.has(rect.id)) byId.set(rect.id, []);
    byId.get(rect.id).push(rect);
  }
  let alignedPairs = 0;
  let misalignedPairs = 0;
  let extraFragments = 0;
  let weightedScore = 0;
  for (const rects of byId.values()) {
    // 1×1の家具どうしの並びは重みを下げる（隙間をなくす方を優先）。
    const w = rects[0].width * rects[0].height === 1 ? 0.15 : 1;
    const parent = rects.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const relation = sameFurnitureRelation(rects[i], rects[j]);
      if (relation === 'aligned') { alignedPairs++; weightedScore += 10 * w; parent[find(i)] = find(j); }
      else if (relation === 'misaligned') { misalignedPairs++; weightedScore -= 8 * w; }
    }
    const fragments = new Set(rects.map((_, i) => find(i))).size - 1;
    extraFragments += fragments;
    weightedScore -= fragments * 6 * w;
  }
  const visual = measureVisualQuality({ placements: layout.placements }, furnitureById).score;
  const occupied = layout.rects.reduce((sum, r) => sum + r.width * r.height, 0);
  const gaps = gapStats(layout.grid);
  return {
    alignedPairs,
    misalignedPairs,
    extraFragments,
    emptyCells: Math.max(0, CAFE_GRID_SIZE * CAFE_GRID_SIZE - occupied - POPUP_EMPTY_CELL_COUNT),
    gapIslands: gaps.islands,
    gapOutsideBottom: gaps.outsideBottom,
    // 空きマスは「つながっている」「下4行に集まる」を強く評価する。
    score: weightedScore - gaps.islands * 25 - gaps.outsideBottom * 2.5 - gaps.outsideBottom2 * 1.5 + visual * 0.05
  };
}

function tidyPack(units, furnitureById, random, attempts) {
  let best = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const layout = tidyPackOnce(units, furnitureById, random);
    if (!layout) continue;
    const metrics = tidyMetrics(layout, furnitureById);
    if (!best || metrics.score > best.metrics.score) best = { layout, metrics };
  }
  return best;
}

/**
 * 最終整形。①同じ家具を向きと辺を揃えて並べ直す。②育成対象への効果は変わらない（またはほぼ変わらない）
 * 余りの家具を、空きマスが少なくなるよう追加する。対象外の生徒の訪問率を上げる家具（育成対象の期待訪問数が
 * FILL_TOLERANCE を超えて下がるもの）は追加しない。
 */
function finalizeLayout(best, { furnitureById, furnitureData, surrogate, population, random }) {
  const layouts = [layoutFromPlacements(best.store1.placements, furnitureById), layoutFromPlacements(best.store2.placements, furnitureById)];
  const surrogateStores = [surrogate.newStore(), surrogate.newStore()];
  layouts.forEach((layout, index) => {
    for (const p of layout.placements) surrogate.commit(surrogateStores, index, furnitureById.get(p.furnitureId));
  });
  const populationStores = [population.surrogate.newStore(), population.surrogate.newStore()];
  layouts.forEach((layout, index) => {
    for (const p of layout.placements) population.surrogate.commit(populationStores, index, furnitureById.get(p.furnitureId));
  });
  let pool = best.unplacedUnits.filter(u => u.noGain && u.candidates?.length);
  const rest = best.unplacedUnits.filter(u => !(u.noGain && u.candidates?.length));
  const baseVisits = surrogate.expectedTargetVisits(surrogateStores);
  const floorVisits = baseVisits * (1 - FILL_TOLERANCE); // 追加の累計でも、ここを下回る追加はしない
  let filled = 0;

  const polish = attempts => {
    for (const index of [0, 1]) {
      const units = layouts[index].placements.map(placementToUnit);
      if (units.length < 2) continue;
      const current = tidyMetrics(layouts[index], furnitureById);
      const packed = tidyPack(units, furnitureById, random, attempts);
      if (packed && packed.metrics.score >= current.score) layouts[index] = packed.layout;
    }
  };

  const fill = () => {
    const failed = [new Set(), new Set()];
    while (pool.length) {
      const options = [];
      for (const furnitureId of new Set(pool.flatMap(u => u.candidates))) {
        const item = furnitureById.get(furnitureId);
        if (!item) continue;
        for (const storeIndex of [0, 1]) {
          if (failed[storeIndex].has(furnitureId)) continue;
          const gain = surrogate.gain(surrogateStores, storeIndex, item);
          if (surrogate.expectedTargetVisits(surrogateStores) + gain < floorVisits) continue;
          options.push({
            furnitureId, storeIndex, item,
            gainKey: Math.round(gain * 1e6),
            concentrationKey: Math.round(nonTargetConcentration(population, population.surrogate.studentVisitsAfter(populationStores, storeIndex, item)) * 1e7),
            same: layouts[storeIndex].placements.some(p => p.furnitureId === furnitureId) ? 1 : 0,
            area: furnitureArea(item)
          });
        }
      }
      if (!options.length) break;
      options.sort((a, b) => b.gainKey - a.gainKey || a.concentrationKey - b.concentrationKey || b.same - a.same || b.area - a.area);
      const option = options[0];
      const poolIndex = pool.findIndex(u => u.candidates.includes(option.furnitureId));
      const unit = { furnitureId: option.furnitureId, source: pool[poolIndex].source, selectionBox: pool[poolIndex].selectionBox };
      if (placeIncremental(layouts[option.storeIndex], unit, option.item, random)) {
        surrogate.commit(surrogateStores, option.storeIndex, option.item);
        population.surrogate.commit(populationStores, option.storeIndex, option.item);
        pool.splice(poolIndex, 1);
        filled++;
      } else {
        failed[option.storeIndex].add(option.furnitureId);
      }
    }
  };

  polish(30);
  fill();
  polish(30);
  fill();

  const stores = layouts.map(layout => ({ placements: layout.placements, popupEmptyCells: choosePopupCells(layout.grid) }));
  const validations = stores.map(store => validateCafeLayout({ furniture: furnitureData.furniture, ...store }));
  if (!validations.every(v => v.valid)) return best;

  const leftover = pool.map(u => ({
    ...u,
    reason: '空き領域が足りないか、置くと育成対象の訪問率が下がる（対象外の生徒の訪問が増える）ため配置しませんでした。'
  }));
  const [store1, store2] = stores;
  const visualQuality = {
    store1: measureVisualQuality(store1, furnitureById),
    store2: measureVisualQuality(store2, furnitureById)
  };
  visualQuality.score = visualQuality.store1.score + visualQuality.store2.score;
  return {
    ...best,
    store1,
    store2,
    occupiedCells: validations[0].occupiedCells + validations[1].occupiedCells,
    visualQuality,
    selectionBoxesUsed: countBoxUsage(store1, store2),
    placedUnits: store1.placements.length + store2.placements.length,
    unplacedUnits: [...rest, ...leftover],
    layoutMetrics: {
      store1: tidyMetrics(layouts[0], furnitureById),
      store2: tidyMetrics(layouts[1], furnitureById),
      fillAdded: filled
    }
  };
}

/**
 * ポップアップ用の空きマス6個を、家具を置いた後の盤面から選ぶ（上辺・右辺は不可）。
 * 家具配置が変われば空きマスも変わる。まず空いている3×2／2×3の塊を探し、
 * 壁・家具に接する数が多い場所（隙間を使う）を優先する。塊が無ければ空きマスを個別に選ぶ。
 * 空きマスが6個に満たなければ空配列を返す（その配置は検証で不採用になる）。
 */
function choosePopupCells(grid) {
  const N = CAFE_GRID_SIZE;
  const bottomStart = N - GAP_BOTTOM_ROWS;
  const free = (x, y) => x >= 0 && y >= 1 && x <= N - 2 && y <= N - 1 && !grid[y][x];
  const blocked = (x, y) => x < 0 || y < 0 || x >= N || y >= N || Boolean(grid[y][x]);
  const touching = (cells) => {
    const own = new Set(cells.map(c => `${c.x},${c.y}`));
    let n = 0;
    for (const c of cells) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!own.has(`${c.x + dx},${c.y + dy}`) && blocked(c.x + dx, c.y + dy)) n++;
    }
    return n;
  };
  // 下4行にあるほど高評価、次いで壁・家具に接している（隙間を使う）ほど高評価。
  const score = cells => cells.reduce((sum, c) => sum + (c.y >= N - 2 ? 6 : c.y >= bottomStart ? 3 : 0), 0) + touching(cells);
  if (grid.popupCells?.length) {
    // 指定された空きマスを必ず含める。6マスに足りないときは、つながる空きマスから不足分を足す。
    const cells = grid.popupCells.map(cell => ({ ...cell }));
    const has = new Set(cells.map(c => `${c.x},${c.y}`));
    while (cells.length < POPUP_EMPTY_CELL_COUNT) {
      let pick = null;
      for (let y = 1; y <= N - 1; y++) for (let x = 0; x <= N - 2; x++) {
        if (!free(x, y) || has.has(`${x},${y}`)) continue;
        const adjacent = cells.some(c => Math.abs(c.x - x) + Math.abs(c.y - y) === 1) ? 1 : 0;
        const value = adjacent * 1000 + score([...cells, { x, y }]);
        if (!pick || value > pick.value) pick = { x, y, value };
      }
      if (!pick) break;
      cells.push({ x: pick.x, y: pick.y });
      has.add(`${pick.x},${pick.y}`);
    }
    return cells;
  }
  let best = null;
  for (const [w, h] of [[3, 2], [2, 3]]) {
    for (let y = 1; y + h <= N; y++) for (let x = 0; x + w <= N - 1; x++) {
      const cells = [];
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) cells.push({ x: xx, y: yy });
      if (!cells.every(c => free(c.x, c.y))) continue;
      const value = score(cells);
      if (!best || value > best.value) best = { cells, value };
    }
  }
  if (best) return best.cells;
  // 塊が無いときは、つながった6マスを空きマスから育てて選ぶ。
  let bestGrown = null;
  for (let y = 1; y <= N - 1; y++) for (let x = 0; x <= N - 2; x++) {
    if (!free(x, y)) continue;
    const cells = [{ x, y }];
    const has = new Set([`${x},${y}`]);
    while (cells.length < 6) {
      let pick = null;
      for (const c of cells) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = c.x + dx;
        const ny = c.y + dy;
        if (!free(nx, ny) || has.has(`${nx},${ny}`)) continue;
        const value = score([...cells, { x: nx, y: ny }]);
        if (!pick || value > pick.value) pick = { x: nx, y: ny, value };
      }
      if (!pick) break;
      cells.push({ x: pick.x, y: pick.y });
      has.add(`${pick.x},${pick.y}`);
    }
    if (cells.length < 6) continue;
    const value = score(cells);
    if (!bestGrown || value > bestGrown.value) bestGrown = { cells, value };
  }
  if (bestGrown) return bestGrown.cells;
  const cells = [];
  for (let y = 1; y <= N - 1; y++) for (let x = 0; x <= N - 2; x++) if (free(x, y)) cells.push({ x, y });
  return cells.length >= 6 ? cells.sort((a, b) => score([b]) - score([a])).slice(0, 6) : [];
}

function shuffle(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function countBoxUsage(...stores) {
  const usage = { white: 0, blue: 0, orange: 0, purple: 0 };
  for (const store of stores) for (const placement of store.placements) {
    if (placement.inventorySource === 'selection-box') usage[placement.selectionBox]++;
  }
  return usage;
}

function isBetterCandidate(candidate, best) {
  if (!best) return true;
  // 抽選の誤差が無い解析近似の期待訪問数で比べる。0.01%以内なら同等とみなし、
  // 育成対象以外の生徒への訪問の集中が小さい方、次に見た目が整っている方を採る。
  const relative = (candidate.analyticVisits - best.analyticVisits) / Math.max(best.analyticVisits, 1e-9);
  if (Math.abs(relative) > 1e-4) return relative > 0;
  if (Math.abs(candidate.concentration - best.concentration) > 1e-7) return candidate.concentration < best.concentration;
  return compareVisualQuality(candidate, best);
}

function placementToUnit(placement) {
  return {
    furnitureId: placement.furnitureId,
    source: placement.inventorySource === 'fixed' ? 'fixed' : placement.inventorySource === 'selection-box' ? 'selection-box' : 'owned',
    ...(placement.selectionBox ? { selectionBox: placement.selectionBox } : {})
  };
}

function makeCandidateFromLayouts({ store1, store2, base, cafeData, targetStudentIds, mode, sampleCount, seed, touchesPerUpdate, furnitureData, furnitureById, iteration, analytic }) {
  const validation1 = validateCafeLayout({ furniture: furnitureData.furniture, ...store1 });
  const validation2 = validateCafeLayout({ furniture: furnitureData.furniture, ...store2 });
  if (!validation1.valid || !validation2.valid) return null;
  const evaluation = evaluateCandidate({ cafeData, targetIds: targetStudentIds, store1, store2, sampleCount, seed, touchesPerUpdate });
  const visualQuality = {
    store1: measureVisualQuality(store1, furnitureById),
    store2: measureVisualQuality(store2, furnitureById)
  };
  visualQuality.score = visualQuality.store1.score + visualQuality.store2.score;
  return {
    ...base,
    iteration,
    score: evaluation.score,
    targetVisitWeight: evaluation.targetVisitWeight,
    targetExpectedDailyExp: evaluation.targetExpectedDailyExp,
    totalExpectedDailyExp: evaluation.totalExpectedDailyExp,
    store1,
    store2,
    occupiedCells: validation1.occupiedCells + validation2.occupiedCells,
    visualQuality,
    selectionBoxesUsed: countBoxUsage(store1, store2),
    placedUnits: store1.placements.length + store2.placements.length,
    ...analytic([store1, store2]),
    estimate: evaluation.estimate
  };
}


/**
 * Randomized, inventory-constrained placement search. This is a heuristic,
 * not a proof of global optimality. onProgress receives the current best.
 */
export function optimizeCafeFurniture(options) {
  const {
    cafeData: cafeDataInput,
    furnitureData: furnitureDataInput,
    fixedObjects = null,
    targetStudentIds = [],
    mode = 'target-exp',
    ownedCounts = {},
    selectionBoxCounts = {},
    enabledSelectionBoxes = {},
    iterations = 100,
    sampleCount = 500,
    finalSampleCount = 20000,
    refinementPasses = 2,
    refinementCandidates = 16,
    seed = 20261203,
    layoutSeed = seed,
    touchesPerUpdate = [1, 1],
    onProgress
  } = options ?? {};
  if (!cafeDataInput?.students || !cafeDataInput?.furnitureById || !furnitureDataInput?.furniture) {
    throw new TypeError('cafeDataとfurnitureDataが必要です。');
  }
  if (!Array.isArray(targetStudentIds) || targetStudentIds.length === 0) {
    throw new RangeError('育成対象生徒を1人以上指定してください。');
  }
  if (mode !== 'target-exp') throw new RangeError('modeはtarget-expのみ指定できます。');
  if (!Number.isInteger(iterations) || iterations < 1) throw new RangeError('iterationsは1以上の整数にしてください。');
  if (!Number.isInteger(sampleCount) || sampleCount < 1) throw new RangeError('sampleCountは1以上の整数にしてください。');
  if (!Number.isInteger(refinementPasses) || refinementPasses < 0 || refinementPasses > 10) throw new RangeError('refinementPassesは0〜10の整数にしてください。');
  if (!Number.isInteger(refinementCandidates) || refinementCandidates < 1 || refinementCandidates > 100) throw new RangeError('refinementCandidatesは1〜100の整数にしてください。');
  const fixedContext = buildFixedContext(cafeDataInput, furnitureDataInput, fixedObjects);
  const { cafeData, furnitureData } = fixedContext;
  for (const id of targetStudentIds) if (!cafeData.studentsById.has(id)) throw new Error(`育成対象生徒IDが見つかりません: ${id}`);
  if (!Array.isArray(touchesPerUpdate) || touchesPerUpdate.length !== 2 || touchesPerUpdate.some(v => !Number.isInteger(v) || v < 1 || v > 4)) {
    throw new RangeError('touchesPerUpdateは1〜4の整数2個で指定してください。');
  }

  // 配置（家具の置き順・位置・向き）の乱数は layoutSeed、期待訪問数の抽選は seed。layoutSeed だけを変えると、
  // 評価の条件を保ったまま毎回違う配置が出る。
  const random = mulberry32(layoutSeed);
  const furnitureById = new Map(furnitureData.furniture.map(item => [item.id, item]));
  const surrogate = createVisitSurrogate(cafeData, targetStudentIds);
  const targetSetForAnalytic = new Set(targetStudentIds);
  const populationIds = cafeData.students.map(student => student.sourceVariantId);
  const population = {
    surrogate: createVisitSurrogate(cafeData, populationIds),
    isTarget: Uint8Array.from(populationIds, id => (targetSetForAnalytic.has(id) ? 1 : 0))
  };
  /** 解析近似による、育成対象の期待訪問数と、対象外への訪問の集中度（抽選の誤差なし）。 */
  const analytic = stores => {
    const targetStores = [surrogate.newStore(), surrogate.newStore()];
    const populationStores = [population.surrogate.newStore(), population.surrogate.newStore()];
    stores.forEach((store, index) => {
      for (const placement of store.placements) {
        const item = furnitureById.get(placement.furnitureId);
        surrogate.commit(targetStores, index, item);
        population.surrogate.commit(populationStores, index, item);
      }
    });
    return {
      analyticVisits: surrogate.expectedTargetVisits(targetStores),
      concentration: nonTargetConcentration(population, population.surrogate.studentVisits(populationStores))
    };
  };
  let best = null;
  const rejectionReasons = new Map(); // 検証で不採用になった理由（エラー表示用）
  for (let iteration = 1; iteration <= iterations; iteration++) {
    const { requests, skippedUnits } = buildInventoryRequests({ furnitureData: furnitureDataInput, ownedCounts, selectionBoxCounts, enabledSelectionBoxes }, targetStudentIds);
    // Owned units and selection-box units are assigned to a store, a furniture
    // (for box units) and a free position one by one, by the gain in expected
    // target visits (no fixed store split: it follows from F(m, n)).
    const selectedRequests = shuffle(requests, random);
    const planned = planAndPlaceStores(selectedRequests, furnitureById, surrogate, random, population, fixedContext.perStore);
    const { store1, store2 } = planned;
    const unplacedUnits = [...skippedUnits, ...planned.unplacedUnits];

    const validation1 = validateCafeLayout({ furniture: furnitureData.furniture, ...store1 });
    const validation2 = validateCafeLayout({ furniture: furnitureData.furniture, ...store2 });
    if (!validation1.valid || !validation2.valid) {
      for (const message of [...(validation1.errors ?? []), ...(validation2.errors ?? [])]) {
        rejectionReasons.set(message, (rejectionReasons.get(message) ?? 0) + 1);
      }
      continue;
    }

    const evaluation = evaluateCandidate({ cafeData, targetIds: targetStudentIds, store1, store2, sampleCount, seed: seed, touchesPerUpdate });
    const occupiedCells = validation1.occupiedCells + validation2.occupiedCells;
    const visualQuality = {
      store1: measureVisualQuality(store1, furnitureById),
      store2: measureVisualQuality(store2, furnitureById)
    };
    visualQuality.score = visualQuality.store1.score + visualQuality.store2.score;
    const candidate = {
      iteration,
      score: evaluation.score,
      targetVisitWeight: evaluation.targetVisitWeight,
      targetExpectedDailyExp: evaluation.targetExpectedDailyExp,
      totalExpectedDailyExp: evaluation.totalExpectedDailyExp,
      store1,
      store2,
      occupiedCells,
      visualQuality,
      selectionBoxesUsed: countBoxUsage(store1, store2),
      requestedUnits: selectedRequests.length + skippedUnits.length,
      placedUnits: store1.placements.length + store2.placements.length,
      unplacedUnits,
      sampleCount,
      seed,
      layoutSeed,
      ...analytic([store1, store2]),
      estimate: evaluation.estimate
    };
    if (isBetterCandidate(candidate, best)) {
      best = candidate;
      if (typeof onProgress === 'function') onProgress({ iteration, iterations, best });
    } else if (typeof onProgress === 'function' && iteration % Math.max(1, Math.floor(iterations / 20)) === 0) {
      onProgress({ iteration, iterations, best });
    }
  }
  if (!best) {
    const top = [...rejectionReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([message, count]) => `${message}（${count}回）`).join(' / ');
    throw new Error(`有効な家具配置を生成できませんでした。所持数や家具サイズを確認してください。${top ? `［不採用の理由: ${top}］` : ''}［探索コード: ${OPTIMIZER_VERSION}］`);
  }

  // Local refinement: repack each store, and also try moving one unit to the
  // other store (the store split is part of the search, not a fixed rule).
  let refinementEvaluations = 0;
  const tryCandidate = (store1, store2) => {
    const candidate = makeCandidateFromLayouts({
      store1, store2, base: best, cafeData, targetStudentIds, mode,
      sampleCount, seed, touchesPerUpdate, furnitureData, furnitureById,
      iteration: best.iteration, analytic
    });
    if (!candidate) return false;
    refinementEvaluations++;
    if (isBetterCandidate(candidate, best)) { best = candidate; return true; }
    return false;
  };
  for (let pass = 1; pass <= refinementPasses; pass++) {
    let improved = false;
    for (const storeNo of [1, 2]) {
      const currentStore = storeNo === 1 ? best.store1 : best.store2;
      const units = currentStore.placements.map(placementToUnit);
      if (units.length < 2) continue;
      for (let candidateIndex = 0; candidateIndex < Math.min(refinementCandidates, 4); candidateIndex++) {
        const repacked = createStoreLayout(shuffle(units, random), furnitureById, random);
        if (repacked.placements.length !== units.length) continue;
        if (tryCandidate(storeNo === 1 ? repacked : best.store1, storeNo === 2 ? repacked : best.store2)) improved = true;
      }
    }
    for (const fromNo of [1, 2]) {
      const fromUnits = (fromNo === 1 ? best.store1 : best.store2).placements.map(placementToUnit);
      const toUnits = (fromNo === 1 ? best.store2 : best.store1).placements.map(placementToUnit);
      if (!fromUnits.length) continue;
      const moves = shuffle(fromUnits.map((unit, index) => index).filter(index => fromUnits[index].source !== 'fixed'), random).slice(0, Math.min(refinementCandidates, 4));
      for (const index of moves) {
        const moved = fromUnits[index];
        const newFrom = createStoreLayout(fromUnits.filter((unit, i) => i !== index), furnitureById, random);
        const newTo = createStoreLayout([...toUnits, moved], furnitureById, random);
        if (newFrom.placements.length !== fromUnits.length - 1 || newTo.placements.length !== toUnits.length + 1) continue;
        if (tryCandidate(fromNo === 1 ? newFrom : newTo, fromNo === 1 ? newTo : newFrom)) improved = true;
      }
    }
    if (typeof onProgress === 'function') onProgress({
      iteration: iterations, iterations, best, phase: 'refinement',
      refinementPass: pass, refinementPasses
    });
    if (!improved) break;
  }

  best = finalizeLayout(best, { furnitureById, furnitureData, surrogate, population, random });
  best = { ...best, ...analytic([best.store1, best.store2]) };

  // 探索中は少ない試行回数で比較するが、表示する訪問確率は誤差が小さくなるよう多めの試行で再計算する
  // （500回だと、家具なしの同条件の生徒でも確率が0.014〜0.06ほどばらつく）。
  const finalSamples = Math.max(sampleCount, finalSampleCount);
  if (finalSamples > sampleCount) {
    const finalEvaluation = evaluateCandidate({
      cafeData, targetIds: targetStudentIds, store1: best.store1, store2: best.store2,
      sampleCount: finalSamples, seed, touchesPerUpdate
    });
    best = {
      ...best,
      score: finalEvaluation.score,
      targetVisitWeight: finalEvaluation.targetVisitWeight,
      targetExpectedDailyExp: finalEvaluation.targetExpectedDailyExp,
      totalExpectedDailyExp: finalEvaluation.totalExpectedDailyExp,
      estimate: finalEvaluation.estimate,
      sampleCount: finalSamples
    };
  }

  const targetSet = new Set(targetStudentIds);
  const others = best.estimate.students.filter(student => !targetSet.has(student.studentId));
  const topOther = others.reduce((a, b) => (!a || b.totalVisitProbability > a.totalVisitProbability ? b : a), null);
  const nonTarget = {
    totalVisitProbability: others.reduce((sum, student) => sum + student.totalVisitProbability, 0),
    maxVisitProbability: topOther?.totalVisitProbability ?? 0,
    maxStudentName: topOther?.studentName ?? ''
  };

  // 設置済みオブジェクトは配置結果から外し、別項目（fixedObjects）として返す。
  const hasFixed = fixedContext.output.some(list => list.length) || fixedContext.perStore.some(list => list.length);
  const strip = (store, index) => (hasFixed
    ? { ...store, placements: store.placements.filter(p => p.inventorySource !== 'fixed'), fixedObjects: fixedContext.output[index] }
    : store);
  best = { ...best, store1: strip(best.store1, 0), store2: strip(best.store2, 1) };
  best.placedUnits = best.store1.placements.length + best.store2.placements.length;

  return {
    ...best,
    nonTarget,
    iterations,
    refinementEvaluations,
    refinementPasses,
    method: 'greedy-surrogate-store-search-exp-objective-v12',
    optimalityGuaranteed: false,
    note: '育成対象の期待EXPを最大化します。店舗への振り分けに固定ルールはなく、1個ずつ「育成対象の期待訪問数の増え方」（解析近似）が最大になる店舗・位置へ配置し、仕上げに店舗間の移動と詰め直しを試します。同じ生徒に対応する家具は店舗内で合計4個までが有効です。共通乱数を使うヒューリスティック探索で、大域最適解は保証しません。家具の誘引ポイントは実測データに基づく F(m,n)=1+m(n+1)、m=9 を使用しています。'
  };
}
