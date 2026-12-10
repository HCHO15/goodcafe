/**
 * Blue Archive Bond Gift Optimizer (Stage 2)
 *
 * Pure JavaScript ES module. No DOM or framework dependency.
 *
 * Input:
 *   optimizeGifts({
 *     data, // gift_optimization_data.json parsed as an object
 *     mode: "exp" | "goal" | "save",
 *     students: [
 *       { studentName: "アイリ", currentTotalExp: 1000, targetTotalExp: 3000 }
 *     ],
 *     inventory: {
 *       giftCounts: { "wavecat": 3, ... },
 *       selectionBoxCounts: {
 *         "normal-gift-selection-box": 2
 *       }
 *     }
 *   })
 *
 * Mode priorities:
 *   exp  : maximize total gift EXP (no target cap).
 *   goal : maximize number reaching target, then summed progress rate.
 *   save : same goal/progress priorities, then preserve future-use resource value.
 *
 * Mode "exp" is exact for the current model because each gift unit is an
 * independent resource and EXP is additive.
 * Modes "goal" and "save" use deterministic multi-start greedy allocation,
 * with remaining resource value as a tie-break objective.
 * They are practical first-version heuristics, not a proof of global optimality.
 */

const EPS = 1e-9;

// These four gifts may be used when owned, but are never obtainable
// from either normal or high gift selection boxes.
const BOX_EXCLUDED_GIFT_IDS = new Set([
  "beautiful-bouquet",          // 美しい花束
  "sparkling-bouquet",           // きらめきの花束
  "refreshing-bouquet",          // さわやかな花束
  "hatsune-miku-photo-card"      // 初音ミクのフォトカード
]);

function assertNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} は0以上の整数で指定してください。`);
  }
}

function getBoxForGiftType(data, giftType) {
  const box = data.selectionBoxDefinitions.find(
    (item) => item.selectsGiftType === giftType
  );
  if (!box) throw new Error(`選択ボックスが見つかりません: ${giftType}`);
  return box;
}

function compareTuple(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (Math.abs(av - bv) > EPS) return av > bv ? 1 : -1;
  }
  return 0;
}

function cloneCounts(counts) {
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v]));
}

// Future-use value is estimated from the full student compatibility table.
// Universal gifts receive an additional premium because they remain useful
// regardless of which student is selected in a future optimization.
const UNIVERSAL_GIFT_IDS = new Set([
  "beautiful-bouquet",
  "sparkling-bouquet",
  "refreshing-bouquet",
  "hatsune-miku-photo-card"
]);

function buildResourceValues(data) {
  const studentCount = Math.max(1, data.students.length);
  const giftValues = new Map();

  for (const gift of data.giftDefinitions) {
    const exps = data.students.map((student) =>
      student.gifts.find((entry) => entry.giftId === gift.id)?.exp ?? 0
    );
    const averageExp = exps.reduce((sum, value) => sum + value, 0) / studentCount;
    const maxExp = Math.max(0, ...exps);
    const usefulCoverage = exps.filter((value) => value > 20).length / studentCount;
    // Average usefulness, peak usefulness, and breadth all contribute.
    let value = averageExp + maxExp * 0.25 + usefulCoverage * 40;
    if (UNIVERSAL_GIFT_IDS.has(gift.id)) value *= 1.8;
    giftValues.set(gift.id, value);
  }

  const boxValues = new Map();
  for (const box of data.selectionBoxDefinitions) {
    const eligible = data.giftDefinitions
      .filter((gift) => gift.type === box.selectsGiftType &&
        !BOX_EXCLUDED_GIFT_IDS.has(gift.id))
      .map((gift) => giftValues.get(gift.id) ?? 0)
      .sort((a, b) => b - a);
    // A box can select among many gifts. Its value reflects the best options
    // while retaining a flexibility premium, rather than a fixed type rank.
    const topOptions = eligible.slice(0, Math.min(5, eligible.length));
    const optionValue = topOptions.length
      ? topOptions.reduce((sum, value) => sum + value, 0) / topOptions.length
      : 0;
    boxValues.set(box.id, optionValue * 1.35 + Math.sqrt(eligible.length) * 12);
  }

  return { giftValues, boxValues };
}

function getRemainingResourceValue(data, giftCounts, boxCounts, resourceValues) {
  let value = 0;
  for (const [giftId, count] of Object.entries(giftCounts)) {
    value += (resourceValues.giftValues.get(giftId) ?? 0) * count;
  }
  for (const [boxId, count] of Object.entries(boxCounts)) {
    value += (resourceValues.boxValues.get(boxId) ?? 0) * count;
  }
  return value;
}

function optimizeGiftsSingle({
  data,
  mode,
  students,
  inventory,
  _studentOffset = 0,
  _giftOffset = 0
}) {
  if (!data || !Array.isArray(data.giftDefinitions) ||
      !Array.isArray(data.students) ||
      !Array.isArray(data.selectionBoxDefinitions)) {
    throw new Error("贈り物最適化データの形式が正しくありません。");
  }
  if (!["exp", "goal", "save"].includes(mode)) {
    throw new Error('mode は "exp" / "goal" / "save" のいずれかです。');
  }
  if (!Array.isArray(students) || students.length === 0) {
    throw new Error("育成対象生徒を1名以上指定してください。");
  }

  const giftById = new Map(data.giftDefinitions.map((gift) => [gift.id, gift]));
  const orderedGifts = data.giftDefinitions.length
    ? data.giftDefinitions.map((_, i) =>
        data.giftDefinitions[(i + _giftOffset) % data.giftDefinitions.length])
    : data.giftDefinitions;
  const sourceStudentByName = new Map(
    data.students.map((student) => [student.studentName, student])
  );

  const selected = students.map((input, index) => {
    if (!sourceStudentByName.has(input.studentName)) {
      throw new Error(`生徒データが見つかりません: ${input.studentName}`);
    }
    if (!Number.isFinite(input.currentTotalExp) || input.currentTotalExp < 0) {
      throw new Error(`${input.studentName}: currentTotalExp が不正です。`);
    }
    if (mode !== "exp" &&
        (!Number.isFinite(input.targetTotalExp) ||
         input.targetTotalExp < 0)) {
      throw new Error(
        `${input.studentName}: targetTotalExp は0以上の数値で指定してください。`
      );
    }

    const source = sourceStudentByName.get(input.studentName);
    const compatibility = new Map(
      source.gifts.map((entry) => [entry.giftId, entry.exp])
    );
    for (const gift of data.giftDefinitions) {
      if (!compatibility.has(gift.id)) {
        throw new Error(`${input.studentName}: ${gift.name} の相性データがありません。`);
      }
    }

    const requiredExp = mode === "exp"
      ? Infinity
      : Math.max(0, input.targetTotalExp - input.currentTotalExp);

    return {
      index,
      studentName: input.studentName,
      currentTotalExp: input.currentTotalExp,
      targetTotalExp: input.targetTotalExp ?? null,
      requiredExp,
      giftExp: compatibility,
      gainedExp: 0,
      allocations: {},
      reachedInitially: requiredExp === 0,
      reached: requiredExp === 0
    };
  });

  if (selected.length > 1 && _studentOffset) {
    const offset = _studentOffset % selected.length;
    selected.push(...selected.splice(0, offset));
  }

  const giftCounts = cloneCounts(inventory?.giftCounts ?? {});
  const boxCounts = cloneCounts(inventory?.selectionBoxCounts ?? {});

  for (const [giftId, count] of Object.entries(giftCounts)) {
    if (!giftById.has(giftId)) throw new Error(`未知の贈り物IDです: ${giftId}`);
    assertNonNegativeInteger(count, `giftCounts.${giftId}`);
  }
  for (const box of data.selectionBoxDefinitions) {
    const count = boxCounts[box.id] ?? 0;
    assertNonNegativeInteger(count, `selectionBoxCounts.${box.id}`);
    boxCounts[box.id] = count;
  }
  for (const boxId of Object.keys(boxCounts)) {
    if (!data.selectionBoxDefinitions.some((box) => box.id === boxId)) {
      throw new Error(`未知の選択ボックスIDです: ${boxId}`);
    }
  }

  const boxByType = new Map(
    data.selectionBoxDefinitions.map((box) => [box.selectsGiftType, box])
  );
  const resourceValues = buildResourceValues(data);

  const allocations = [];
  let totalGiftExp = 0;
  let totalGiftsUsed = 0;
  let totalBoxesUsed = 0;

  function candidateScore(student, gift, source) {
    const rawExp = student.giftExp.get(gift.id);
    const remaining = mode === "exp"
      ? Infinity
      : Math.max(0, student.requiredExp - student.gainedExp);
    if (remaining <= 0) return null;

    const usefulExp = Math.min(rawExp, remaining);
    const progressGain = mode === "exp" ? rawExp : usefulExp / student.requiredExp;
    const completes = mode !== "exp" &&
      student.gainedExp + rawExp + EPS >= student.requiredExp &&
      student.gainedExp + EPS < student.requiredExp;

    const resourceCost = source === "owned"
      ? (resourceValues.giftValues.get(gift.id) ?? 0)
      : (resourceValues.boxValues.get(boxByType.get(gift.type).id) ?? 0);
    if (mode === "exp") {
      return [rawExp, -resourceCost];
    }
    // The first component gives absolute priority to newly completing a student.
    // Then maximize the summed progress-rate increase; finally prefer fewer boxes.
    return [
      completes ? 1 : 0,
      progressGain,
      -resourceCost
    ];
  }

  function findBestCandidate() {
    let best = null;
    let bestScore = null;

    for (const gift of orderedGifts) {
      const ownedCount = giftCounts[gift.id] ?? 0;
      const box = boxByType.get(gift.type); // 高級贈り物には選択ボックスが存在しない
      const availableBoxCount = box ? (boxCounts[box.id] ?? 0) : 0;
      if (ownedCount <= 0 && availableBoxCount <= 0) continue;

      for (const student of selected) {
        if (student.reached) continue;

        if (ownedCount > 0) {
          const score = candidateScore(student, gift, "owned");
          if (score && (bestScore === null || compareTuple(score, bestScore) > 0)) {
            best = { student, gift, source: "owned", boxId: null };
            bestScore = score;
          }
        }

        if (availableBoxCount > 0 && !BOX_EXCLUDED_GIFT_IDS.has(gift.id)) {
          const score = candidateScore(student, gift, "box");
          if (score && (bestScore === null || compareTuple(score, bestScore) > 0)) {
            best = { student, gift, source: "box", boxId: box.id };
            bestScore = score;
          }
        }
      }
    }
    return best;
  }

  // Assign one unit at a time. No per-student gift-count limit is imposed.
  while (true) {
    const best = findBestCandidate();
    if (!best) break;

    const { student, gift, source, boxId } = best;
    if (source === "owned") {
      giftCounts[gift.id] -= 1;
    } else {
      boxCounts[boxId] -= 1;
      totalBoxesUsed += 1;
    }

    const exp = student.giftExp.get(gift.id);
    student.gainedExp += exp;
    student.allocations[gift.id] = (student.allocations[gift.id] ?? 0) + 1;
    totalGiftExp += exp;
    totalGiftsUsed += 1;

    const allocation = allocations.find(
      (item) => item.studentName === student.studentName &&
        item.giftId === gift.id && item.source === source
    );
    if (allocation) {
      allocation.count += 1;
      allocation.exp += exp;
    } else {
      allocations.push({
        studentName: student.studentName,
        giftId: gift.id,
        giftName: gift.name,
        giftType: gift.type,
        source,
        sourceBoxId: boxId,
        count: 1,
        exp
      });
    }

    if (mode !== "exp" &&
        student.gainedExp + EPS >= student.requiredExp) {
      student.reached = true;
    }
  }

  const studentResults = selected.map((student) => {
    const totalExp = student.currentTotalExp + student.gainedExp;
    const progressRate = mode === "exp"
      ? null
      : student.requiredExp === 0
        ? 1
        : Math.min(1, student.gainedExp / student.requiredExp);

    return {
      studentName: student.studentName,
      currentTotalExp: student.currentTotalExp,
      targetTotalExp: student.targetTotalExp,
      requiredExp: Number.isFinite(student.requiredExp)
        ? student.requiredExp
        : null,
      gainedExp: student.gainedExp,
      resultingTotalExp: totalExp,
      reachedTarget: mode === "exp" ? null : student.reached,
      progressRate
    };
  });

  const reachedCount = mode === "exp"
    ? null
    : studentResults.filter((student) => student.reachedTarget).length;

  return {
    mode,
    method: mode === "exp" ? "exact-independent-allocation" : "multi-start-greedy-marginal-allocation",
    optimalityNote: mode === "exp"
      ? "現行モデルの条件下で総獲得EXPを最大化する厳密解です。"
      : "複数の生徒順・贈り物順で貪欲配分を試し、目的関数が最良の結果を採用します。大域最適性は保証しません。",
    summary: {
      selectedStudentCount: selected.length,
      reachedTargetCount: reachedCount,
      totalGiftExp,
      totalGiftsUsed,
      totalSelectionBoxesUsed: totalBoxesUsed,
      remainingResourceValue: getRemainingResourceValue(
        data, giftCounts, boxCounts, resourceValues
      ),
      summedProgressRate: mode === "exp"
        ? null
        : studentResults.reduce((sum, student) => sum + student.progressRate, 0)
    },
    studentResults,
    allocations: allocations.sort((a, b) =>
      a.studentName.localeCompare(b.studentName, "ja") ||
      a.giftName.localeCompare(b.giftName, "ja")
    ),
    remainingInventory: {
      giftCounts,
      selectionBoxCounts: boxCounts
    }
  };
}


/** Multi-start wrapper: vary deterministic tie orders and keep the best objective. */
export function optimizeGifts(args) {
  const { mode, students } = args ?? {};
  if (mode === "exp") return optimizeGiftsSingle(args);
  if (!Array.isArray(students) || students.length === 0) return optimizeGiftsSingle(args);

  const giftCount = args.data?.giftDefinitions?.length ?? 1;
  const studentCount = students.length;
  const giftOffsets = [0, 1, 3, 7, 13, 23, 37, 47];
  const studentOffsets = [0, 1, 2, 3, 5, 7, 11, 17];
  let best = null;
  let bestScore = null;

  for (let i = 0; i < giftOffsets.length; i += 1) {
    const candidate = optimizeGiftsSingle({
      ...args,
      _studentOffset: studentOffsets[i] % studentCount,
      _giftOffset: giftOffsets[i] % giftCount
    });
    const score = mode === "exp"
      ? [
          candidate.summary.totalGiftExp,
          candidate.summary.remainingResourceValue,
          -candidate.summary.totalGiftsUsed
        ]
      : [
          candidate.summary.reachedTargetCount,
          candidate.summary.summedProgressRate,
          candidate.summary.remainingResourceValue,
          -candidate.summary.totalGiftsUsed
        ];
    if (bestScore === null || compareTuple(score, bestScore) > 0) {
      best = candidate;
      bestScore = score;
    }
  }

  const rank = new Map(students.map((student, index) => [student.studentName, index]));
  best.studentResults.sort((a, b) => rank.get(a.studentName) - rank.get(b.studentName));
  return best;
}
