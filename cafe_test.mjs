import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { buildCafeData, areSameCharacter, validateCafeLayout } from './cafe_data.js';
import {
  buildAttractionWeights, attractionWeightForCount, simulateCafeVisits,
  calculateDailyCafeExp, calculateCafeExpectation, createVisitSurrogate
} from './cafe_probability.js';
import { optimizeCafeFurniture } from './cafe_optimizer.js';
import { planGapFillers } from './cafe_gapfill.js';

// Cafe tests: data/layout, visit model, surrogate, optimizer. Each section has its own scope.

// ===== データ・配置検証 =====
{
const base = new URL('.', import.meta.url);
const giftData = JSON.parse(await readFile(new URL('./gift_optimization_data.json', base), 'utf8'));
const furnitureData = JSON.parse(await readFile(new URL('./furniture_data.json', base), 'utf8'));
const cafe = buildCafeData(giftData, furnitureData);

assert.equal(cafe.students.length, giftData.students.length);
assert.equal(giftData.studentCount, giftData.students.length);
assert.equal(cafe.furniture.length, furnitureData.furniture.length);
assert.equal(furnitureData.furnitureCount, furnitureData.furniture.length);
assert.equal(cafe.furnitureById.get('furniture_139').studentIds[0], 'shiroko-riding');
assert.deepEqual(cafe.furnitureById.get('furniture_139').unresolvedStudentNames, []);
assert.deepEqual(furnitureData.dataQualityNotes, []);
assert.deepEqual(cafe.getCharacterVariants('shiroko-riding').sort(), ['shiroko', 'shiroko-riding', 'shiroko-swim']);
assert.equal(areSameCharacter(
  cafe.studentsById.get('shiroko'), cafe.studentsById.get('shiroko-riding')
), true);
assert.equal(cafe.getFurnitureForStudentVariant('shiroko-riding').some(x => x.id === 'furniture_139'), true);

const ordinary = { id: 'chair', name: '椅子', width: 2, height: 1, rotatable: true, wallRequired: false };
const wall = { id: 'window', name: '窓', width: 1, height: 2, rotatable: false, wallRequired: true };
const valid = validateCafeLayout({
  furniture: [ordinary, wall],
  placements: [
    { furnitureId: 'chair', x: 2, y: 2, rotation: 0 },
    { furnitureId: 'chair', x: 4, y: 2, rotation: 90 },
    { furnitureId: 'window', x: 0, y: 0, wallEdge: 'top' }
  ],
  popupEmptyCells: [
    {x: 2,y: 5},{x: 3,y: 5},{x: 4,y: 5},
    {x: 2,y: 6},{x: 3,y: 6},{x: 4,y: 6}
  ]
});
assert.equal(valid.valid, true, valid.errors.join('\n'));

const overlap = validateCafeLayout({
  furniture: [ordinary],
  placements: [
    { furnitureId: 'chair', x: 2, y: 2 },
    { furnitureId: 'chair', x: 3, y: 2 }
  ],
  popupEmptyCells: Array.from({length: 6}, (_, i) => ({x: 10 + i % 3, y: 10 + Math.floor(i / 3)}))
});
assert.equal(overlap.valid, false);
assert.ok(overlap.errors.some(e => e.includes('重複')));

const wallRight = validateCafeLayout({
  furniture: [wall],
  placements: [{ furnitureId: 'window', x: 19, y: 0, wallEdge: 'right' }],
  popupEmptyCells: Array.from({length: 6}, (_, i) => ({x: 2 + i % 3, y: 5 + Math.floor(i / 3)}))
});
assert.equal(wallRight.valid, true, wallRight.errors.join('\n'));

const wallTopLong = validateCafeLayout({
  furniture: [wall],
  placements: [{ furnitureId: 'window', x: 0, y: 0, wallEdge: 'top' }],
  popupEmptyCells: Array.from({length: 6}, (_, i) => ({x: 2 + i % 3, y: 5 + Math.floor(i / 3)}))
});
assert.equal(wallTopLong.valid, true, wallTopLong.errors.join('\n'));
const reversedWall = { ...wall, id: 'window-reversed', width: 2, height: 1 };
const reversedTop = validateCafeLayout({
  furniture: [reversedWall],
  placements: [{ furnitureId: 'window-reversed', x: 0, y: 0, wallEdge: 'top' }],
  popupEmptyCells: Array.from({length: 6}, (_, i) => ({x: 2 + i % 3, y: 5 + Math.floor(i / 3)}))
});
assert.equal(reversedTop.valid, true, reversedTop.errors.join('\n'));
const reversedRight = validateCafeLayout({
  furniture: [reversedWall],
  placements: [{ furnitureId: 'window-reversed', x: 19, y: 0, wallEdge: 'right' }],
  popupEmptyCells: Array.from({length: 6}, (_, i) => ({x: 2 + i % 3, y: 5 + Math.floor(i / 3)}))
});
assert.equal(reversedRight.valid, true, reversedRight.errors.join('\n'));


const popupOnWall = validateCafeLayout({
  furniture: [], placements: [],
  popupEmptyCells: [{x:19,y:1},{x:2,y:2},{x:3,y:2},{x:4,y:2},{x:5,y:2},{x:6,y:2}]
});
assert.equal(popupOnWall.valid, false);
assert.ok(popupOnWall.errors.some(e => e.includes('壁際')));

console.log('All cafe data and layout tests passed.');
}

// ===== 訪問モデル =====
{
function makeSyntheticCafe(size, furnitureLinks) {
  const students = Array.from({ length: size }, (_, i) => ({
    sourceVariantId: `s${i}`, studentName: `生徒${i}`, characterTag: `c${i}`
  }));
  const furnitureById = new Map(Object.entries(furnitureLinks).map(([id, studentIds]) => [id, { id, studentIds }]));
  return { students, studentsById: new Map(students.map(s => [s.sourceVariantId, s])), furnitureById };
}

const base = new URL('.', import.meta.url);
const giftData = JSON.parse(await readFile(new URL('./gift_optimization_data.json', base), 'utf8'));
const furnitureData = JSON.parse(await readFile(new URL('./furniture_data.json', base), 'utf8'));
const cafeData = buildCafeData(giftData, furnitureData);

const shiroko = cafeData.studentsById.get('shiroko-riding');
const bike = cafeData.furnitureById.get('furniture_139');
const one = buildAttractionWeights(cafeData, [{ furnitureId: bike.id }]);
const two = buildAttractionWeights(cafeData, [{ furnitureId: bike.id }, { furnitureId: bike.id }]);
const four = buildAttractionWeights(cafeData, Array.from({ length: 4 }, () => ({ furnitureId: bike.id })));
// F(m,n)=1+m(n+1), m=9: 家具なし1、1個19、2個28、4個46、5個以上も46（上限）
assert.equal(one.get(shiroko.sourceVariantId), 19);
assert.equal(two.get(shiroko.sourceVariantId), 28);
assert.equal(four.get(shiroko.sourceVariantId), 46);
const six = buildAttractionWeights(cafeData, Array.from({ length: 6 }, () => ({ furnitureId: bike.id })));
assert.equal(six.get(shiroko.sourceVariantId), 46, '5個目以降は効果なし');
assert.equal(buildAttractionWeights(cafeData, []).get(shiroko.sourceVariantId), 1);
assert.equal(attractionWeightForCount(0, 0), 1);
assert.equal(attractionWeightForCount(3, 27), 37);
assert.equal(attractionWeightForCount(3, 30, { furnitureM: 10 }), 41, 'mが異なる家具は平均mで評価する');

// 同じ生徒に対応する複数種の家具は個数を合算する（机2＋椅子2＝4個相当）
{
  const syn = makeSyntheticCafe(200, {
    desk: ['s0'], chair: ['s0'], both: ['s1', 's2'], triple: ['s3', 's4', 's5']
  });
  const w = buildAttractionWeights(syn, [
    { furnitureId: 'desk' }, { furnitureId: 'desk' }, { furnitureId: 'chair' }, { furnitureId: 'chair' }
  ]);
  assert.equal(w.get('s0'), 46, '2種類4個の合計で4個分');
  const w2 = buildAttractionWeights(syn, [{ furnitureId: 'both' }, { furnitureId: 'triple' }]);
  assert.equal(w2.get('s1'), 19, '複数人対応の家具も各生徒が1人用と同じF');
  assert.equal(w2.get('s2'), 19);
  assert.equal(w2.get('s3'), 19);
  assert.equal(w2.get('s5'), 19);
  assert.equal(w2.get('s6'), 1);
}

const result = simulateCafeVisits({
  cafeData,
  store1Placements: [{ furnitureId: bike.id }],
  store2Placements: [],
  sampleCount: 12000,
  seed: 12345
});
assert.equal(result.students.length, cafeData.students.length);
assert.ok(Math.abs(result.store1ExpectedVisitors - 5) < 1e-10);
assert.ok(Math.abs(result.store2ExpectedVisitors - 5) < 1e-10);
assert.ok(result.students.every(student => student.store1Probability >= 0 && student.store2Probability >= 0));

// Outfit variants of one character must never appear in both cafes in one trial.
// This is enforced by the simulation's character-group exclusion; total expected
// variant visits for the Shiroko group cannot exceed one per refresh.
const shirokoVariants = cafeData.getCharacterVariants('shiroko-riding');
const shirokoExpected = result.students
  .filter(student => shirokoVariants.includes(student.studentId))
  .reduce((sum, student) => sum + student.totalVisitProbability, 0);
assert.ok(shirokoExpected <= 1 + 1e-10);

const exp = calculateDailyCafeExp(result, [2, 4]);
assert.ok(Math.abs(exp.expectedVisitsPerUpdate - 10) < 1e-9);
assert.ok(Math.abs(exp.firstUpdateExpectedExp - 300) < 1e-9);
assert.ok(Math.abs(exp.secondUpdateExpectedExp - 600) < 1e-9);
assert.ok(Math.abs(exp.dailyExpectedExp - 900) < 1e-9);
assert.throws(() => calculateDailyCafeExp(result, [0, 2]), /1〜4/);

const combined = calculateCafeExpectation({
  cafeData,
  store1Placements: [],
  store2Placements: [],
  touchesPerUpdate: [1, 1],
  sampleCount: 1000,
  seed: 99
});
assert.ok(Math.abs(combined.exp.dailyExpectedExp - 300) < 1e-9);
assert.equal(combined.model.name, 'additive-count-linear-v2');


// 実測データ(母集団200人・対応家具1個〜4個)との整合：1号店の訪問率
// 実測: n=1 0.356, n=2 0.487, n=3 0.610, n=4 0.703 (標本誤差±0.03)。F=1+9(n+1)の予測は 0.369, 0.485, 0.577, 0.650。
{
  const syn = makeSyntheticCafe(200, { f: ['s0'] });
  const expected = { 1: 0.369, 2: 0.485, 3: 0.577, 4: 0.650, 5: 0.650 };
  for (const [n, p] of Object.entries(expected)) {
    const r = simulateCafeVisits({
      cafeData: syn,
      store1Placements: Array.from({ length: Number(n) }, () => ({ furnitureId: 'f' })),
      sampleCount: 30000, seed: 777
    });
    const s0 = r.students.find(s => s.studentId === 's0');
    assert.ok(Math.abs(s0.store1Probability - p) < 0.015, `n=${n}: ${s0.store1Probability}`);
  }
  // 2店舗に分けると、同じキャラは同じ更新で両店舗に出ない
  const split = simulateCafeVisits({
    cafeData: syn,
    store1Placements: [{ furnitureId: 'f' }, { furnitureId: 'f' }],
    store2Placements: [{ furnitureId: 'f' }, { furnitureId: 'f' }],
    sampleCount: 30000, seed: 778
  });
  const s0 = split.students.find(s => s.studentId === 's0');
  const expectedTotal = 1 - (1 - 0.485) * (1 - 0.485);
  assert.ok(Math.abs(s0.totalVisitProbability - expectedTotal) < 0.015, `2/2配置の合計 ${s0.totalVisitProbability}`);
  // 複数人対応の家具（リセットなし）：2人とも1人用家具×2種類と同程度の確率
  const multi = makeSyntheticCafe(200, { two: ['s0', 's1'] });
  const mr = simulateCafeVisits({ cafeData: multi, store1Placements: Array.from({ length: 4 }, () => ({ furnitureId: 'two' })), sampleCount: 30000, seed: 779 });
  const mean = (mr.students[0].store1Probability + mr.students[1].store1Probability) / 2;
  assert.ok(Math.abs(mean - 0.605) < 0.02, `2人対応×4個の平均 ${mean}`);
}

console.log('All cafe probability tests passed.');
}

// ===== 近似(surrogate) =====
{
// The surrogate only ranks candidates; it must stay close to the Monte-Carlo model.
const base = new URL('.', import.meta.url);
const giftData = JSON.parse(await readFile(new URL('./gift_optimization_data.json', base), 'utf8'));
const furnitureData = JSON.parse(await readFile(new URL('./furniture_data.json', base), 'utf8'));
const cafeData = buildCafeData(giftData, furnitureData);

const withTargets = furnitureData.furniture.filter(item => item.studentIds.length > 0);
const picks = [withTargets[0], withTargets[10], withTargets[40], withTargets[90]];
const targetIds = [...new Set(picks.flatMap(item => item.studentIds.slice(0, 1)))];
const surrogate = createVisitSurrogate(cafeData, targetIds);

const plans = [
  [[picks[0], picks[0], picks[1]], [picks[0], picks[2]]],
  [[picks[1], picks[1], picks[1], picks[1]], [picks[3], picks[3], picks[0]]],
  [[], [picks[2], picks[2], picks[2]]]
];
for (const [list1, list2] of plans) {
  const stores = [surrogate.newStore(), surrogate.newStore()];
  list1.forEach(item => surrogate.commit(stores, 0, item));
  list2.forEach(item => surrogate.commit(stores, 1, item));
  const approx = surrogate.expectedTargetVisits(stores);
  const mc = simulateCafeVisits({
    cafeData,
    store1Placements: list1.map(item => ({ furnitureId: item.id })),
    store2Placements: list2.map(item => ({ furnitureId: item.id })),
    sampleCount: 40000, seed: 4242
  });
  const exact = mc.students.filter(s => targetIds.includes(s.studentId)).reduce((sum, s) => sum + s.totalVisitProbability, 0);
  assert.ok(Math.abs(approx - exact) < 0.06 * Math.max(0.2, exact) + 0.01, `近似 ${approx.toFixed(3)} / シミュレーション ${exact.toFixed(3)}`);
}

// gain() must not change the state it previews, and must equal the committed difference.
const stores = [surrogate.newStore(), surrogate.newStore()];
const before = surrogate.expectedTargetVisits(stores);
const gain = surrogate.gain(stores, 1, picks[0]);
assert.equal(surrogate.expectedTargetVisits(stores), before);
surrogate.commit(stores, 1, picks[0]);
assert.ok(Math.abs(surrogate.expectedTargetVisits(stores) - before - gain) < 1e-9);
// A 5th copy for a student already at the 4-copy cap adds nothing.
const capped = [surrogate.newStore(), surrogate.newStore()];
for (let i = 0; i < 4; i++) surrogate.commit(capped, 0, picks[0]);
assert.ok(Math.abs(surrogate.gain(capped, 0, picks[0])) < 1e-9, '上限に達した家具の追加は効果なし');
assert.ok(surrogate.gain(capped, 1, picks[0]) > 0.05, '別の店舗の1個目は大きく効く');
console.log('All cafe surrogate tests passed.');
}

// ===== 最適化 =====
{
const giftData = JSON.parse(fs.readFileSync(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
const furnitureData = JSON.parse(fs.readFileSync(new URL('./furniture_data.json', import.meta.url), 'utf8'));
const cafeData = buildCafeData(giftData, furnitureData);
const target = cafeData.students.find(student => furnitureData.furniture.some(item => item.studentIds.includes(student.sourceVariantId)));
assert.ok(target, '家具対応生徒が存在する');
const ownedCounts = {};
for (const item of furnitureData.furniture) {
  if (item.studentIds.includes(target.sourceVariantId)) ownedCounts[item.id] = 1;
}
const progress = [];
const result = optimizeCafeFurniture({
  cafeData,
  furnitureData,
  targetStudentIds: [target.sourceVariantId],
  mode: 'target-exp',
  ownedCounts,
  selectionBoxCounts: { white: 0, blue: 0, orange: 0, purple: 0 },
  iterations: 4,
  sampleCount: 100,
  seed: 12345,
  touchesPerUpdate: [2, 3],
  onProgress: update => progress.push(update)
});
assert.equal(result.optimalityGuaranteed, false);
assert.ok(Number.isInteger(result.refinementEvaluations));
assert.ok(result.refinementEvaluations >= 0);
assert.equal(result.refinementPasses, 2, '既定の局所改善パス数を結果に記録する');
assert.equal(result.method, 'greedy-surrogate-store-search-exp-objective-v12');
assert.equal(result.seed, 12345, '候補比較には共通の乱数seedを使う');
assert.ok(Number.isFinite(result.visualQuality.score));
assert.ok(Number.isInteger(result.visualQuality.store1.isolatedEmptyCells));
assert.ok(Number.isInteger(result.visualQuality.store2.sameFurnitureAdjacency));
assert.ok(result.score >= 0);
assert.ok(result.store1.placements.length + result.store2.placements.length > 0);
assert.ok(Array.isArray(result.unplacedUnits), '未配置在庫を明示する');
assert.equal(result.requestedUnits, result.placedUnits + result.unplacedUnits.length, '評価対象の家具要求をすべて配置済み・未配置に分類する');
assert.equal(result.placedUnits, result.store1.placements.length + result.store2.placements.length, '配置済み個数は2店舗の配置数と一致する');
assert.ok(result.store1.placements.every(p => Number.isInteger(p.x) && Number.isInteger(p.y)));
assert.ok(result.store2.placements.every(p => Number.isInteger(p.x) && Number.isInteger(p.y)));
assert.equal(validateCafeLayout({ furniture: furnitureData.furniture, ...result.store1 }).valid, true);
assert.equal(validateCafeLayout({ furniture: furnitureData.furniture, ...result.store2 }).valid, true);
assert.equal(result.store1.popupEmptyCells.length, 6);
assert.equal(result.store2.popupEmptyCells.length, 6);
assert.ok(Object.values(result.selectionBoxesUsed).every(count => count >= 0));
assert.equal(Object.values(result.selectionBoxesUsed).reduce((sum, count) => sum + count, 0), 0);
const splitFurniture = furnitureData.furniture.find(item => item.studentIds.includes(target.sourceVariantId));
// 店舗への振り分けは固定ルールではなく探索で決まる。F(m,n)=1+m(n+1)（上限4個）に従い、
// 1個目は各店舗の大きな上昇を使うため両店舗に分かれる。4〜6個は均等配置と偏った配置の差が0.003以下で、ほぼ同等。
for (const owned of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
  const splitResult = optimizeCafeFurniture({
    cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
    ownedCounts: { [splitFurniture.id]: owned }, iterations: 2, sampleCount: 50, seed: 24680
  });
  const splitCounts = [
    splitResult.store1.placements.filter(item => item.furnitureId === splitFurniture.id && item.inventorySource === 'owned').length,
    splitResult.store2.placements.filter(item => item.furnitureId === splitFurniture.id && item.inventorySource === 'owned').length
  ];
  const placed = splitCounts[0] + splitCounts[1];
  // 1店舗4個を超える分は効果が増えないが、広さに余裕があれば空きマス埋めとして置かれる（効果は変わらない）
  assert.equal(placed, owned, `${owned}個所持時はすべて配置される`);
  if (owned <= 8) assert.ok(splitCounts.every(count => count <= 4), `${owned}個所持時に1店舗4個を超えない`);
  if (owned >= 2) assert.ok(splitCounts.every(count => count >= 1), `${owned}個所持時は両店舗に置く`);
  if (owned <= 8) assert.ok(Math.abs(splitCounts[0] - splitCounts[1]) <= (owned >= 4 && owned <= 6 ? 3 : 1), `${owned}個所持時の分け方 ${splitCounts}`);
  assert.equal(splitResult.unplacedUnits.filter(item => item.furnitureId === splitFurniture.id).length, 0, `${owned}個所持時は未配置なし`);
}
assert.throws(() => optimizeCafeFurniture({ cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-visits', iterations: 1 }), /target-expのみ/);
const targetFurniture = furnitureData.furniture.find(item => item.studentIds.includes(target.sourceVariantId));
const boxId = ({ 初級: 'white', 中級: 'blue', 上級: 'orange', 最上級: 'purple' })[targetFurniture.rank];
const boxResult = optimizeCafeFurniture({
  cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
  selectionBoxCounts: { [boxId]: 1 }, iterations: 1, sampleCount: 50, seed: 9876
});
assert.equal(boxResult.selectionBoxesUsed[boxId], 1, '選択ボックスの使用数が配置に反映される');

// Selection-box furniture is resolved to a concrete furniture and counted together
// with owned units of the same furniture (owned 3 + box 1 => 4 units, both stores used).
const singleFurnitureData = { ...furnitureData, furniture: [targetFurniture] };
const ownedPlusBoxResult = optimizeCafeFurniture({
  cafeData, furnitureData: singleFurnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
  ownedCounts: { [targetFurniture.id]: 3 }, selectionBoxCounts: { [boxId]: 1 },
  iterations: 2, sampleCount: 50, seed: 13579
});
const combinedFurniturePlacements = [
  ...ownedPlusBoxResult.store1.placements.map(item => ({ ...item, store: 1 })),
  ...ownedPlusBoxResult.store2.placements.map(item => ({ ...item, store: 2 }))
].filter(item => item.furnitureId === targetFurniture.id);
assert.equal(combinedFurniturePlacements.length, 4, '所持3個＋同種家具の選択ボックス1個を合算して4個配置');
assert.ok(combinedFurniturePlacements.some(item => item.store === 1) && combinedFurniturePlacements.some(item => item.store === 2), '両店舗に配置する');
assert.equal(combinedFurniturePlacements.filter(item => item.inventorySource === 'selection-box').length, 1, '選択ボックス由来の家具も保持');
assert.equal(ownedPlusBoxResult.requestedUnits, ownedPlusBoxResult.placedUnits + ownedPlusBoxResult.unplacedUnits.length, 'ボックス由来の未配置要求も含めて個数が一致');

const boxPlacements = [...boxResult.store1.placements, ...boxResult.store2.placements].filter(item => item.inventorySource === 'selection-box');
assert.equal(boxPlacements.length, 1, '選択ボックス由来の家具が1個配置される');
const selectedBoxFurniture = furnitureData.furniture.find(item => item.id === boxPlacements[0].furnitureId);
assert.equal(({ 初級: 'white', 中級: 'blue', 上級: 'orange', 最上級: 'purple' })[selectedBoxFurniture.rank], boxId, '選択ボックスのランクに合う家具を選ぶ');
assert.ok(selectedBoxFurniture.studentIds.includes(target.sourceVariantId), '選択ボックス家具は育成対象に対応する');
const disabledBoxResult = optimizeCafeFurniture({
  cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
  selectionBoxCounts: { [boxId]: 1 }, enabledSelectionBoxes: { [boxId]: false },
  iterations: 1, sampleCount: 50, seed: 9876
});
assert.equal(disabledBoxResult.selectionBoxesUsed[boxId], 0, 'OFFの選択ボックスは使用しない');
assert.ok(progress.length > 0);
assert.ok(Number.isInteger(progress[0].iteration));
assert.ok(Number.isInteger(progress[0].iterations));
assert.ok(Number.isInteger(progress[0].best.iteration), '途中経過に最良候補の発見回数が含まれる');
assert.ok(Number.isFinite(progress[0].best.totalExpectedDailyExp), '途中経過に期待EXPが含まれる');
const repeated = optimizeCafeFurniture({
  cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
  ownedCounts, iterations: 4, sampleCount: 100, seed: 12345, touchesPerUpdate: [2, 3]
});
assert.equal(repeated.score, result.score, '同じ入力とseedなら評価値を再現する');
assert.equal(repeated.method, result.method, '探索方式のバージョンを結果に記録する');
assert.deepEqual(repeated.store1.placements, result.store1.placements, '同じ入力とseedなら配置も再現する');
const variedSeed = optimizeCafeFurniture({
  cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], mode: 'target-exp',
  ownedCounts, iterations: 4, sampleCount: 100, seed: 12346, touchesPerUpdate: [2, 3]
});
assert.notDeepEqual(
  [variedSeed.store1.placements, variedSeed.store2.placements],
  [result.store1.placements, result.store2.placements],
  'seedを変えると構築順・配置候補に探索多様性が生まれる'
);
assert.throws(() => optimizeCafeFurniture({ cafeData, furnitureData, targetStudentIds: [], iterations: 1 }), /育成対象生徒/);
assert.throws(() => optimizeCafeFurniture({ cafeData, furnitureData, targetStudentIds: [target.sourceVariantId], selectionBoxCounts: { purple: -1 }, iterations: 1 }), /0以上/);
console.log('All cafe optimizer tests passed.');
}

// ===== 対応家具のないランクの選択ボックスは未配置として記録される =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const target = fd.furniture.find(f => f.rank === '上級' && (f.studentIds ?? []).length);
  const sid = target.studentIds.find(id => !fd.furniture.some(f => f.rank !== '上級' && f.studentIds?.includes(id)));
  assert.ok(sid, "テスト用の上級のみ対応の生徒が見つかりません");
  {
    const r = await optimizeCafeFurniture({
      cafeData: cd, furnitureData: fd, targetStudentIds: [sid], ownedCounts: {},
      selectionBoxCounts: { white: 2, blue: 1, orange: 1, purple: 1 }, iterations: 3, sampleCount: 300, seed: 1
    });
    const miss = r.unplacedUnits.filter(u => u.source === 'selection-box');
    assert.equal(miss.filter(u => ['white', 'blue', 'purple'].includes(u.selectionBox)).length, 4);
    assert.equal(r.requestedUnits, r.placedUnits + r.unplacedUnits.length);
  }
}

// ===== シミコ（マジカル）と対応家具 =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const s = gd.students.find(x => x.studentName === 'シミコ（マジカル）');
  assert.equal(s.characterTag, 'シミコ');
  assert.equal(s.gifts.length, gd.giftDefinitions.length);
  const exp = id => s.gifts.find(g => g.giftId === id).exp;
  assert.deepEqual(['beautiful-bouquet', 'refreshing-bouquet', 'book-street', 'bonsai'].map(exp), [240, 240, 240, 180]);
  assert.deepEqual(['sparkling-bouquet', 'book-gun'].map(exp), [60, 60]);
  assert.deepEqual(['book-love', 'book-magazine', 'book-detective', 'book-poetry', 'plant-pot', 'encyclopedia'].map(exp), [40, 40, 40, 40, 40, 40]);
  assert.equal(exp('wavecat'), 20);
  const f = fd.furniture.find(x => x.name === '図書委員会のお布団セット');
  assert.deepEqual([f.rank, f.width, f.height, f.wallRequired, f.studentIds], ['上級', 3, 3, false, ['shimiko-magical']]);
  assert.ok(areSameCharacter(gd.students.find(x => x.sourceVariantId === 'shimiko'), s));
}

// ===== ポップアップ空きマスは配置に応じて変わる／最終確率は高精度 =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const item = fd.furniture.find(x => x.studentIds.includes('shimiko-magical'));
  const sig = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = await optimizeCafeFurniture({
      cafeData: cd, furnitureData: fd, targetStudentIds: ['shimiko-magical'],
      ownedCounts: { [item.id]: 3 }, selectionBoxCounts: {}, iterations: 6, sampleCount: 200, seed
    });
    for (const st of [r.store1, r.store2]) {
      assert.equal(st.popupEmptyCells.length, 6);
      assert.ok(validateCafeLayout({ furniture: fd.furniture, ...st }).valid);
    }
    sig.add(JSON.stringify(r.store1.popupEmptyCells) + JSON.stringify(r.store1.placements.map(p => [p.x, p.y])));
    assert.ok(r.sampleCount >= 20000);
  }
  assert.ok(sig.size > 1, 'popup cells / layouts should vary');
}

// ===== 家具が盤面を埋め尽くす量でも有効な配置を返す（ポップアップ用の空きマスを残す） =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const owned = Object.fromEntries(fd.furniture.map(x => [x.id, 9]));
  const r = await optimizeCafeFurniture({
    cafeData: cd, furnitureData: fd, targetStudentIds: gd.students.slice(0, 60).map(s => s.sourceVariantId),
    ownedCounts: owned, selectionBoxCounts: { white: 20, blue: 20, orange: 20, purple: 20 },
    iterations: 8, sampleCount: 100, seed: 1
  });
  for (const st of [r.store1, r.store2]) {
    assert.equal(st.popupEmptyCells.length, 6);
    assert.ok(validateCafeLayout({ furniture: fd.furniture, ...st }).valid);
  }
  assert.ok(r.unplacedUnits.length > 0);
}

// ===== 検証で全試行が不採用のとき、理由つきのエラーになる =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const broken = { ...fd, furniture: fd.furniture.map(x => x.wallRequired ? x : { ...x, width: 0 }) };
  const owned = Object.fromEntries(fd.furniture.filter(x => x.studentIds.includes('shimiko-magical')).map(x => [x.id, 1]));
  assert.throws(
    () => optimizeCafeFurniture({ cafeData: cd, furnitureData: broken, targetStudentIds: ['shimiko-magical'], ownedCounts: owned, iterations: 2, sampleCount: 50 }),
    /有効な家具配置を生成できませんでした/
  );
}

// ===== 配置の乱数（layoutSeed）：同じ種なら同じ配置、違う種なら違う配置、期待訪問数は同等 =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const ids = ['shimiko-magical', 'aira'].filter(id => gd.students.some(s => s.sourceVariantId === id));
  const targets = ids.length ? ids : [gd.students[0].sourceVariantId, gd.students[2].sourceVariantId];
  const owned = Object.fromEntries(fd.furniture.filter(x => x.studentIds.some(i => targets.includes(i))).map(x => [x.id, 3]));
  const run = layoutSeed => optimizeCafeFurniture({
    cafeData: cd, furnitureData: fd, targetStudentIds: targets, ownedCounts: owned,
    iterations: 12, sampleCount: 100, finalSampleCount: 100, layoutSeed
  });
  const key = r => JSON.stringify([r.store1.placements, r.store2.placements]);
  const a = run(11), a2 = run(11), b = run(22), c = run(33);
  assert.equal(key(a), key(a2), '同じ種なら同じ配置');
  assert.ok(new Set([key(a), key(b), key(c)]).size >= 2, '種を変えると配置が変わる');
  for (const r of [b, c]) {
    assert.ok(Math.abs(r.analyticVisits - a.analyticVisits) / a.analyticVisits < 0.01, '種が違っても期待訪問数は同等');
    for (const st of [r.store1, r.store2]) assert.ok(validateCafeLayout({ furniture: fd.furniture, ...st }).valid);
  }
  assert.equal(a.layoutSeed, 11);
}

// ===== surrogate：生徒ごとの訪問数の合計は期待訪問数と一致し、全生徒で約10 =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const all = cd.students.map(s => s.sourceVariantId);
  const pop = createVisitSurrogate(cd, all);
  const stores = [pop.newStore(), pop.newStore()];
  const item = fd.furniture.find(x => x.studentIds.includes('shimiko-magical'));
  const before = pop.studentVisits(stores).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(before - 10) < 0.2, `全生徒の訪問数の合計は約10: ${before}`);
  const after = pop.studentVisitsAfter(stores, 0, item);
  pop.commit(stores, 0, item);
  const committed = pop.studentVisits(stores);
  for (let i = 0; i < all.length; i++) assert.ok(Math.abs(after[i] - committed[i]) < 1e-9);
}

// ===== 空きマス：つながっていて、下4行に集まる（家具が十分あるとき） =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const targets = gd.students.filter(s => fd.furniture.some(f => f.studentIds.includes(s.sourceVariantId))).slice(0, 10).map(s => s.sourceVariantId);
  const owned = Object.fromEntries(fd.furniture.filter(x => x.studentIds.some(i => targets.includes(i))).map(x => [x.id, 25]));
  const r = await optimizeCafeFurniture({ cafeData: cd, furnitureData: fd, targetStudentIds: targets, ownedCounts: owned, iterations: 10, sampleCount: 100, finalSampleCount: 100, layoutSeed: 5 });
  for (const [store, m] of [[r.store1, r.layoutMetrics.store1], [r.store2, r.layoutMetrics.store2]]) {
    assert.equal(m.gapIslands, 0, '空きマスに離れ島がない');
    assert.equal(m.gapOutsideBottom, 0, '空きマスは下4行に集まる');
    assert.equal(store.popupEmptyCells.length, 6);
    assert.ok(store.popupEmptyCells.every(c => c.y >= 18 && c.x <= 18), 'ポップアップ用6マスは最下段か下から2段目（右端を除く）');
  }
}

// ===== 設置済みオブジェクト（現在のカフェ）：置けない・対象生徒の家具として数える =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const target = 'airi';
  const owned = Object.fromEntries(fd.furniture.filter(x => x.studentIds.includes(target)).map(x => [x.id, 6]));
  const base = { cafeData: cd, furnitureData: fd, targetStudentIds: [target], ownedCounts: owned, iterations: 10, sampleCount: 200, finalSampleCount: 400, layoutSeed: 7 };
  const free = await optimizeCafeFurniture(base);
  // 1号店の左上に 4×4 の対象生徒オブジェクト1つと、生徒なしの 2×2 を置く
  const fixed = [[{ x: 0, y: 1, width: 4, height: 4, studentIds: [target] }, { x: 6, y: 1, width: 2, height: 2, studentIds: [] }], []];
  const withFixed = await optimizeCafeFurniture({ ...base, fixedObjects: fixed });
  const cells = new Set();
  for (const o of fixed[0]) for (let y = o.y; y < o.y + o.height; y++) for (let x = o.x; x < o.x + o.width; x++) cells.add(`${x},${y}`);
  const byId = new Map(fd.furniture.map(f => [f.id, f]));
  for (const p of withFixed.store1.placements) {
    const it = byId.get(p.furnitureId);
    let w = it.width, h = it.height;
    if (it.wallRequired) { const l = Math.max(w, h), sh = Math.min(w, h); [w, h] = p.wallEdge === 'right' ? [sh, l] : [l, sh]; } else if (p.rotation === 90) [w, h] = [h, w];
    for (let y = p.y; y < p.y + h; y++) for (let x = p.x; x < p.x + w; x++) assert.ok(!cells.has(`${x},${y}`), '設置済みの場所に家具が置かれない');
  }
  assert.ok(withFixed.store1.popupEmptyCells.every(c => !cells.has(`${c.x},${c.y}`)));
  assert.equal(withFixed.store1.fixedObjects.length, 2);
  assert.ok(withFixed.store1.placements.every(p => p.inventorySource !== 'fixed'), '結果の配置には設置済みを含めない');
  // 設置済みのぶんだけ、置く家具が減っても期待訪問数は同程度以上（1個ぶんは既に入っている）
  const countOf = r => r.store1.placements.length + r.store2.placements.length;
  assert.ok(countOf(withFixed) <= countOf(free) + 1);
  // 多すぎる設置済みはエラー
  assert.throws(() => optimizeCafeFurniture({ ...base, fixedObjects: [[{ x: 0, y: 1, width: 19, height: 19, studentIds: [] }], []] }), /ポップアップ用の空きマス/);
}

// 穴埋め用家具：空きマスをすべて、重ならず、許可された大きさだけで、最少個数で埋める
{
  const mk = f => Array.from({ length: 20 }, (_, y) => Array.from({ length: 20 }, (_, x) => f(x, y)));
  const check = (blocked, expectCount) => {
    const { pieces } = planGapFillers(blocked);
    const cover = mk(() => 0);
    for (const p of pieces) {
      assert.ok(['4x3', '3x4', '3x2', '2x3', '2x2', '1x1'].includes(`${p.width}x${p.height}`));
      for (let y = p.y; y < p.y + p.height; y++) for (let x = p.x; x < p.x + p.width; x++) cover[y][x]++;
    }
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) assert.equal(cover[y][x], blocked[y][x] ? 0 : 1, `cell ${x},${y}`);
    if (expectCount !== undefined) assert.equal(pieces.length, expectCount);
  };
  check(mk(() => true), 0);
  check(mk((x, y) => !(x < 4 && y < 3)), 1);          // 4×3 ちょうど
  check(mk((x, y) => !(x < 6 && y < 3)), 2);          // 4×3 + 2×3 など2個
  check(mk((x, y) => !(x < 5 && y < 5)));
  check(mk((x, y) => (x * 7 + y * 13) % 5 === 0));
  check(mk((x, y) => y < 14));
}

// ===== 生徒用空きマス（現在のカフェで指定）：その6マスが必ずポップアップ用空きマスになる =====
{
  const gd = JSON.parse(await readFile(new URL('./gift_optimization_data.json', import.meta.url), 'utf8'));
  const fd = JSON.parse(await readFile(new URL('./furniture_data.json', import.meta.url), 'utf8'));
  const cd = buildCafeData(gd, fd);
  const target = 'airi';
  const owned = Object.fromEntries(fd.furniture.filter(x => x.studentIds.includes(target)).map(x => [x.id, 6]));
  const base = { cafeData: cd, furnitureData: fd, targetStudentIds: [target], ownedCounts: owned, iterations: 10, sampleCount: 200, finalSampleCount: 400, layoutSeed: 7 };
  // 1号店：左上寄り（y=3..4, x=2..4）に指定、2号店：縦置き 2×3 を中央付近に指定
  const popup = [[{ x: 2, y: 3, width: 3, height: 2, studentIds: [], kind: 'popup' }], [{ x: 9, y: 8, width: 2, height: 3, studentIds: [], kind: 'popup' }]];
  const r = await optimizeCafeFurniture({ ...base, fixedObjects: popup });
  const want = list => new Set(list.map(c => `${c.x},${c.y}`));
  assert.deepEqual(want(r.store1.popupEmptyCells), new Set(['2,3', '3,3', '4,3', '2,4', '3,4', '4,4']));
  assert.deepEqual(want(r.store2.popupEmptyCells), new Set(['9,8', '10,8', '9,9', '10,9', '9,10', '10,10']));
  assert.ok(r.store1.placements.length + r.store2.placements.length > 0);
  assert.ok(r.store1.placements.every(p => p.inventorySource !== 'fixed'));
  // 上辺・右辺には置けない、2か所は不可
  assert.throws(() => optimizeCafeFurniture({ ...base, fixedObjects: [[{ x: 2, y: 0, width: 3, height: 2, studentIds: [], kind: 'popup' }], []] }), /生徒用空きマス/);
  assert.throws(() => optimizeCafeFurniture({ ...base, fixedObjects: [[{ x: 17, y: 3, width: 3, height: 2, studentIds: [], kind: 'popup' }], []] }), /生徒用空きマス/);
  // 6マス未満（1マス・2マス）でも指定でき、不足分は自動で足されて合計6マス以上になる。指定したマスは必ず含まれる
  const small = await optimizeCafeFurniture({ ...base, fixedObjects: [[{ x: 5, y: 6, width: 1, height: 1, studentIds: [], kind: 'popup' }, { x: 12, y: 12, width: 2, height: 1, studentIds: [], kind: 'popup' }], []] });
  const sc = want(small.store1.popupEmptyCells);
  assert.ok(sc.has('5,6') && sc.has('12,12') && sc.has('13,12'));
  assert.ok(small.store1.popupEmptyCells.length >= 6);
  // 6マスを超える指定（8マス）は、そのまま全部が空きマスになる
  const big = await optimizeCafeFurniture({ ...base, fixedObjects: [[{ x: 2, y: 3, width: 4, height: 2, studentIds: [], kind: 'popup' }], []] });
  assert.equal(big.store1.popupEmptyCells.length, 8);
}
