/**
 * Cafe data helpers. Kept independent from the existing gift optimizer.
 * Student variants are keyed by sourceVariantId; characterTag groups outfits
 * belonging to the same character for the cafe's mutually-exclusive draw rule.
 */
export function buildCafeData(giftData, furnitureData) {
  if (!giftData?.students || !furnitureData?.furniture) {
    throw new TypeError('giftData.students と furnitureData.furniture が必要です。');
  }

  const studentsById = new Map();
  const studentsByCharacter = new Map();
  for (const student of giftData.students) {
    if (!student.sourceVariantId || !student.studentName || !student.characterTag) {
      throw new Error(`生徒データの必須項目が不足しています: ${student.studentName ?? '(名称不明)'}`);
    }
    if (studentsById.has(student.sourceVariantId)) {
      throw new Error(`生徒IDが重複しています: ${student.sourceVariantId}`);
    }
    studentsById.set(student.sourceVariantId, student);
    const group = studentsByCharacter.get(student.characterTag) ?? [];
    group.push(student.sourceVariantId);
    studentsByCharacter.set(student.characterTag, group);
  }

  const furnitureById = new Map();
  for (const furniture of furnitureData.furniture) {
    if (furnitureById.has(furniture.id)) throw new Error(`家具IDが重複しています: ${furniture.id}`);
    const linkedStudents = (furniture.studentIds ?? []).map(id => {
      const student = studentsById.get(id);
      if (!student) throw new Error(`${furniture.name}: 未登録の生徒ID ${id}`);
      return student;
    });
    furnitureById.set(furniture.id, { ...furniture, linkedStudents });
  }

  return {
    students: [...studentsById.values()],
    studentsById,
    studentsByCharacter,
    furniture: [...furnitureById.values()],
    furnitureById,
    getFurnitureForStudentVariant(studentId) {
      return [...furnitureById.values()].filter(item => item.studentIds.includes(studentId));
    },
    getCharacterVariants(studentId) {
      const student = studentsById.get(studentId);
      return student ? [...(studentsByCharacter.get(student.characterTag) ?? [])] : [];
    }
  };
}

/** Returns whether two student variants represent the same character. */
export function areSameCharacter(studentA, studentB) {
  return Boolean(studentA && studentB && studentA.characterTag === studentB.characterTag);
}

/* ---------- Layout validation (20x20 grid) ---------- */
export const CAFE_GRID_SIZE = 20;
export const POPUP_EMPTY_CELL_COUNT = 6;

const inBounds = (x, y, width, height, size) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 &&
  width > 0 && height > 0 && x + width <= size && y + height <= size;

/**
 * Validate one cafe layout. A placement is { furnitureId, x, y, rotation?, wallEdge? }.
 * rotation is 0 or 90 for ordinary rotatable furniture. Wall decorations are
 * fixed to top/right with the long side aligned along the wall.
 */
export function validateCafeLayout({ furniture, placements, popupEmptyCells = [], gridSize = CAFE_GRID_SIZE }) {
  const errors = [];
  const furnitureById = furniture instanceof Map
    ? furniture
    : new Map((furniture ?? []).map(item => [item.id, item]));
  const occupied = new Map();

  if (!Array.isArray(placements)) errors.push('家具配置一覧が配列ではありません。');
  for (const [index, placement] of (Array.isArray(placements) ? placements : []).entries()) {
    const item = furnitureById.get(placement.furnitureId);
    if (!item) { errors.push(`配置${index + 1}: 家具ID ${placement.furnitureId ?? '(未指定)'} が見つかりません。`); continue; }
    if (item.popupBlock) continue; // 生徒用空きマスの指定（家具ではない）

    let width = item.width;
    let height = item.height;
    if (item.wallRequired) {
      if (!['top', 'right'].includes(placement.wallEdge)) {
        errors.push(`${item.name}: 壁装飾には wallEdge='top' または 'right' が必要です。`);
        continue;
      }
      if (placement.rotation && placement.rotation !== 0) {
        errors.push(`${item.name}: 壁装飾は回転できません。`);
        continue;
      }
      // The longer side always follows the wall; the shorter side extends inward.
      const longSide = Math.max(item.width, item.height);
      const shortSide = Math.min(item.width, item.height);
      if (placement.wallEdge === 'top') {
        width = longSide; height = shortSide;
        if (placement.y !== 0) errors.push(`${item.name}: 上辺の壁装飾は y=0 に配置してください。`);
      } else {
        width = shortSide; height = longSide;
        if (placement.x !== gridSize - width) errors.push(`${item.name}: 右辺の壁装飾は盤面右端に接する必要があります。`);
      }
    } else {
      const rotation = placement.rotation ?? 0;
      if (![0, 90].includes(rotation)) { errors.push(`${item.name}: rotation は0または90にしてください。`); continue; }
      if (rotation === 90 && !item.rotatable) { errors.push(`${item.name}: 回転できない家具です。`); continue; }
      if (rotation === 90) [width, height] = [height, width];
    }

    if (!inBounds(placement.x, placement.y, width, height, gridSize)) {
      errors.push(`${item.name}: 配置が盤面（${gridSize}×${gridSize}）の範囲外です。`);
      continue;
    }
    for (let y = placement.y; y < placement.y + height; y++) {
      for (let x = placement.x; x < placement.x + width; x++) {
        const key = `${x},${y}`;
        if (occupied.has(key)) errors.push(`${item.name}: ${key} が ${occupied.get(key)} と重複しています。`);
        else occupied.set(key, item.name);
      }
    }
  }

  if (!Array.isArray(popupEmptyCells) || popupEmptyCells.length < POPUP_EMPTY_CELL_COUNT) {
    errors.push(`ポップアップ用の空きマスを${POPUP_EMPTY_CELL_COUNT}マス以上指定してください。`);
  }
  const popupSeen = new Set();
  for (const cell of Array.isArray(popupEmptyCells) ? popupEmptyCells : []) {
    const { x, y } = cell ?? {};
    const key = `${x},${y}`;
    if (!inBounds(x, y, 1, 1, gridSize)) { errors.push(`ポップアップ空きマス ${key} が盤面外です。`); continue; }
    if (popupSeen.has(key)) errors.push(`ポップアップ空きマス ${key} が重複しています。`);
    popupSeen.add(key);
    if (y === 0 || x === gridSize - 1) {
      errors.push(`ポップアップ空きマス ${key} は壁際（上辺・右辺）に配置できません。`);
    }
    if (occupied.has(key)) errors.push(`ポップアップ空きマス ${key} に家具（${occupied.get(key)}）が配置されています。`);
  }

  return {
    valid: errors.length === 0,
    errors,
    occupiedCells: occupied.size,
    occupied,
    popupEmptyCells: popupSeen.size
  };
}
