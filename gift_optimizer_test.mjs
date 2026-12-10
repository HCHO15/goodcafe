import assert from "node:assert/strict";
import fs from "node:fs";
import { optimizeGifts } from "./gift_optimizer.js";

const data = JSON.parse(
  fs.readFileSync(new URL("./gift_optimization_data.json", import.meta.url), "utf8")
);

// 1) Mode 1: all selected students only; one gift can be assigned repeatedly.
const repeatResult = optimizeGifts({
  data,
  mode: "exp",
  students: [{ studentName: "アイリ", currentTotalExp: 0 }],
  inventory: {
    giftCounts: { wavecat: 5 },
    selectionBoxCounts: {}
  }
});
assert.equal(repeatResult.summary.totalGiftExp, 100);
assert.equal(repeatResult.allocations[0].count, 5);
assert.equal(repeatResult.summary.selectedStudentCount, 1);

// 2) Mode 2: a target can be reached and no further gifts are assigned to that student.
const goalResult = optimizeGifts({
  data,
  mode: "goal",
  students: [
    { studentName: "アイリ", currentTotalExp: 0, targetTotalExp: 240 },
    { studentName: "アカリ", currentTotalExp: 0, targetTotalExp: 120 }
  ],
  inventory: {
    giftCounts: { "beautiful-bouquet": 1, wavecat: 2 },
    selectionBoxCounts: {
      "normal-gift-selection-box": 1
    }
  }
});
assert.ok(goalResult.summary.reachedTargetCount >= 1);
for (const row of goalResult.studentResults) {
  if (row.reachedTarget) {
    assert.ok(row.gainedExp >= row.requiredExp);
  }
}

// 3) Mode 3: selection boxes are tracked separately from owned gifts.
const saveResult = optimizeGifts({
  data,
  mode: "save",
  students: [{ studentName: "アイリ", currentTotalExp: 0, targetTotalExp: 240 }],
  inventory: {
    giftCounts: { "beautiful-bouquet": 1 },
    selectionBoxCounts: {
      "normal-gift-selection-box": 3
    }
  }
});
assert.equal(saveResult.summary.reachedTargetCount, 1);
assert.equal(saveResult.summary.totalSelectionBoxesUsed, 0);

// 4) Only the selected students appear in the result.
assert.deepEqual(
  saveResult.studentResults.map((row) => row.studentName),
  ["アイリ"]
);

// 5) Goal/save modes use multi-start search and keep the requested student order.
assert.equal(goalResult.method, "multi-start-greedy-marginal-allocation");
const reorderedGoal = optimizeGifts({
  data,
  mode: "goal",
  students: [
    { studentName: "アカリ", currentTotalExp: 0, targetTotalExp: 120 },
    { studentName: "アイリ", currentTotalExp: 0, targetTotalExp: 240 }
  ],
  inventory: {
    giftCounts: { "beautiful-bouquet": 1, wavecat: 2 },
    selectionBoxCounts: {
      "normal-gift-selection-box": 1
    }
  }
});
assert.deepEqual(
  reorderedGoal.studentResults.map((row) => row.studentName),
  ["アカリ", "アイリ"]
);

// 6) Unknown gift IDs are rejected.
assert.throws(() => optimizeGifts({
  data,
  mode: "exp",
  students: [{ studentName: "アイリ", currentTotalExp: 0 }],
  inventory: { giftCounts: { unknown: 1 } }
}));

console.log("All gift optimizer tests passed.");

// 6) A target lower than the current bond is treated as already achieved.
const alreadyReached = optimizeGifts({
  data,
  mode: "goal",
  students: [{ studentName: "アイリ", currentTotalExp: 500, targetTotalExp: 300 }],
  inventory: { giftCounts: { wavecat: 2 }, selectionBoxCounts: {} }
});
assert.equal(alreadyReached.studentResults[0].reachedTarget, true);
assert.equal(alreadyReached.studentResults[0].gainedExp, 0);


// 7) The four universal gifts are excluded from BOTH selection-box pools,
// but remain usable when they are in owned inventory.
const boxExcludedGifts = [
  { id: "beautiful-bouquet", boxId: "normal-gift-selection-box" },
  { id: "refreshing-bouquet", boxId: "normal-gift-selection-box" },
  { id: "sparkling-bouquet", boxId: "normal-gift-selection-box" },
  { id: "hatsune-miku-photo-card", boxId: "normal-gift-selection-box" }
];
for (const { id, boxId } of boxExcludedGifts) {
  const boxOnlyResult = optimizeGifts({
    data,
    mode: "exp",
    students: [{ studentName: "アイリ", currentTotalExp: 0 }],
    inventory: {
      giftCounts: {},
      selectionBoxCounts: {
        "normal-gift-selection-box": 1
      }
    }
  });
  assert.ok(
    boxOnlyResult.allocations.every((row) => row.giftId !== id),
    `${id} must not be selectable from a box`
  );
  assert.ok(
    boxOnlyResult.allocations.every((row) => row.source === "box"),
    "allocations from box-only inventory must be marked as box-sourced"
  );

  const ownedResult = optimizeGifts({
    data,
    mode: "exp",
    students: [{ studentName: "アイリ", currentTotalExp: 0 }],
    inventory: {
      giftCounts: { [id]: 1 },
      selectionBoxCounts: {}
    }
  });
  assert.equal(ownedResult.allocations.length, 1, `${id} should remain usable from owned inventory`);
  assert.equal(ownedResult.allocations[0].giftId, id);
  assert.equal(ownedResult.allocations[0].source, "owned");
}

// 8) Resource-saving tie-break: preserve the universal bouquet when both
// targets can be reached with two normal selection boxes instead.
for (const mode of ["goal", "save"]) {
  const preserveBouquet = optimizeGifts({
    data,
    mode,
    students: [
      { studentName: "アイリ", currentTotalExp: 0, targetTotalExp: 15 },
      { studentName: "アイリ（バンド）", currentTotalExp: 0, targetTotalExp: 15 }
    ],
    inventory: {
      giftCounts: { "beautiful-bouquet": 1 },
      selectionBoxCounts: {
        "normal-gift-selection-box": 2
      }
    }
  });
  assert.equal(preserveBouquet.summary.reachedTargetCount, 2);
  assert.equal(preserveBouquet.remainingInventory.giftCounts["beautiful-bouquet"], 1);
  assert.equal(preserveBouquet.summary.totalSelectionBoxesUsed, 2);
  assert.equal(
    preserveBouquet.allocations.some((row) => row.giftId === "beautiful-bouquet"),
    false
  );
  assert.ok(preserveBouquet.allocations.every((row) => row.source === "box"));
}

