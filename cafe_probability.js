/**
 * Cafe visit probability estimator.
 *
 * Visit model (calibrated on community measurements, pool of about 200 students):
 *  - Every student starts each refresh with visit points = 1.
 *  - For each cafe separately, a student's matching furniture are counted
 *    (all furniture types that list the student are summed, capped at 4).
 *  - Points become F(m, n) = 1 + m * (n + 1) for n >= 1 (F(m, 0) = 1), m = 9.
 *    The first copy adds 2m, each further copy adds m, and copies beyond the
 *    4th add nothing (maximum 1 + 5m = 46).
 *  - Five characters are drawn one by one with probability proportional to
 *    points; a drawn character's outfits leave the pool. Points are rebuilt
 *    from cafe 2's furniture and five more characters are drawn from the
 *    characters that cafe 1 did not pick.
 * No "reset" of other linked students' points exists in this model: furniture
 * linked to several students raises each of them with the same F.
 */

export const DEFAULT_CAFE_PROBABILITY_CONFIG = Object.freeze({
  baseWeight: 1,
  furnitureM: 9,
  maxEffectiveCount: 4,
  sampleCount: 20000,
  studentsPerCafe: 5,
  expPerTouch: 15
});

/** F(m, n): visit points of a student with n matching furniture in one cafe. */
export function attractionWeightForCount(count, mTotal, config = {}) {
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  if (!(count > 0)) return cfg.baseWeight;
  const m = mTotal / count; // mean m of the counted furniture (all equal by default)
  return cfg.baseWeight + m * (Math.min(count, cfg.maxEffectiveCount) + 1);
}

/** m of one furniture: furniture.attractionM overrides the default when present. */
export function furnitureM(furniture, config = {}) {
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  return Number.isFinite(furniture?.attractionM) ? furniture.attractionM : cfg.furnitureM;
}

function validateTouchCount(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 4) {
    throw new RangeError(`${label}は1〜4の整数にしてください。`);
  }
}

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

function countFurniture(placements = []) {
  const counts = new Map();
  for (const placement of placements) {
    if (!placement?.furnitureId) continue;
    counts.set(placement.furnitureId, (counts.get(placement.furnitureId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Builds the visit points of every student variant for ONE cafe.
 * Matching furniture of all types are summed per student before F is applied.
 */
export function buildAttractionWeights(cafeData, placements = [], config = {}) {
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  const counts = countFurniture(placements);
  const furnitureById = cafeData.furnitureById;
  const stats = new Map(); // studentId -> { count, mTotal }
  for (const [furnitureId, count] of counts) {
    const furniture = furnitureById.get(furnitureId);
    if (!furniture) throw new Error(`配置家具IDが見つかりません: ${furnitureId}`);
    const m = furnitureM(furniture, cfg);
    for (const studentId of furniture.studentIds ?? []) {
      const entry = stats.get(studentId) ?? { count: 0, mTotal: 0 };
      entry.count += count;
      entry.mTotal += m * count;
      stats.set(studentId, entry);
    }
  }
  const weights = new Map();
  for (const student of cafeData.students) {
    const entry = stats.get(student.sourceVariantId);
    weights.set(
      student.sourceVariantId,
      entry ? attractionWeightForCount(entry.count, entry.mTotal, cfg) : cfg.baseWeight
    );
  }
  return weights;
}

function weightedPick(items, getWeight, random) {
  let total = 0;
  for (const item of items) total += getWeight(item);
  if (!(total > 0)) return null;
  let cursor = random() * total;
  for (const item of items) {
    cursor -= getWeight(item);
    if (cursor < 0) return item;
  }
  return items.at(-1) ?? null;
}

function makeCharacterGroups(cafeData, weights) {
  const groups = new Map();
  for (const student of cafeData.students) {
    const key = student.characterTag;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ student, weight: weights.get(student.sourceVariantId) ?? 1 });
  }
  return [...groups.entries()].map(([characterTag, variants]) => ({ characterTag, variants }));
}

function drawStore(groups, studentsPerCafe, random, visitCounts) {
  const remaining = [...groups];
  const selectedGroups = [];
  for (let slot = 0; slot < studentsPerCafe && remaining.length > 0; slot++) {
    const group = weightedPick(
      remaining,
      candidate => candidate.variants.reduce((sum, variant) => sum + variant.weight, 0),
      random
    );
    if (!group) break;
    const variant = weightedPick(group.variants, candidate => candidate.weight, random);
    if (!variant) break;
    selectedGroups.push(group.characterTag);
    visitCounts.set(variant.student.sourceVariantId, (visitCounts.get(variant.student.sourceVariantId) ?? 0) + 1);
    const index = remaining.indexOf(group);
    remaining.splice(index, 1); // all outfits of this character are now excluded
  }
  return selectedGroups;
}

/**
 * Monte-Carlo estimate of the linked two-cafe draw.
 * Store 1 draws first; its five character groups are removed before store 2.
 */
export function simulateCafeVisits({
  cafeData,
  store1Placements = [],
  store2Placements = [],
  sampleCount = DEFAULT_CAFE_PROBABILITY_CONFIG.sampleCount,
  seed = 20261203,
  config = {}
}) {
  if (!cafeData?.students?.length || !cafeData?.furnitureById) {
    throw new TypeError('buildCafeData() の結果を cafeData に指定してください。');
  }
  if (!Number.isInteger(sampleCount) || sampleCount < 1) {
    throw new RangeError('sampleCountは1以上の整数にしてください。');
  }
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  const weights1 = buildAttractionWeights(cafeData, store1Placements, cfg);
  const weights2 = buildAttractionWeights(cafeData, store2Placements, cfg);
  const groups1 = makeCharacterGroups(cafeData, weights1);
  const groups2ByTag = new Map(makeCharacterGroups(cafeData, weights2).map(group => [group.characterTag, group]));
  const random = mulberry32(seed);
  const visits1 = new Map();
  const visits2 = new Map();

  for (let trial = 0; trial < sampleCount; trial++) {
    const selectedStore1 = new Set(drawStore(groups1, cfg.studentsPerCafe, random, visits1));
    const remainingForStore2 = [...groups2ByTag.values()].filter(group => !selectedStore1.has(group.characterTag));
    drawStore(remainingForStore2, cfg.studentsPerCafe, random, visits2);
  }

  const students = cafeData.students.map(student => {
    const store1Probability = (visits1.get(student.sourceVariantId) ?? 0) / sampleCount;
    const store2Probability = (visits2.get(student.sourceVariantId) ?? 0) / sampleCount;
    return {
      studentId: student.sourceVariantId,
      studentName: student.studentName,
      characterTag: student.characterTag,
      store1Probability,
      store2Probability,
      totalVisitProbability: store1Probability + store2Probability
    };
  });

  const store1ExpectedVisitors = students.reduce((sum, student) => sum + student.store1Probability, 0);
  const store2ExpectedVisitors = students.reduce((sum, student) => sum + student.store2Probability, 0);
  return {
    sampleCount,
    seed,
    studentsPerCafe: cfg.studentsPerCafe,
    students,
    store1ExpectedVisitors,
    store2ExpectedVisitors,
    totalExpectedVisitors: store1ExpectedVisitors + store2ExpectedVisitors,
    model: {
      name: 'additive-count-linear-v2',
      baseWeight: cfg.baseWeight,
      furnitureM: cfg.furnitureM,
      maxEffectiveCount: cfg.maxEffectiveCount,
      differentFurnitureTypesStack: true,
      formula: 'F(m,n)=1+m*(n+1) (n=1..4), F(m,0)=1, n>=5 is the same as n=4',
      note: '訪問ポイントは家具なし=1、家具n個(同じ生徒に対応する家具の店舗内合計、上限4)でF=1+m(n+1)、m=9です。実測データ（母集団約200人）への当てはめで決めた値で、複数人に対応する家具でもリセットは起こらないモデルです。'
    }
  };
}

/** Calculate the expected daily cafe EXP from two refreshes. */
export function calculateDailyCafeExp(visitEstimate, touchesPerUpdate = [1, 1], config = {}) {
  if (!Array.isArray(touchesPerUpdate) || touchesPerUpdate.length !== 2) {
    throw new TypeError('touchesPerUpdateは[1回目, 2回目]の2要素で指定してください。');
  }
  validateTouchCount(touchesPerUpdate[0], '1回目のタッチ回数');
  validateTouchCount(touchesPerUpdate[1], '2回目のタッチ回数');
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  const expectedVisitsPerUpdate = visitEstimate.totalExpectedVisitors;
  const firstExp = expectedVisitsPerUpdate * touchesPerUpdate[0] * cfg.expPerTouch;
  const secondExp = expectedVisitsPerUpdate * touchesPerUpdate[1] * cfg.expPerTouch;
  return {
    touchesPerUpdate: [...touchesPerUpdate],
    expectedVisitsPerUpdate,
    firstUpdateExpectedExp: firstExp,
    secondUpdateExpectedExp: secondExp,
    dailyExpectedExp: firstExp + secondExp
  };
}

export function calculateCafeExpectation(options) {
  const visitEstimate = simulateCafeVisits(options);
  const expEstimate = calculateDailyCafeExp(
    visitEstimate,
    options.touchesPerUpdate ?? [1, 1],
    options.config
  );
  return { ...visitEstimate, exp: expEstimate };
}

/* ---------- Analytic surrogate (optimizer-only) ---------- */
/**
 * Fast analytic surrogate of the two-cafe draw, used only to rank furniture
 * placements while the optimizer is constructing a layout. Final scores are
 * always computed with the Monte-Carlo simulation in cafe_probability.js.
 *
 * Successive weighted sampling of k characters is approximated by the
 * Poisson ("conditional Poisson") approximation: character g is included with
 * probability 1 - exp(-t * G_g), where G_g is the sum of its outfits' points
 * and t solves  sum_g (1 - exp(-t * G_g)) = k.
 * Cafe 2 excludes the characters cafe 1 picked, approximated by multiplying
 * cafe 2's inclusion probability by (1 - cafe 1's inclusion probability).
 */

export function createVisitSurrogate(cafeData, targetIds, config = {}) {
  const cfg = { ...DEFAULT_CAFE_PROBABILITY_CONFIG, ...config };
  const variants = cafeData.students;
  const nV = variants.length;
  const indexById = new Map(variants.map((student, i) => [student.sourceVariantId, i]));
  const groupIndexByTag = new Map();
  const groupOf = new Int32Array(nV);
  variants.forEach((student, i) => {
    if (!groupIndexByTag.has(student.characterTag)) groupIndexByTag.set(student.characterTag, groupIndexByTag.size);
    groupOf[i] = groupIndexByTag.get(student.characterTag);
  });
  const nG = groupIndexByTag.size;
  const baseGroupSum = new Float64Array(nG);
  for (let i = 0; i < nV; i++) baseGroupSum[groupOf[i]] += cfg.baseWeight;
  const targets = [...new Set(targetIds)].map(id => indexById.get(id)).filter(i => i !== undefined);
  const k = cfg.studentsPerCafe;
  const linkedCache = new Map();

  function linkedIndexes(furniture) {
    let list = linkedCache.get(furniture.id);
    if (!list) {
      list = (furniture.studentIds ?? []).map(id => indexById.get(id)).filter(i => i !== undefined);
      linkedCache.set(furniture.id, list);
    }
    return list;
  }

  function solveT(groupSum, guess) {
    if (nG <= k) return Infinity;
    let t = guess > 0 && Number.isFinite(guess) ? guess : k / baseGroupSum.reduce((a, b) => a + b, 0);
    for (let iteration = 0; iteration < 60; iteration++) {
      let f = -k;
      let df = 0;
      for (let g = 0; g < nG; g++) {
        const e = Math.exp(-t * groupSum[g]);
        f += 1 - e;
        df += groupSum[g] * e;
      }
      if (Math.abs(f) < 1e-10) break;
      const next = t - f / df;
      t = next > 0 ? next : t / 2;
    }
    return t;
  }

  /** Inclusion probability of each target's character and the target's own visit probability. */
  function targetValues(state, out) {
    for (let j = 0; j < targets.length; j++) {
      const v = targets[j];
      const g = groupOf[v];
      const include = Number.isFinite(state.t) ? 1 - Math.exp(-state.t * state.groupSum[g]) : 1;
      out.group[j] = include;
      out.visit[j] = include * state.weight[v] / state.groupSum[g];
    }
  }

  function newStore() {
    const state = {
      count: new Int16Array(nV),
      mTotal: new Float64Array(nV),
      weight: new Float64Array(nV).fill(cfg.baseWeight),
      groupSum: Float64Array.from(baseGroupSum),
      t: 0,
      values: { group: new Float64Array(targets.length), visit: new Float64Array(targets.length) }
    };
    state.t = solveT(state.groupSum, 0);
    targetValues(state, state.values);
    return state;
  }

  function combine(values1, values2) {
    let total = 0;
    for (let j = 0; j < targets.length; j++) total += values1.visit[j] + (1 - values1.group[j]) * values2.visit[j];
    return total;
  }

  function combineEach(values1, values2) {
    const out = new Float64Array(targets.length);
    for (let j = 0; j < targets.length; j++) out[j] = values1.visit[j] + (1 - values1.group[j]) * values2.visit[j];
    return out;
  }

  /** Applies +1 copy of `furniture` to `state`; returns an undo record. */
  function apply(state, furniture) {
    const m = furnitureM(furniture, cfg);
    const changes = [];
    for (const i of linkedIndexes(furniture)) {
      const g = groupOf[i];
      const oldWeight = state.weight[i];
      state.count[i] += 1;
      state.mTotal[i] += m;
      const newWeight = attractionWeightForCount(state.count[i], state.mTotal[i], cfg);
      state.weight[i] = newWeight;
      state.groupSum[g] += newWeight - oldWeight;
      changes.push([i, g, oldWeight, newWeight, m]);
    }
    return changes;
  }

  function undo(state, changes) {
    for (const [i, g, oldWeight, newWeight, m] of changes) {
      state.count[i] -= 1;
      state.mTotal[i] -= m;
      state.weight[i] = oldWeight;
      state.groupSum[g] += oldWeight - newWeight;
    }
  }

  return {
    targetCount: targets.length,
    newStore,
    /** Gain in expected target visits per refresh if one copy is added to stores[storeIndex]. */
    gain(stores, storeIndex, furniture) {
      const state = stores[storeIndex];
      const before = combine(stores[0].values, stores[1].values);
      const changes = apply(state, furniture);
      const t = solveT(state.groupSum, state.t);
      const temp = { group: new Float64Array(targets.length), visit: new Float64Array(targets.length) };
      targetValues({ ...state, t }, temp);
      undo(state, changes);
      const after = storeIndex === 0 ? combine(temp, stores[1].values) : combine(stores[0].values, temp);
      return after - before;
    },
    commit(stores, storeIndex, furniture) {
      const state = stores[storeIndex];
      apply(state, furniture);
      state.t = solveT(state.groupSum, state.t);
      targetValues(state, state.values);
    },
    expectedTargetVisits(stores) { return combine(stores[0].values, stores[1].values); },
    /** Expected visits (both stores) of every target student, as an array in `targetIds` order. */
    studentVisits(stores) {
      return combineEach(stores[0].values, stores[1].values);
    },
    /** Same as studentVisits, as it would be after adding one copy of `furniture` to stores[storeIndex] (state unchanged). */
    studentVisitsAfter(stores, storeIndex, furniture) {
      const state = stores[storeIndex];
      const changes = apply(state, furniture);
      const t = solveT(state.groupSum, state.t);
      const temp = { group: new Float64Array(targets.length), visit: new Float64Array(targets.length) };
      targetValues({ ...state, t }, temp);
      undo(state, changes);
      return storeIndex === 0
        ? combineEach(temp, stores[1].values)
        : combineEach(stores[0].values, temp);
    }
  };
}
