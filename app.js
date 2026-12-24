import { optimizeGifts } from "./gift_optimizer.js?v=57";
import { buildCafeData } from "./cafe_data.js?v=57";
import { planGapFillers } from "./cafe_gapfill.js?v=57";

const $ = (selector) => document.querySelector(selector);
// カフェ入力欄はUI配置変更時に未配置となる場合があるため、既定値で安全に読み取る。
const readValue = (selector, fallback) => {
  const element = $(selector);
  return element ? element.value : String(fallback);
};
const writeValue = (selector, value) => {
  const element = $(selector);
  if (element) element.value = String(value);
};
const dataStatus = $("#data-status");
let giftData;
let bondData;
let furnitureData;
let cafeData;
let cafeTargets = [];
let cafeWorker = null;
let fillGapsRun = false;
let cafeNowApi = null;
let currentCafeResult = null;
let currentCafeMode = "target-exp";
let comparedCafeLayoutIds = [];
const CAFE_LAYOUTS_KEY = "ba-bond-cafe-saved-layouts-v1";
const CAFE_STORAGE_KEY = "ba-bond-cafe-optimizer-stage7-v1";
let lastResult = null;
let selectedStudents = [];
const STORAGE_KEY = "ba-bond-gift-optimizer-stage2-v1";

const fmt = (n) => Number(n || 0).toLocaleString("ja-JP");
const levelMap = () => new Map(bondData.levels.map((x) => [x.level, x]));
const currentMode = () => document.querySelector('input[name="mode"]:checked')?.value || "exp";
const getCafeMode = () => document.querySelector('input[name="cafe-mode"]:checked')?.value || "target-exp";

async function loadData() {
  const [giftRes, bondRes, furnitureRes] = await Promise.all([
    fetch("./gift_optimization_data.json", { cache: "no-cache" }),
    fetch("./bond_exp.json", { cache: "no-cache" }),
    fetch("./furniture_data.json", { cache: "no-cache" })
  ]);
  if (!giftRes.ok || !bondRes.ok || !furnitureRes.ok) throw new Error("データファイルを読み込めません。");
  giftData = await giftRes.json();
  bondData = await bondRes.json();
  furnitureData = await furnitureRes.json();
  cafeData = buildCafeData(giftData, furnitureData);
  populateFurnitureTypeFilter();
  if (giftData.studentCount !== giftData.students.length || giftData.giftCount !== giftData.giftDefinitions.length) {
    throw new Error("贈り物データの件数が想定と異なります。");
  }
  dataStatus.textContent = `データ読込済み：生徒${giftData.studentCount}名／贈り物${giftData.giftCount}種類／家具${furnitureData.furniture.length}種類`;
  dataStatus.classList.add("ready");
  populateStudentOptions();
  renderGiftInventory();
  renderBoxInventory();
  renderFurnitureInventory();
  renderCafeBoxInventory();
  restoreInputs();
  restoreCafeInputs();
  reflectGiftTargets();
  renderCafeSavedLayouts();
}

// 生徒の並び順：五十音順。漢字名は読みを下の表で与える（新しい漢字名の生徒を追加したらここにも追記）。
const STUDENT_READINGS = { "御坂美琴": "ミサカミコト", "佐天涙子": "サテンルイコ", "初音ミク": "ハツネミク", "食蜂操祈": "ショクホウミサキ" };
const jaCollator = new Intl.Collator("ja");
const sortStudentsByKana = (students) => [...students].sort((a, b) =>
  jaCollator.compare(STUDENT_READINGS[a.studentName] ?? a.studentName, STUDENT_READINGS[b.studentName] ?? b.studentName));

function populateStudentOptions() {
  $("#student-options").innerHTML = sortStudentsByKana(giftData.students)
    .map((s) => `<option value="${escapeHtml(s.studentName)}"></option>`).join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  })[c]);
}

function renderStudentList() {
  const root = $("#selected-students");
  const query = $("#student-search").value.trim().toLocaleLowerCase("ja");
  const selectedByName = new Map(selectedStudents.map((s, i) => [s.studentName, { ...s, index:i }]));
  const selectedOnly = $("#student-selected-only").getAttribute("aria-pressed") === "true";
  const students = sortStudentsByKana(giftData.students).filter(s => s.studentName.toLocaleLowerCase("ja").includes(query) && (!selectedOnly || selectedByName.has(s.studentName)));
  $("#student-count").textContent = `${selectedStudents.length}名選択中`;
  root.className = "student-list student-tiles";
  root.innerHTML = students.map(student => {
    const selected = selectedByName.get(student.studentName);
    const idx = selected?.index;
    return `<article class="student-tile ${selected ? "is-selected" : ""}" data-student-name="${escapeHtml(student.studentName)}" tabindex="0" aria-pressed="${!!selected}">
      <img class="student-tile-image" src="./images/students/${encodeURIComponent(student.studentName)}.png" alt="" loading="lazy" onerror="this.classList.add('image-missing')">
      <div class="student-tile-content"><div class="student-tile-toggle">${escapeHtml(student.studentName)}</div>
      ${selected ? `<div class="student-tile-fields" data-index="${idx}">
        <label class="f-cur" title="現在の絆"><i>現</i><select data-field="currentLevel" aria-label="現在の絆">${levelOptions(selected.currentLevel)}</select></label>
        <label class="f-exp" title="余りEXP"><i>余</i><input type="number" min="0" step="1" inputmode="numeric" data-field="partialExp" aria-label="余りEXP" placeholder="EXP" value="${selected.partialExp || ""}"></label>
        <label class="f-tgt" title="目標の絆"><i>目</i><select data-field="targetLevel" aria-label="目標の絆">${levelOptions(selected.targetLevel)}</select></label>
      </div>` : ""}</div>
    </article>`;
  }).join("") || `<div class="empty-state">${selectedOnly ? "選択中の生徒がいません。" : "該当する生徒がいません。"}</div>`;
  const toggleStudent = tile => {
    const name = tile.dataset.studentName;
    const index = selectedStudents.findIndex(s => s.studentName === name);
    if (index >= 0) selectedStudents.splice(index, 1);
    else selectedStudents.push({ studentName:name, currentLevel:1, partialExp:0, targetLevel:50 });
    renderStudentList(); saveInputs(); reflectGiftTargets();
  };
  root.querySelectorAll(".student-tile").forEach(tile => {
    tile.addEventListener("click", event => {
      if (event.target.closest("input,select")) return;
      toggleStudent(tile);
    });
    tile.addEventListener("keydown", event => {
      if (event.target === tile && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault(); toggleStudent(tile);
      }
    });
  });
  root.querySelectorAll("[data-field]").forEach(el => {
    const update = () => {
      const idx = Number(el.closest(".student-tile-fields").dataset.index);
      selectedStudents[idx][el.dataset.field] = Number(el.value || 0);
      saveInputs();
    };
    el.addEventListener("change", update);
    if (el.dataset.field === "partialExp") el.addEventListener("input", update);
  });
  updateModeFields();
  renderFurnitureInventory();
}


function levelOptions(selected) {
  return bondData.levels.map((x) =>
    `<option value="${x.level}" ${x.level === selected ? "selected" : ""}>${x.level}</option>`
  ).join("");
}

function renderGiftInventory() {
  const query = $("#gift-search").value.trim().toLocaleLowerCase("ja");
  const type = $("#gift-type-filter").value;
  const gifts = giftData.giftDefinitions.filter(g =>
    (type === "all" || g.type === type) && g.name.toLocaleLowerCase("ja").includes(query)
  );
  const counts = readGiftCounts();
  $("#gift-inventory").innerHTML = gifts.map(g => `
    <article class="inventory-tile gift-tile ${(counts[g.id] || 0) > 0 ? "has-count" : ""}">
      <img src="./images/presents/${encodeURIComponent(g.name)}.png" data-gift-badge="${escapeHtml(g.id)}" alt="" loading="lazy" onerror="this.classList.add('image-missing')">
      <div class="tile-text"><div class="inventory-tile-name" title="${escapeHtml(g.name)}">${escapeHtml(g.name)}</div>
      <small>${g.type === "high" ? "高級" : "通常"}</small></div>
      <label><input type="number" min="0" step="1" inputmode="numeric" data-gift-id="${escapeHtml(g.id)}" aria-label="${escapeHtml(g.name)}の所持数" value="${counts[g.id] || 0}"></label>
    </article>`).join("") || `<div class="empty-state">該当する贈り物がありません。</div>`;
  $("#gift-inventory").querySelectorAll("[data-gift-id]").forEach(input => input.addEventListener("input", () => { input.closest(".inventory-tile").classList.toggle("has-count", Number(input.value) > 0); saveInputs(); }));
}


function readGiftCounts() {
  const saved = loadSaved();
  return saved.giftCounts || {};
}

function renderBoxInventory() {
  const saved = loadSaved();
  $("#box-inventory").innerHTML = giftData.selectionBoxDefinitions.map((b) => `
    <label class="box-row"><span class="box-name"><img src="./images/items/${encodeURIComponent(b.name)}.png" alt="" loading="lazy" onerror="this.classList.add('image-missing')"><em>${escapeHtml(b.name)}</em></span>
      <input type="number" min="0" step="1" inputmode="numeric" data-box-id="${b.id}" value="${saved.boxCounts?.[b.id] || 0}">
    </label>`).join("");
  $("#box-inventory").querySelectorAll("[data-box-id]").forEach((input) =>
    input.addEventListener("input", saveInputs));
}

function collectInventory() {
  const giftCounts = {};
  giftData.giftDefinitions.forEach((g) => {
    const saved = loadSaved();
    const visible = $(`[data-gift-id="${CSS.escape(g.id)}"]`);
    giftCounts[g.id] = visible ? Number(visible.value || 0) : Number(saved.giftCounts?.[g.id] || 0);
  });
  const selectionBoxCounts = {};
  giftData.selectionBoxDefinitions.forEach((b) => {
    const input = $(`[data-box-id="${CSS.escape(b.id)}"]`);
    selectionBoxCounts[b.id] = Number(input?.value || 0);
  });
  return { giftCounts, selectionBoxCounts };
}


function loadCafeSaved() {
  try { return JSON.parse(localStorage.getItem(CAFE_STORAGE_KEY) || "{}"); }
  catch { return {}; }
}

function saveCafeInputs() {
  if (!furnitureData) return;
  const saved = loadCafeSaved();
  const ownedCounts = { ...(saved.ownedCounts || {}) };
  document.querySelectorAll("[data-furniture-id]").forEach(input => { ownedCounts[input.dataset.furnitureId] = Number(input.value || 0); });
  const boxCounts = {};
  const enabledSelectionBoxes = {};
  document.querySelectorAll("[data-cafe-box-id]").forEach(input => {
    const id = input.dataset.cafeBoxId;
    boxCounts[id] = Number($(`[data-cafe-box-count=\"${id}\"]`)?.value || 0);
    enabledSelectionBoxes[id] = input.checked;
  });
  const payload = {
    ...saved, ownedCounts, boxCounts, enabledSelectionBoxes,
    targetIds: cafeTargets,
    mode: getCafeMode(),
    touchesPerUpdate: [Number(readValue("#cafe-touch-1", 1)), Number(readValue("#cafe-touch-2", 1))],
    iterations: Number(readValue("#cafe-iterations", 100) || 100),
    sampleCount: Number(readValue("#cafe-samples", 500) || 500),
    layoutSeed: readValue("#cafe-layout-seed", ""),
    fillGaps: Boolean($("#cafe-fill-gaps")?.checked)
  };
  localStorage.setItem(CAFE_STORAGE_KEY, JSON.stringify(payload));
  $("#cafe-save-state").textContent = "保存済み";
}

function restoreCafeInputs() {
  const saved = loadCafeSaved();
  cafeTargets = Array.isArray(saved.targetIds) ? saved.targetIds : [];
  const mode = document.querySelector(`input[name="cafe-mode"][value="${saved.mode || "target-exp"}"]`);
  if (mode) mode.checked = true;
  writeValue("#cafe-touch-1", saved.touchesPerUpdate?.[0] || 1);
  writeValue("#cafe-touch-2", saved.touchesPerUpdate?.[1] || 1);
  writeValue("#cafe-iterations", saved.iterations || 100);
  writeValue("#cafe-samples", saved.sampleCount || 500);
  writeValue("#cafe-layout-seed", saved.layoutSeed ?? "");
  if ($("#cafe-fill-gaps")) $("#cafe-fill-gaps").checked = Boolean(saved.fillGaps);
  renderFurnitureInventory();
  renderCafeBoxInventory();
}

/** 家具の並び（五十音順）：数字始まり → 英字始まり → 五十音（読みは furniture_data.json の reading、無ければ名前）。 */
const furnitureSortKey = item => {
  const text = (item.reading || item.name).normalize("NFKC");
  const first = text[0] || "";
  return { group: /[0-9]/.test(first) ? 0 : /[A-Za-z]/.test(first) ? 1 : 2, text };
};
/** ゲーム内名前順：数字 → 英字 → 頭文字がかな（五十音）→ 頭文字が漢字（頭文字の音読みの五十音）。 */
const gameNameSortKey = item => {
  const name = item.name.normalize("NFKC");
  const first = name[0] || "";
  if (/[0-9]/.test(first)) return { group: 0, key: name, text: name };
  if (/[A-Za-z]/.test(first)) return { group: 1, key: name, text: name };
  if (/[぀-ヿ]/.test(first)) return { group: 2, key: name, text: name };
  const on = furnitureData.kanjiOnReadings?.[first] ?? item.reading ?? name;
  return { group: 3, key: on, text: item.reading || name };
};
const furnitureCollator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
function sortFurniture(list, mode = "kana") {
  if (mode === "game") {
    return list.map(item => ({ item, k: gameNameSortKey(item) }))
      .sort((a, b) => a.k.group - b.k.group || furnitureCollator.compare(a.k.key, b.k.key) || furnitureCollator.compare(a.k.text, b.k.text))
      .map(x => x.item);
  }
  return list.map(item => ({ item, key: furnitureSortKey(item) }))
    .sort((a, b) => a.key.group - b.key.group || furnitureCollator.compare(a.key.text, b.key.text))
    .map(x => x.item);
}

function populateFurnitureTypeFilter() {
  const select = $("#furniture-type-filter");
  const types = [...new Set(furnitureData.furniture.map(item => item.type).filter(Boolean))];
  select.innerHTML = `<option value="all">全種類</option>` + types.map(t => `<option>${escapeHtml(t)}</option>`).join("");
}

function renderFurnitureInventory() {
  if (!furnitureData) return;
  const saved = loadCafeSaved();
  const query = $("#furniture-search").value.trim().toLocaleLowerCase("ja");
  const rank = $("#furniture-rank-filter").value;
  const targetIds = new Set(selectedStudents.map(s => giftData.students.find(st => st.studentName === s.studentName)?.sourceVariantId).filter(Boolean));
  const isTarget = item => (item.studentIds || []).some(id => targetIds.has(id));
  const type = $("#furniture-type-filter").value;
  const targetOnly = $("#furniture-target-only").getAttribute("aria-pressed") === "true";
  const items = sortFurniture(furnitureData.furniture, $("#furniture-sort").value).filter(item =>
    (rank === "all" || item.rank === rank) &&
    (type === "all" || item.type === type) &&
    (!targetOnly || isTarget(item)) &&
    `${item.name} ${(item.studentNames || []).join(" ")}`.toLocaleLowerCase("ja").includes(query)
  );
  $("#furniture-inventory").innerHTML = items.map(item => `
    <article class="inventory-tile furniture-tile ${Number(saved.ownedCounts?.[item.id] || 0) > 0 ? "has-count" : ""} ${isTarget(item) ? "is-target" : ""}"${isTarget(item) ? ' title="育成対象の生徒に対応"' : ""}>
      <img src="./images/furniture/${encodeURIComponent(item.name)}.png" data-students="${escapeHtml((item.studentNames || []).join("|"))}" alt="" loading="lazy" onerror="this.classList.add('image-missing')">
      <div class="tile-text"><div class="inventory-tile-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
      <small title="${escapeHtml((item.studentNames || []).join("・"))}">${escapeHtml(item.rank)}・${item.width}×${item.height}${item.wallRequired ? "・壁" : ""}${item.studentNames?.length ? "・" + escapeHtml(item.studentNames.join("・")) : ""}</small></div>
      <label><input type="number" min="0" step="1" inputmode="numeric" data-furniture-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.name)}の所持数" value="${Number(saved.ownedCounts?.[item.id] || 0)}"></label>
    </article>`).join("") || `<div class="empty-state">該当する家具がありません。</div>`;
  $("#furniture-inventory").querySelectorAll("[data-furniture-id]").forEach(input => input.addEventListener("input", () => { input.closest(".inventory-tile").classList.toggle("has-count", Number(input.value) > 0); saveCafeInputs(); }));
}


function renderCafeBoxInventory() {
  const saved = loadCafeSaved();
  const boxes = furnitureData?.selectionBoxes || [
    {id:"white",name:"家具選択ボックス（白）",rank:"初級"},
    {id:"blue",name:"家具選択ボックス（青）",rank:"中級"},
    {id:"orange",name:"家具選択ボックス（橙）",rank:"上級"},
    {id:"purple",name:"家具選択ボックス（紫）",rank:"最上級"}
  ];
  $("#cafe-box-inventory").innerHTML = boxes.map(box => `
    <div class="cafe-box-row"><label title="${escapeHtml(box.name)}を使用"><input type="checkbox" data-cafe-box-id="${box.id}" ${saved.enabledSelectionBoxes?.[box.id] === false ? "" : "checked"}> <img src="./images/items/${encodeURIComponent(box.name)}.png" alt="" loading="lazy" onerror="this.classList.add('image-missing')"><em>${escapeHtml(box.name.replace("選択ボックス", "BOX"))}</em></label><input type="number" min="0" step="1" data-cafe-box-count="${box.id}" aria-label="${escapeHtml(box.name)}の個数" value="${Number(saved.boxCounts?.[box.id] || 0)}"></div>`).join("");
  $("#cafe-box-inventory").querySelectorAll("input").forEach(input => input.addEventListener("input", saveCafeInputs));
  $("#cafe-box-inventory").querySelectorAll("input[type=checkbox]").forEach(input => input.addEventListener("change", saveCafeInputs));
}

function reflectGiftTargets() {
  cafeTargets = selectedStudents.map(selected => giftData.students.find(student => student.studentName === selected.studentName)?.sourceVariantId).filter(Boolean);
  cafeTargets = [...new Set(cafeTargets)];
  saveCafeInputs();
}

function getCafePlacementSize(item, placement) {
  let width = item.width, height = item.height;
  if (item.wallRequired) {
    const longSide = Math.max(item.width, item.height);
    const shortSide = Math.min(item.width, item.height);
    [width, height] = placement.wallEdge === "right" ? [shortSide, longSide] : [longSide, shortSide];
  } else if (placement.rotation === 90) [width, height] = [height, width];
  return { width, height };
}

function cafeTilesTouch(a, b) {
  const verticalTouch = (a.x + a.width === b.x || b.x + b.width === a.x) &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height);
  const horizontalTouch = (a.y + a.height === b.y || b.y + b.height === a.y) &&
    Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width);
  return verticalTouch || horizontalTouch;
}

/** 穴埋め用家具（生徒誘引効果なし）。設定が有効な結果にだけ、最後に残った空きマスを最少個数で埋める。 */
function ensureFillers(best) {
  for (const store of [best.store1, best.store2]) {
    if (!store) continue;
    if (!best.fillGaps) { delete store.fillers; continue; }
    if (store.fillers) continue;
    const blocked = Array.from({ length: 20 }, () => Array(20).fill(false));
    const block = (x, y, w, h) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (blocked[j]?.[i] !== undefined) blocked[j][i] = true; };
    for (const placement of store.placements) {
      const item = furnitureData.furniture.find(f => f.id === placement.furnitureId);
      if (!item) continue;
      const size = getCafePlacementSize(item, placement);
      block(placement.x, placement.y, size.width, size.height);
    }
    for (const o of store.fixedObjects || []) block(o.x, o.y, o.width, o.height);
    for (const c of store.popupEmptyCells || []) block(c.x, c.y, 1, 1);
    store.fillers = planGapFillers(blocked).pieces;
  }
}

/** 配置の各家具について、サイズ・色相・説明文を求める（画面表示と画像出力で共通）。 */
function layoutBoardTiles(store, storeNo, colorSeed = 0) {
  const palette = [8, 38, 68, 98, 128, 158, 188, 218, 248, 278, 308, 338];
  const colored = [];
  const tiles = [];
  for (const [index, placement] of store.placements.entries()) {
    const item = furnitureData.furniture.find(f => f.id === placement.furnitureId);
    if (!item) continue;
    const size = getCafePlacementSize(item, placement);
    const rect = { ...placement, ...size, item };
    let hash = (colorSeed + storeNo * 7919 + index * 104729) >>> 0;
    for (const ch of item.id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
    const start = hash % palette.length;
    const neighbors = colored.filter(previous => cafeTilesTouch(rect, previous.rect));
    let chosen = start;
    let bestDistance = -1;
    for (let offset = 0; offset < palette.length; offset++) {
      const candidate = (start + offset) % palette.length;
      const distance = neighbors.length
        ? Math.min(...neighbors.map(previous => {
            const raw = Math.abs(candidate - previous.paletteIndex);
            return Math.min(raw, palette.length - raw);
          }))
        : palette.length;
      if (distance > bestDistance) { bestDistance = distance; chosen = candidate; }
      if (distance >= 3) break;
    }
    const source = placement.inventorySource === "selection-box"
      ? `選択ボックス（${placement.selectionBox}）` : "所持家具";
    const rotationText = item.wallRequired ? `壁：${placement.wallEdge}` : `回転：${placement.rotation || 0}°`;
    const title = `${item.name}／${size.width}×${size.height}／座標(${placement.x},${placement.y})／${rotationText}／${source}`;
    tiles.push({ item, placement, size, hue: palette[chosen], title });
    colored.push({ rect, paletteIndex: chosen });
  }
  return tiles;
}

function renderCafeBoard(store, storeNo, colorSeed = 0) {
  const cells = [];
  const popup = new Set((store.popupEmptyCells || []).map(cell => `${cell.x},${cell.y}`));
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
    const key = `${x},${y}`;
    cells.push(`<div class="cafe-cell ${popup.has(key) ? "popup-cell" : ""}" style="grid-column:${x+1};grid-row:${y+1}">${popup.has(key) ? "空" : ""}</div>`);
  }
  const fixedTiles = (store.fixedObjects || []).map(o => {
    const names = (o.studentIds || []).map(id => giftData.students.find(s => s.sourceVariantId === id)?.studentName || id);
    const title = `設置済み（現在のカフェ）／${o.width}×${o.height}／座標(${o.x},${o.y})${names.length ? `／対象：${names.join("、")}` : ""}`;
    return `<div class="cafe-fixed" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" style="grid-column:${o.x+1}/span ${o.width};grid-row:${o.y+1}/span ${o.height}"><span>設置済み</span></div>`;
  });
  const fillerTiles = (store.fillers || []).map(f => {
    const title = `穴埋め用家具（誘引効果なし）／${f.width}×${f.height}／座標(${f.x},${f.y})`;
    return `<div class="cafe-filler" title="${title}" aria-label="${title}" style="grid-column:${f.x+1}/span ${f.width};grid-row:${f.y+1}/span ${f.height}"></div>`;
  });
  const fillerNote = store.fillers ? `／穴埋め用家具：${store.fillers.length}個` : "";
  const rendered = layoutBoardTiles(store, storeNo, colorSeed).map(({ item, placement, size, hue, title }) =>
    `<div class="cafe-tile" data-furniture-name="${escapeHtml(item.name)}" data-students="${escapeHtml((item.studentNames || []).join("|"))}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" style="grid-column:${placement.x+1}/span ${size.width};grid-row:${placement.y+1}/span ${size.height};--tile-hue:${hue}"><span>${escapeHtml(item.name)}</span></div>`);
  return `<div class="cafe-store"><h3>${storeNo}号店</h3><div class="cafe-board" aria-label="${storeNo}号店 20×20マス">${cells.join("")}${fixedTiles.join("")}${fillerTiles.join("")}${rendered.join("")}</div><p class="note">配置家具：${store.placements.length}個${fillerNote}／ポップアップ用空きマス：${(store.popupEmptyCells || []).length || 6}個</p></div>`;
}

/** 2店舗の配置図をPNGとして端末に保存する（画面の配色とは無関係に、常に明るい配色）。 */
function exportCafeImage() {
  const best = currentCafeResult;
  if (!best) return;
  const cell = 36, board = cell * 20, pad = 24, head = 40, gap = 32;
  const canvas = document.createElement("canvas");
  canvas.width = pad * 2 + board * 2 + gap;
  canvas.height = pad * 2 + head + board;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const font = "'Hiragino Sans','Yu Gothic','Meiryo',sans-serif";
  const seed = best.layoutSeed ?? best.seed;
  [best.store1, best.store2].forEach((store, i) => {
    const ox = pad + i * (board + gap), oy = pad + head;
    ctx.fillStyle = "#26364a";
    ctx.font = `bold 22px ${font}`;
    ctx.textBaseline = "middle";
    ctx.fillText(`${i + 1}号店`, ox, pad + head / 2);
    ctx.fillStyle = "#f9fbfd";
    ctx.fillRect(ox, oy, board, board);
    const popup = new Set((store.popupEmptyCells || []).map(c => `${c.x},${c.y}`));
    ctx.strokeStyle = "#e1e7ee";
    ctx.lineWidth = 1;
    ctx.textAlign = "center";
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
      if (popup.has(`${x},${y}`)) {
        ctx.fillStyle = "#e3eefa";
        ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
        ctx.fillStyle = "#57718b";
        ctx.font = `bold 12px ${font}`;
        ctx.fillText("空", ox + x * cell + cell / 2, oy + y * cell + cell / 2);
      }
      ctx.strokeRect(ox + x * cell + 0.5, oy + y * cell + 0.5, cell, cell);
    }
    for (const o of store.fixedObjects || []) {
      const x = ox + o.x * cell, y = oy + o.y * cell, w = o.width * cell, h = o.height * cell;
      ctx.fillStyle = "#cfd8e3";
      ctx.fillRect(x, y, w, h);
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.strokeStyle = "#9fb0c3"; ctx.lineWidth = 2;
      for (let k = -h; k < w; k += 10) { ctx.beginPath(); ctx.moveTo(x + k, y + h); ctx.lineTo(x + k + h, y); ctx.stroke(); }
      ctx.restore();
      ctx.strokeStyle = "#6b7f95"; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      ctx.fillStyle = "#26364a"; ctx.font = `bold ${Math.min(13, Math.max(8, cell * 0.36))}px ${font}`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      if (w >= cell * 2 || h >= cell * 2) ctx.fillText("設置済み", x + w / 2, y + h / 2);
    }
    for (const f of store.fillers || []) {
      const x = ox + f.x * cell, y = oy + f.y * cell, w = f.width * cell, h = f.height * cell;
      ctx.fillStyle = "#f1f4f8";
      ctx.fillRect(x, y, w, h);
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.strokeStyle = "#b4c0cf"; ctx.lineWidth = 2;
      for (let k = -h; k < w; k += 8) { ctx.beginPath(); ctx.moveTo(x + k, y + h); ctx.lineTo(x + k + h, y); ctx.stroke(); }
      ctx.restore();
      ctx.strokeStyle = "#8a9bb0"; ctx.lineWidth = 1.5; ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    }
    for (const { item, placement, size, hue } of layoutBoardTiles(store, i + 1, seed)) {
      const x = ox + placement.x * cell, y = oy + placement.y * cell, w = size.width * cell, h = size.height * cell;
      ctx.fillStyle = `hsl(${hue} 65% 86%)`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = `hsl(${hue} 34% 48%)`;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      // 名前を枠に収まるよう折り返す（文字単位）。
      let fs = 13;
      let lines = [];
      for (; fs >= 8; fs--) {
        const perLine = Math.max(1, Math.floor((w - 6) / fs));
        lines = [];
        const chars = [...item.name];
        for (let k = 0; k < chars.length; k += perLine) lines.push(chars.slice(k, k + perLine).join(""));
        if (lines.length * fs * 1.15 <= h - 4) break;
      }
      ctx.fillStyle = "#26364a";
      ctx.font = `${fs}px ${font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const lineHeight = fs * 1.15;
      const top = y + h / 2 - (lines.length * lineHeight) / 2 + lineHeight / 2;
      lines.slice(0, Math.max(1, Math.floor((h - 4) / lineHeight))).forEach((line, k) => ctx.fillText(line, x + w / 2, top + k * lineHeight));
    }
    ctx.strokeStyle = "#7e8fa2";
    ctx.lineWidth = 3;
    ctx.strokeRect(ox, oy, board, board);
  });
  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ホル式カフェデザイン_配置図.png";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, "image/png");
}

function renderCafeResult(best, mode = getCafeMode(), progress = null, targetIds = cafeTargets) {
  const isLegacyVisits = mode === "target-visits";
  const metricTitle = isLegacyVisits ? "過去保存データ：育成対象の期待訪問回数／更新" : "育成対象の1日期待EXP";
  const metricValue = isLegacyVisits ? `${Number(best.targetVisitWeight || 0).toFixed(3)} 回` : `${Number(best.targetExpectedDailyExp ?? 0).toFixed(1)} EXP`;
  const studentRows = best.estimate.students.filter(s => targetIds.includes(s.studentId)).map(s => `<tr><td>${escapeHtml(s.studentName)}</td><td>${(s.store1Probability*100).toFixed(2)}%</td><td>${(s.store2Probability*100).toFixed(2)}%</td><td>${(s.totalVisitProbability*100).toFixed(2)}%</td></tr>`).join("");
  const boxNames = {white:"白",blue:"青",orange:"橙",purple:"紫"};
  const progressText = progress
    ? `${progress.iteration.toLocaleString("ja-JP")} / ${progress.iterations.toLocaleString("ja-JP")}回`
    : `${(best.iterations ?? best.iteration ?? 0).toLocaleString("ja-JP")}回（局所改善 ${Number(best.refinementEvaluations || 0).toLocaleString("ja-JP")}候補）`;
  const placedUnits = best.placedUnits ?? (best.store1.placements.length + best.store2.placements.length);
  const unplaced = best.unplacedUnits || [];
  const unplacedRows = unplaced.map(unit => {
    const itemName = unit.furnitureId
      ? (furnitureData.furniture.find(item => item.id === unit.furnitureId)?.name || unit.furnitureId)
      : `家具選択ボックス（${boxNames[unit.selectionBox] || unit.selectionBox || "候補"}）`;
    const sourceName = unit.source === "selection-box" ? "選択ボックス" : "所持家具";
    return `<tr><td>${escapeHtml(itemName)}</td><td>${sourceName}</td><td>${escapeHtml(unit.reason || "配置されませんでした")}</td></tr>`;
  }).join("");
  const unplacedPanel = unplaced.length
    ? `<details class="cafe-unplaced" open><summary>未配置の家具：${unplaced.length}個</summary><div class="table-wrap"><table><thead><tr><th>家具・選択枠</th><th>入手元</th><th>理由</th></tr></thead><tbody>${unplacedRows}</tbody></table></div></details>`
    : `<p class="cafe-all-placed">今回の評価対象家具はすべて配置できました。</p>`;
  const boxUsedTotal = Object.values(best.selectionBoxesUsed || {}).reduce((sum, count) => sum + count, 0);
  ensureFillers(best);
  currentCafeResult = best;
  currentCafeMode = mode;
  updateKeepButtons(Boolean(progress));
  $("#cafe-boards-top").innerHTML = `<div class="cafe-boards">${renderCafeBoard(best.store1,1,best.layoutSeed ?? best.seed)}${renderCafeBoard(best.store2,2,best.layoutSeed ?? best.seed)}</div>`;
  $("#cafe-result").innerHTML = `
    <div class="cafe-result-actions"><button type="button" class="button button-secondary" id="export-cafe-image" ${progress ? "disabled" : ""}>画像に出力</button><button type="button" class="button button-secondary" id="save-cafe-layout" ${progress ? "disabled" : ""}>この配置を保存</button></div>
    <div class="cafe-result-summary"><div><span>${metricTitle}</span><strong>${metricValue}</strong></div><div><span>全生徒の1日期待EXP</span><strong>${best.totalExpectedDailyExp.toFixed(1)} EXP</strong></div><div><span>${progress ? "探索進行" : "探索"}</span><strong>${progressText}</strong></div></div>
    <div class="cafe-usage-summary"><div><span>評価対象</span><strong>${best.requestedUnits ?? (placedUnits + unplaced.length)}個</strong></div><div><span>配置済み</span><strong>${placedUnits}個</strong></div><div><span>未配置</span><strong>${unplaced.length}個</strong></div><div><span>選択ボックス使用</span><strong>${boxUsedTotal}個</strong></div></div>
    ${unplacedPanel}
    <details class="fold"><summary>育成対象の訪問確率（1更新あたり）</summary><div class="fold-body table-wrap"><table><thead><tr><th>生徒</th><th>1号店</th><th>2号店</th><th>合計</th></tr></thead><tbody>${studentRows}</tbody></table></div></details>`;
}

function loadCafeLayouts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CAFE_LAYOUTS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function saveCafeLayout() {
  if (!currentCafeResult) return;
  const layouts = loadCafeLayouts();
  if (layouts.length >= 5) {
    $("#cafe-save-state").textContent = "保存は最大5件までです。新しく保存する場合は、既存の配置を削除してください。";
    return;
  }
  const now = new Date();
  const stamp = `${now.getFullYear()}/${String(now.getMonth()+1).padStart(2,"0")}/${String(now.getDate()).padStart(2,"0")} ${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`;
  const snapshot = {
    id: `cafe-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,
    savedAt: stamp,
    mode: currentCafeMode,
    targetIds: [...cafeTargets],
    result: currentCafeResult
  };
  layouts.unshift(snapshot);
  try {
    localStorage.setItem(CAFE_LAYOUTS_KEY, JSON.stringify(layouts));
    renderCafeSavedLayouts();
    $("#cafe-save-state").textContent = `配置を保存しました（${layouts.length}/5件）。`;
  } catch {
    $("#cafe-save-state").textContent = "保存できませんでした。ブラウザの保存容量を確認してください。";
  }
}

function renderCafeSavedLayouts() {
  const host = $("#cafe-saved-layouts");
  if (!host) return;
  const layouts = loadCafeLayouts();
  comparedCafeLayoutIds = comparedCafeLayoutIds.filter(id => layouts.some(item => item.id === id));
  if (!layouts.length) {
    host.innerHTML = '<p class="note">保存した配置はありません。</p>';
    return;
  }
  const modeLabel = mode => mode === "target-visits" ? "旧モード（過去保存）" : "育成対象の期待EXP";
  host.innerHTML = `
    <div class="table-wrap"><table><thead><tr><th>比較</th><th>保存日時</th><th>モード</th><th>評価値</th><th>操作</th></tr></thead>
    <tbody>${layouts.map(item => {
      const value = item.mode === "target-visits"
        ? `${Number(item.result.targetVisitWeight || 0).toFixed(3)} 回（旧評価）`
        : `${Number(item.result.targetExpectedDailyExp || 0).toFixed(1)} EXP`;
      const checked = comparedCafeLayoutIds.includes(item.id) ? "checked" : "";
      return `<tr><td class="cafe-compare-checkbox-cell"><label class="cafe-compare-checkbox-label"><input type="checkbox" aria-label="${escapeHtml(item.savedAt)}を比較対象にする" data-cafe-layout-compare="${escapeHtml(item.id)}" ${checked}><span>比較</span></label></td><td>${escapeHtml(item.savedAt)}</td><td>${modeLabel(item.mode)}</td><td>${value}</td><td><button type="button" class="button button-small" data-cafe-layout-load="${escapeHtml(item.id)}">表示</button> <button type="button" class="button button-small button-quiet" data-cafe-layout-delete="${escapeHtml(item.id)}">削除</button></td></tr>`;
    }).join("")}</tbody></table></div>
    <p class="note">チェックした配置を最大3件まで同時に比較できます。異なるモードの評価値は優劣を判定しません。</p>
    <p class="cafe-compare-state" id="cafe-compare-state">${comparedCafeLayoutIds.length}件選択中</p>
    <div id="cafe-layout-comparison">${renderCafeLayoutComparison(layouts)}</div>`;
}

function renderCafeLayoutComparison(layouts = loadCafeLayouts()) {
  const selected = comparedCafeLayoutIds
    .map(id => layouts.find(item => item.id === id))
    .filter(Boolean);
  if (selected.length < 2) return '<p class="note">比較するには、保存配置を2件以上選択してください。</p>';
  const sameMode = selected.every(item => item.mode === selected[0].mode);
  const metric = item => item.mode === "target-visits"
    ? Number(item.result.targetVisitWeight || 0)
    : Number(item.result.targetExpectedDailyExp || 0);
  const bestValue = sameMode ? Math.max(...selected.map(metric)) : null;
  const modeName = mode => mode === "target-visits" ? "旧モード（過去保存）" : "育成対象の1日期待EXP";
  const rows = selected.map((item, index) => {
    const result = item.result;
    const store1 = result.store1?.placements?.length ?? 0;
    const store2 = result.store2?.placements?.length ?? 0;
    const placed = result.placedUnits ?? store1 + store2;
    const unplaced = result.unplacedUnits?.length ?? 0;
    const boxUsed = Object.values(result.selectionBoxesUsed || {}).reduce((sum, count) => sum + Number(count || 0), 0);
    const value = metric(item);
    const formatted = item.mode === "target-visits" ? `${value.toFixed(3)}回（旧評価）` : `${value.toFixed(1)} EXP`;
    const mark = sameMode && value === bestValue ? ' <span class="cafe-compare-best">同モード内の最高値</span>' : '';
    return `<tr><td>${index + 1}</td><td>${escapeHtml(item.savedAt)}</td><td>${modeName(item.mode)}</td><td>${formatted}${mark}</td><td>${Number(result.totalExpectedDailyExp || 0).toFixed(1)} EXP</td><td>${placed}個（1号店${store1}／2号店${store2}）</td><td>${unplaced}個</td><td>${boxUsed}個</td></tr>`;
  }).join("");
  return `<div class="cafe-comparison"><h3>保存配置の比較</h3>${sameMode ? '<p class="note">同じモード内で評価値を比較しています。</p>' : '<p class="note">モードが異なるため、評価値の最高判定は行いません。全生徒の期待EXPなど共通項目を参考にしてください。</p>'}
    <div class="table-wrap"><table><thead><tr><th>#</th><th>保存日時</th><th>モード</th><th>主評価値</th><th>全生徒の期待EXP</th><th>配置家具</th><th>未配置</th><th>ボックス使用</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="cafe-comparison-boards">${selected.map((item, index) => `<section class="cafe-comparison-layout"><h4>比較 ${index + 1}：${escapeHtml(item.savedAt)}</h4><div class="cafe-boards">${renderCafeBoard(item.result.store1, 1, item.result.seed)}${renderCafeBoard(item.result.store2, 2, item.result.seed)}</div></section>`).join("")}</div>
  </div>`;
}

function handleCafeCompareChange(event) {
  const compareInput = event.target.closest("[data-cafe-layout-compare]");
  if (!compareInput) return;
  const id = compareInput.dataset.cafeLayoutCompare;
  if (compareInput.checked) {
    if (comparedCafeLayoutIds.length >= 3) {
      compareInput.checked = false;
      $("#cafe-compare-state").textContent = "比較できるのは最大3件です。先に選択を解除してください。";
      return;
    }
    if (!comparedCafeLayoutIds.includes(id)) comparedCafeLayoutIds.push(id);
  } else {
    comparedCafeLayoutIds = comparedCafeLayoutIds.filter(value => value !== id);
  }
  const layouts = loadCafeLayouts();
  $("#cafe-compare-state").textContent = `${comparedCafeLayoutIds.length}件選択中`;
  $("#cafe-layout-comparison").innerHTML = renderCafeLayoutComparison(layouts);
}

function handleCafeSavedLayoutAction(event) {
  const loadButton = event.target.closest("[data-cafe-layout-load]");
  const deleteButton = event.target.closest("[data-cafe-layout-delete]");
  if (loadButton) {
    const item = loadCafeLayouts().find(x => x.id === loadButton.dataset.cafeLayoutLoad);
    if (!item) return;
    cafeTargets = item.targetIds || [];
    renderCafeResult(item.result, item.mode, null, cafeTargets);
    $("#cafe-progress").textContent = `保存した配置（${item.savedAt}）を表示中です。`;
    return;
  }
  if (deleteButton) {
    comparedCafeLayoutIds = comparedCafeLayoutIds.filter(id => id !== deleteButton.dataset.cafeLayoutDelete);
    const next = loadCafeLayouts().filter(x => x.id !== deleteButton.dataset.cafeLayoutDelete);
    localStorage.setItem(CAFE_LAYOUTS_KEY, JSON.stringify(next));
    renderCafeSavedLayouts();
  }
}

/** 片方の店舗を固定して再計算するための準備。固定する店舗の家具を「設置済みオブジェクト」として渡し、使った分を所持数から引く。 */
function prepareKeepStore(keepIndex, ownedCounts, selectionBoxCounts, fixedObjects) {
  const prev = currentCafeResult;
  const kept = keepIndex === 0 ? prev.store1 : prev.store2;
  const objects = [...(kept.fixedObjects || []).map(o => ({ ...o }))];
  for (const placement of kept.placements) {
    const item = furnitureData.furniture.find(f => f.id === placement.furnitureId);
    if (!item) continue;
    const size = getCafePlacementSize(item, placement);
    objects.push({ x: placement.x, y: placement.y, width: size.width, height: size.height, studentIds: [...(item.studentIds || [])] });
    if (placement.inventorySource === "selection-box") {
      selectionBoxCounts[placement.selectionBox] = Math.max(0, Number(selectionBoxCounts[placement.selectionBox] || 0) - 1);
    } else {
      ownedCounts[item.id] = Math.max(0, Number(ownedCounts[item.id] || 0) - 1);
    }
  }
  fixedObjects[keepIndex] = objects;
  return { keepIndex, kept: JSON.parse(JSON.stringify(kept)), layoutSeed: prev.layoutSeed ?? prev.seed };
}

/** 固定した店舗を元の配置に戻し、結果の合計値を合わせる。 */
function mergeKeptStore(best, keep) {
  if (!keep || !best?.store1 || !best?.store2) return;
  const key = keep.keepIndex === 0 ? "store1" : "store2";
  best[key] = JSON.parse(JSON.stringify(keep.kept));
  const usage = { white: 0, blue: 0, orange: 0, purple: 0 };
  for (const store of [best.store1, best.store2]) for (const p of store.placements) if (p.inventorySource === "selection-box") usage[p.selectionBox] = (usage[p.selectionBox] || 0) + 1;
  const keptCount = keep.kept.placements.length;
  best.requestedUnits = (best.requestedUnits ?? 0) + keptCount;
  best.selectionBoxesUsed = usage;
  best.placedUnits = best.store1.placements.length + best.store2.placements.length;
  if (keep.layoutSeed !== undefined) best.layoutSeed = keep.layoutSeed;
}

function updateKeepButtons(running = false) {
  const show = Boolean(currentCafeResult?.store1 && currentCafeResult?.store2);
  for (const id of ["#keep-store-1", "#keep-store-2"]) { const b = $(id); if (b) { b.hidden = !show; b.disabled = running; } }
}

function runCafeOptimization(keepIndex = null) {
  if (keepIndex !== 0 && keepIndex !== 1) keepIndex = null;
  try {
    reflectGiftTargets();
    if (!cafeTargets.length) throw new Error("入力タブで育成対象の生徒を選択してください。");
    const ownedCounts = { ...(loadCafeSaved().ownedCounts || {}) };
    document.querySelectorAll("[data-furniture-id]").forEach(input => {
      const count = Number(input.value || 0);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("家具の所持数は0以上の整数にしてください。");
      ownedCounts[input.dataset.furnitureId] = count;
    });
    const selectionBoxCounts = {};
    const enabledSelectionBoxes = {};
    document.querySelectorAll("[data-cafe-box-id]").forEach(input => {
      const id = input.dataset.cafeBoxId;
      const count = Number($(`[data-cafe-box-count=\"${id}\"]`)?.value || 0);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("家具選択ボックス数は0以上の整数にしてください。");
      selectionBoxCounts[id] = count; enabledSelectionBoxes[id] = input.checked;
    });
    const iterations = Number(readValue("#cafe-iterations", 100));
    const sampleCount = Number(readValue("#cafe-samples", 500));
    // 配置の乱数の種：空欄なら実行のたびに変える（時刻と乱数から作る）。数字を入れると、同じ条件で同じ配置を再現できる。
    const seedText = String(readValue("#cafe-layout-seed", "")).trim();
    const layoutSeed = seedText === "" ? ((Date.now() ^ Math.floor(Math.random() * 4294967296)) >>> 0) : Number(seedText);
    if (!Number.isInteger(layoutSeed) || layoutSeed < 0 || layoutSeed > 4294967295) throw new Error("配置の乱数の種は0〜4294967295の整数にするか、空欄にしてください。");
    fillGapsRun = Boolean($("#cafe-fill-gaps")?.checked);
    const cafeMode = getCafeMode();
    const fixedForRun = cafeNowApi ? cafeNowApi.getFixedObjects() : [[], []];
    const keep = keepIndex === null ? null : prepareKeepStore(keepIndex, ownedCounts, selectionBoxCounts, fixedForRun);
    const touchesPerUpdate = [Number(readValue("#cafe-touch-1", 1)), Number(readValue("#cafe-touch-2", 1))];
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 5000) throw new Error("探索回数は1〜5000の整数にしてください。");
    if (!Number.isInteger(sampleCount) || sampleCount < 100 || sampleCount > 100000) throw new Error("抽選試行回数は100〜100000の整数にしてください。");
    if (cafeWorker) cafeWorker.terminate();
    saveCafeInputs();
    $("#run-cafe-optimization").disabled = true;
    updateKeepButtons(true);
    $("#cancel-cafe-optimization").hidden = false;
    $("#cancel-cafe-optimization").disabled = false;
    $("#cafe-result").innerHTML = "";
    $("#cafe-progress").textContent = "最適化を開始しています…";
    cafeWorker = new Worker("./cafe_optimizer_worker.js?v=57", { type: "module" });
    cafeWorker.onmessage = event => {
      const message = event.data;
      if (message.type === "progress") {
        const best = message.progress.best;
        const value = best ? `${best.targetExpectedDailyExp.toFixed(1)} EXP` : "評価中";
        const phaseLabel = message.progress.phase === "refinement" ? "配置改善中" : "探索中";
        $("#cafe-progress").textContent = `${phaseLabel}：${message.progress.iteration.toLocaleString("ja-JP")} / ${message.progress.iterations.toLocaleString("ja-JP")} 回　現在の最良値：${value}`;
        if (best) { mergeKeptStore(best, keep); best.fillGaps = fillGapsRun; renderCafeResult(best, cafeMode, message.progress); }
      } else if (message.type === "done") {
        mergeKeptStore(message.result, keep);
        message.result.fillGaps = fillGapsRun;
        renderCafeResult(message.result, cafeMode);
        $("#cafe-progress").textContent = `完了：${message.result.iterations.toLocaleString("ja-JP")}回の探索を実行しました。`;
        $("#run-cafe-optimization").disabled = false;
        updateKeepButtons(false);
        $("#cancel-cafe-optimization").hidden = true;
        cafeWorker.terminate(); cafeWorker = null;
      } else if (message.type === "error") {
        $("#cafe-progress").textContent = `エラー：${message.message}`;
        $("#run-cafe-optimization").disabled = false;
        updateKeepButtons(false);
        $("#cancel-cafe-optimization").hidden = true;
        cafeWorker.terminate(); cafeWorker = null;
      }
    };
    cafeWorker.onerror = error => {
      $("#cafe-progress").textContent = `エラー：${error.message || "ワーカーを実行できませんでした。"}`;
      $("#run-cafe-optimization").disabled = false;
      updateKeepButtons(false);
      $("#cancel-cafe-optimization").hidden = true;
      cafeWorker?.terminate(); cafeWorker = null;
    };
    cafeWorker.postMessage({
      giftData, furnitureData, targetStudentIds: cafeTargets,
      mode: cafeMode,
      ownedCounts, selectionBoxCounts, enabledSelectionBoxes,
      iterations, sampleCount, touchesPerUpdate, layoutSeed,
      fixedObjects: fixedForRun
    });
  } catch (error) { alert(error.message || String(error)); }
}

function cancelCafeOptimization() {
  if (!cafeWorker) return;
  cafeWorker.terminate();
  cafeWorker = null;
  $("#run-cafe-optimization").disabled = false;
  updateKeepButtons(false);
  $("#cancel-cafe-optimization").hidden = true;
  $("#cafe-progress").textContent = "探索を中止しました。表示中の配置は探索途中の結果です。";
}

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); }
  catch { return {}; }
}

function saveInputs() {
  if (!giftData) return;
  const inventory = collectInventory();
  const payload = {
    selectedStudents,
    giftCounts: inventory.giftCounts,
    boxCounts: inventory.selectionBoxCounts,
    mode: currentMode()
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  $("#save-state").textContent = "保存済み";
}

function restoreInputs() {
  const saved = loadSaved();
  selectedStudents = Array.isArray(saved.selectedStudents) ? saved.selectedStudents : [];
  if (saved.mode) {
    const radio = document.querySelector(`input[name="mode"][value="${saved.mode}"]`);
    if (radio) radio.checked = true;
  }
  renderStudentList();
  renderGiftInventory();
  renderBoxInventory();
  updateModeFields();
}

function updateModeFields() {
  const expMode = currentMode() === "exp";
  document.querySelectorAll(".target-field").forEach((el) => {
    el.style.display = "";
  });
}

function addStudent() {
  const name = $("#student-search").value.trim();
  if (!giftData.students.some((s) => s.studentName === name)) {
    alert("生徒名を候補から選択してください。");
    return;
  }
  if (selectedStudents.some((s) => s.studentName === name)) {
    alert("この生徒はすでに追加されています。");
    return;
  }
  selectedStudents.push({ studentName:name, currentLevel:1, partialExp:0, targetLevel:50 });
  $("#student-search").value = "";
  renderStudentList(); saveInputs();
}

function levelToTotal(level) {
  return levelMap().get(Number(level)).totalExp;
}

function runOptimization() {
  try {
    if (!selectedStudents.length) throw new Error("育成対象生徒を1名以上追加してください。");
    const mode = currentMode();
    const prepared = selectedStudents.map((s) => {
      const currentLevelData = levelMap().get(Number(s.currentLevel));
      const currentPartial = Number(s.partialExp || 0);
      if (!Number.isSafeInteger(currentPartial) || currentPartial < 0) {
        throw new Error(`${s.studentName}：現在の途中EXPは0以上の整数で入力してください。`);
      }
      if (currentLevelData.expToNext === null && currentPartial > 0) {
        throw new Error(`${s.studentName}：絆レベル50では途中EXPを0にしてください。`);
      }
      if (currentLevelData.expToNext !== null && currentPartial >= currentLevelData.expToNext) {
        throw new Error(`${s.studentName}：現在の途中EXPが次の絆レベルに必要なEXP以上です。`);
      }
      const currentTotalExp = currentLevelData.totalExp + currentPartial;
      return {
        studentName:s.studentName,
        currentTotalExp,
        targetTotalExp: mode === "exp" ? undefined : levelToTotal(s.targetLevel)
      };
    });
    const result = optimizeGifts({
      data:giftData,
      mode,
      students:prepared,
      inventory:collectInventory()
    });
    lastResult = result;
    renderResults(result);
    saveInputs();
    switchTab("output");
  } catch (err) {
    alert(err.message || String(err));
  }
}

function renderResults(result) {
  const summary = result.summary;
  const modeLabel = {exp:"EXP最大化",goal:"目標達成最優先",save:"資源節約"}[result.mode];
  const metrics = [
    ["獲得EXP",`${fmt(summary.totalGiftExp)} EXP`],
    ["使用贈り物",`${fmt(summary.totalGiftsUsed)} 個`],
    ["使用選択ボックス",`${fmt(summary.totalSelectionBoxesUsed)} 個`],
    ["目標達成",result.mode === "exp" ? "対象外" : `${summary.reachedTargetCount} / ${summary.selectedStudentCount} 名`]
  ];
  const studentCards = result.studentResults.map((s) => {
    const percent = s.progressRate === null ? null : Math.round(s.progressRate * 1000) / 10;
    return `<article class="result-student">
      <header><strong>${escapeHtml(s.studentName)}</strong><span>${result.mode === "exp" ? `+${fmt(s.gainedExp)} EXP` : (s.reachedTarget ? "目標達成" : `${percent}%`)}</span></header>
      ${percent === null ? "" : `<div class="progress"><i style="width:${percent}%"></i></div>`}
      <div class="result-meta">
        <span>現在：${fmt(s.currentTotalExp)} EXP</span>
        ${s.targetTotalExp === null ? "" : `<span>目標：${fmt(s.targetTotalExp)} EXP</span>`}
        <span>獲得：+${fmt(s.gainedExp)} EXP</span>
        <span>配分後：${fmt(s.resultingTotalExp)} EXP</span>
      </div>
    </article>`;
  }).join("");
  const giftRows = result.allocations.map((a) => `<tr>
    <td>${escapeHtml(a.studentName)}</td>
    <td>${escapeHtml(a.giftName)}</td>
    <td>${a.source === "owned" ? "所持品" : "選択ボックス"}</td>
    <td>${fmt(a.count)}</td><td>${fmt(a.exp)}</td>
  </tr>`).join("");
  const remainingGiftRows = giftData.giftDefinitions
    .filter((g) => result.remainingInventory.giftCounts[g.id] > 0)
    .map((g) => `<div>${escapeHtml(g.name)}：${fmt(result.remainingInventory.giftCounts[g.id])}個</div>`)
    .join("") || "<div>贈り物の残りはありません。</div>";
  const remainingBoxes = giftData.selectionBoxDefinitions.map((b) =>
    `<div>${escapeHtml(b.name)}：${fmt(result.remainingInventory.selectionBoxCounts[b.id])}個</div>`
  ).join("");
  $("#results").className = "";
  $("#results").innerHTML = `
    <p class="note">モード：${modeLabel}　／　${escapeHtml(result.optimalityNote)}</p>
    <div class="results-grid">${metrics.map(([label,value])=>`<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("")}</div>
    <details class="fold"><summary>生徒別の結果</summary><div class="fold-body">${studentCards}</div></details>
    <h3 class="subheading">贈り物の配分内訳</h3>
    <div class="table-wrap"><table><thead><tr><th>生徒</th><th>贈り物</th><th>入手元</th><th>個数</th><th>獲得EXP</th></tr></thead><tbody>${giftRows || '<tr><td colspan="5">配分できる贈り物がありません。</td></tr>'}</tbody></table></div>
    <div class="remaining"><h3>残り資源</h3><div class="remaining-grid">${remainingGiftRows}${remainingBoxes}</div></div>`;
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
}

document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
$("#add-student").addEventListener("click", addStudent);
$("#student-search").addEventListener("input", renderStudentList);
$("#student-search").addEventListener("keydown", (e) => { if (e.key === "Enter") addStudent(); });
$("#gift-search").addEventListener("input", renderGiftInventory);
$("#gift-type-filter").addEventListener("change", renderGiftInventory);
$("#furniture-search").addEventListener("input", renderFurnitureInventory);
$("#furniture-rank-filter").addEventListener("change", renderFurnitureInventory);
$("#furniture-type-filter").addEventListener("change", renderFurnitureInventory);
$("#furniture-sort").addEventListener("change", renderFurnitureInventory);
$("#furniture-target-only").addEventListener("click", event => {
  const button = event.currentTarget;
  button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
  button.classList.toggle("is-on", button.getAttribute("aria-pressed") === "true");
  renderFurnitureInventory();
});
$("#run-cafe-optimization").addEventListener("click", () => runCafeOptimization());
$("#keep-store-1").addEventListener("click", () => runCafeOptimization(0));
$("#keep-store-2").addEventListener("click", () => runCafeOptimization(1));
$("#cancel-cafe-optimization").addEventListener("click", cancelCafeOptimization);
$("#cafe-result").addEventListener("click", event => {
  if (event.target.closest("#save-cafe-layout")) saveCafeLayout();
  if (event.target.closest("#export-cafe-image")) exportCafeImage();
});
$("#cafe-saved-layouts").addEventListener("click", handleCafeSavedLayoutAction);
$("#cafe-saved-layouts").addEventListener("change", handleCafeCompareChange);
["#cafe-touch-1", "#cafe-touch-2", "#cafe-iterations", "#cafe-samples", "#cafe-layout-seed", "#cafe-fill-gaps"].forEach(selector => {
  const element = $(selector);
  if (element) element.addEventListener("change", saveCafeInputs);
});
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", () => {updateModeFields();saveInputs();}));
// 入力タブの「計算開始」：贈り物の計算とカフェ家具配置の探索をまとめて実行する
function runAll() {
  if (!selectedStudents.length) { alert("育成対象生徒を1名以上選択してください。"); return; }
  runOptimization();
  runCafeOptimization();
}
$("#run-optimization").addEventListener("click", runAll);
$("#recalculate").addEventListener("click", runOptimization);
$("#clear-inputs").addEventListener("click", () => {
  if (!confirm("入力内容をすべてリセットしますか？")) return;
  localStorage.removeItem(STORAGE_KEY);
  selectedStudents = [];
  renderStudentList(); renderGiftInventory(); renderBoxInventory(); saveInputs(); reflectGiftTargets();
});

/* ===== 現在のカフェ（1号店／2号店）：長方形のオブジェクトを塗って置く ===== */
cafeNowApi = (() => {
  const SIZE = 20, KEY = "ba-cafe-now-v2";
  const COLORS = ["#f28b82", "#fbbc57", "#8fd18a", "#6cc3e8", "#8e9cf0", "#d58ae0"];
  const UNDO_LIMIT = 5, ZOOM_MIN = 1, ZOOM_MAX = 6;
  const board = $("#cafe-now-board");
  if (!board) return { getFixedObjects: () => [[], []] };
  const stage = $("#cafe-now-stage"), undoBtn = $("#cafe-now-undo");
  const dialog = $("#cafe-now-dialog");
  let store = 0, colorIdx = 0, nextId = 1, zoom = 1;
  let selectedId = null, drag = null;
  let objs = [[], []];
  const history = [[], []];
  const clone = list => list.map(o => ({ ...o, students: [...o.students] }));

  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s && Array.isArray(s.objs) && s.objs.length === 2) {
      objs = s.objs.map(list => (Array.isArray(list) ? list.filter(o => [o.x, o.y, o.w, o.h].every(Number.isInteger)).map(o => ({ ...o, students: Array.isArray(o.students) ? o.students : [] })) : []));
      colorIdx = Number(s.colorIdx) || 0;
      nextId = Number(s.nextId) || 1 + Math.max(0, ...objs.flat().map(o => o.id || 0));
    }
  } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ objs, colorIdx, nextId })); } catch {} };
  const list = () => objs[store];
  const selected = () => list().find(o => o.id === selectedId) || null;
  const updateUndo = () => { undoBtn.disabled = history[store].length === 0; };
  const pushHistory = () => {
    history[store].push({ list: clone(list()), colorIdx });
    if (history[store].length > UNDO_LIMIT) history[store].shift();
    updateUndo();
  };

  // 盤面の背景マス（位置を明示して、オブジェクトと重なっても並びがずれないようにする）
  board.innerHTML = Array.from({ length: SIZE * SIZE }, (_, i) => `<i class="cn-cell" style="grid-area:${Math.floor(i / SIZE) + 1}/${(i % SIZE) + 1}"></i>`).join("");
  const objLayer = document.createElement("div");
  objLayer.className = "cn-layer";
  board.appendChild(objLayer);
  // 選択したオブジェクトの上に、対象の生徒名を出す（操作はしない表示）
  const pop = document.createElement("div");
  pop.className = "cn-pop";
  pop.hidden = true;
  pop.innerHTML = `<span class="cn-pop-names"></span>`;
  board.appendChild(pop);

  const isPopup = o => o?.kind === "popup";
  // 生徒用の空きマスは、上辺（y=0）と右辺（x=19）にはかかれない。
  const popupAllowed = o => o.y >= 1 && o.x + o.w <= SIZE - 1;
  const popupCellCount = () => list().filter(isPopup).reduce((sum, o) => sum + o.w * o.h, 0);

  const studentName = id => giftData?.students.find(s => s.sourceVariantId === id)?.studentName || id;
  const occupiedBy = (ignoreId) => {
    const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
    for (const o of list()) {
      if (o.id === ignoreId) continue;
      for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) grid[y][x] = o.id;
    }
    return grid;
  };
  const objectAt = (x, y) => list().find(o => x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h) || null;
  const rectFree = (grid, x0, y0, x1, y1) => {
    if (x0 < 0 || y0 < 0 || x1 >= SIZE || y1 >= SIZE) return false;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (grid[y][x]) return false;
    return true;
  };

  /** 始点から目標のマスまで長方形を広げる。ほかのオブジェクトにぶつかった方向では、それ以上広げない。 */
  function growRect(grid, sx, sy, tx, ty) {
    const dx = Math.sign(tx - sx) || 1, dy = Math.sign(ty - sy) || 1;
    let ex = sx;
    while (ex !== tx && !grid[sy][ex + dx] && ex + dx >= 0 && ex + dx < SIZE) ex += dx;
    let ey = sy;
    while (ey !== ty) {
      const ny = ey + dy;
      if (ny < 0 || ny >= SIZE) break;
      if (!rectFree(grid, Math.min(sx, ex), Math.min(ny, sy), Math.max(sx, ex), Math.max(ny, sy))) break;
      ey = ny;
    }
    return { x0: Math.min(sx, ex), x1: Math.max(sx, ex), y0: Math.min(sy, ey), y1: Math.max(sy, ey) };
  }

  const pickColor = (rect) => {
    const near = new Set();
    for (const o of list()) {
      const touch = o.x <= rect.x1 + 1 && o.x + o.w - 1 >= rect.x0 - 1 && o.y <= rect.y1 + 1 && o.y + o.h - 1 >= rect.y0 - 1;
      if (touch) near.add(o.color);
    }
    for (let k = 0; k < COLORS.length; k++) {
      const c = (colorIdx + k) % COLORS.length;
      if (!near.has(c)) { colorIdx = (c + 1) % COLORS.length; return c; }
    }
    const c = colorIdx % COLORS.length;
    colorIdx = (c + 1) % COLORS.length;
    return c;
  };

  function draw() {
    objLayer.innerHTML = "";
    for (const o of list()) {
      const el = document.createElement("div");
      el.className = "cn-obj" + (o.id === selectedId ? " is-selected" : "") + (isPopup(o) ? " is-popup" : "");
      el.style.cssText = `grid-area:${o.y + 1}/${o.x + 1}/span ${o.h}/span ${o.w};` + (isPopup(o) ? "" : `background:${COLORS[o.color % COLORS.length]}`);
      if (isPopup(o)) {
        el.title = `生徒用の空きマス（${o.w * o.h}マス）：家具を置かない場所です`;
        el.innerHTML = `<span class="cn-popup-label">生徒用<br>空き</span>`;
      } else if (o.students.length) {
        el.title = `対象：${o.students.map(studentName).join("、")}`;
        el.innerHTML = `<span class="cn-badge">${o.students.length}</span>`;
      }
      objLayer.appendChild(el);
    }
    if (drag?.type === "paint") {
      const r = drag.rect;
      const el = document.createElement("div");
      el.className = "cn-obj is-preview";
      el.style.cssText = `grid-area:${r.y0 + 1}/${r.x0 + 1}/span ${r.y1 - r.y0 + 1}/span ${r.x1 - r.x0 + 1};background:${COLORS[colorIdx % COLORS.length]}`;
      objLayer.appendChild(el);
    }
    renderSelBar();
  }

  function renderSelBar() {
    const o = selected();
    pop.hidden = !o || Boolean(drag && drag.type !== "paint");
    if (pop.hidden) return;
    const cell = board.clientWidth / SIZE, W = board.clientWidth;
    const names = pop.querySelector(".cn-pop-names");
    names.textContent = isPopup(o) ? `生徒用空きマス（${o.w * o.h}マス）` : o.students.length ? `対象：${o.students.map(studentName).join("、")}` : "対象：未選択（ダブルクリックで登録）";
    names.style.left = Math.max(0, Math.min(W, (o.x + o.w / 2) * cell)) + "px";
    names.style.top = Math.max(14, o.y * cell - 4) + "px";
  }

  function select(id) {
    selectedId = id;
    draw();
  }

  const cellAt = event => {
    const b = board.getBoundingClientRect();
    const clamp = v => Math.max(0, Math.min(SIZE - 1, v));
    return {
      x: clamp(Math.floor((event.clientX - b.left - board.clientLeft) / board.clientWidth * SIZE)),
      y: clamp(Math.floor((event.clientY - b.top - board.clientTop) / board.clientHeight * SIZE))
    };
  };

  /** 選択中オブジェクトの端をつまんだか（拡大縮小）、中をつまんだか（移動）を返す。 */
  function zoneOf(event, o) {
    const b = board.getBoundingClientRect();
    const cell = board.clientWidth / SIZE;
    const px = event.clientX - b.left - board.clientLeft, py = event.clientY - b.top - board.clientTop;
    const left = o.x * cell, top = o.y * cell, w = o.w * cell, h = o.h * cell;
    if (px < left || px > left + w || py < top || py > top + h) return null;
    const bandX = Math.min(cell * 0.4, w / 3), bandY = Math.min(cell * 0.4, h / 3);
    return {
      l: px - left < bandX, r: left + w - px < bandX,
      t: py - top < bandY, b: top + h - py < bandY
    };
  }
  const cursorFor = z => {
    if (!z) return "";
    const horiz = z.l || z.r, vert = z.t || z.b;
    if (horiz && vert) return (z.l && z.t) || (z.r && z.b) ? "nwse-resize" : "nesw-resize";
    if (horiz) return "ew-resize";
    if (vert) return "ns-resize";
    return "move";
  };

  let pointerKind = "mouse", pressTimer = null, lastTap = { id: null, time: 0 };
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };

  board.addEventListener("pointerdown", e => {
    if (e.button !== undefined && e.button !== 0) return;
    pointerKind = e.pointerType || "mouse";
    const c = cellAt(e);
    const hit = objectAt(c.x, c.y);
    if (hit) {
      // 選択すると、そのままドラッグで移動、端をドラッグで拡大縮小できる。
      selectedId = hit.id;
      const z = zoneOf(e, hit) || {};
      const resizing = z.l || z.r || z.t || z.b;
      drag = { type: resizing ? "resize" : "move", zone: z, start: c, orig: { x: hit.x, y: hit.y, w: hit.w, h: hit.h }, snapshot: clone(list()), colorIdx, changed: false, hitId: hit.id };
      if (pointerKind === "touch") {
        // 長押しで削除（スマホ用）
        pressTimer = setTimeout(() => {
          pressTimer = null;
          if (drag && !drag.changed && confirm("このオブジェクトを削除しますか？")) { const id = drag.hitId; drag = null; deleteObject(id); }
        }, 650);
      }
    } else {
      selectedId = null;
      drag = { type: "paint", sx: c.x, sy: c.y, rect: { x0: c.x, x1: c.x, y0: c.y, y1: c.y } };
    }
    board.setPointerCapture(e.pointerId);
    draw();
  });

  board.addEventListener("pointermove", e => {
    if (!drag) {
      const c = cellAt(e);
      const hover = objectAt(c.x, c.y);
      board.style.cursor = hover ? cursorFor(zoneOf(e, hover)) || "" : "";
      return;
    }
    const c = cellAt(e);
    if (drag.type !== "paint" && (c.x !== drag.start.x || c.y !== drag.start.y)) cancelPress();
    if (drag.type === "paint") {
      drag.rect = growRect(occupiedBy(null), drag.sx, drag.sy, c.x, c.y);
    } else {
      const o = selected();
      const grid = occupiedBy(o.id);
      const orig = drag.orig;
      if (drag.type === "move") {
        const popupDrag = isPopup(o);
        const clampX = v => Math.max(0, Math.min(SIZE - orig.w - (popupDrag ? 1 : 0), v)), clampY = v => Math.max(popupDrag ? 1 : 0, Math.min(SIZE - orig.h, v));
        const nx = clampX(orig.x + c.x - drag.start.x), ny = clampY(orig.y + c.y - drag.start.y);
        const tries = [[nx, ny], [nx, o.y], [o.x, ny]];
        for (const [tx, ty] of tries) {
          if (rectFree(grid, tx, ty, tx + orig.w - 1, ty + orig.h - 1)) {
            if (tx !== o.x || ty !== o.y) { o.x = tx; o.y = ty; drag.changed = true; }
            break;
          }
        }
      } else {
        const z = drag.zone;
        let x0 = orig.x, x1 = orig.x + orig.w - 1, y0 = orig.y, y1 = orig.y + orig.h - 1;
        // 辺を、カーソルの方向へ動かす。ほかのオブジェクトにぶつかったらそこで止める。
        if (z.r) { let t = Math.max(x0, c.x); while (x1 < t && rectFree(grid, x1 + 1, y0, x1 + 1, y1)) x1++; while (x1 > t) x1--; }
        if (z.l) { let t = Math.min(x1, c.x); while (x0 > t && rectFree(grid, x0 - 1, y0, x0 - 1, y1)) x0--; while (x0 < t) x0++; }
        if (z.b) { let t = Math.max(y0, c.y); while (y1 < t && rectFree(grid, x0, y1 + 1, x1, y1 + 1)) y1++; while (y1 > t) y1--; }
        if (z.t) { let t = Math.min(y1, c.y); while (y0 > t && rectFree(grid, x0, y0 - 1, x1, y0 - 1)) y0--; while (y0 < t) y0++; }
        if (isPopup(o) && (y0 < 1 || x1 > SIZE - 2)) { /* 上辺・右辺にはかけない */ }
        else if (x0 !== o.x || y0 !== o.y || x1 - x0 + 1 !== o.w || y1 - y0 + 1 !== o.h) {
          o.x = x0; o.y = y0; o.w = x1 - x0 + 1; o.h = y1 - y0 + 1; drag.changed = true;
        }
      }
    }
    draw();
  });

  const finish = commit => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.type === "paint") {
      if (commit) {
        pushHistory();
        const r = d.rect;
        list().push({ id: nextId++, x: r.x0, y: r.y0, w: r.x1 - r.x0 + 1, h: r.y1 - r.y0 + 1, color: pickColor(r), students: [] });
        save();
      }
    } else if (d.changed) {
      if (commit) {
        history[store].push({ list: d.snapshot, colorIdx: d.colorIdx });
        if (history[store].length > UNDO_LIMIT) history[store].shift();
        updateUndo();
        save();
      } else {
        objs[store] = d.snapshot;
      }
    }
    draw();
  };
  board.addEventListener("pointerup", () => {
    cancelPress();
    const d = drag;
    finish(true);
    // スマホ：同じオブジェクトをすばやく2回タップで、対象の生徒を登録
    if (pointerKind === "touch" && d && d.type !== "paint" && !d.changed) {
      const now = Date.now();
      if (lastTap.id === d.hitId && now - lastTap.time < 400) { lastTap = { id: null, time: 0 }; openDialog(); }
      else lastTap = { id: d.hitId, time: now };
    }
  });
  board.addEventListener("pointercancel", () => { cancelPress(); finish(false); });
  // パソコン：ダブルクリックで対象の生徒を登録、右クリックで削除
  board.addEventListener("dblclick", e => {
    if (pointerKind === "touch") return;
    const c = cellAt(e);
    const hit = objectAt(c.x, c.y);
    if (hit) { selectedId = hit.id; draw(); openDialog(); }
  });
  board.addEventListener("contextmenu", e => {
    e.preventDefault();
    const c = cellAt(e);
    const hit = objectAt(c.x, c.y);
    if (hit) deleteObject(hit.id);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && selectedId !== null && !dialog.open) { selectedId = null; draw(); }
  });

  function deleteObject(id) {
    if (!list().some(o => o.id === id)) return;
    pushHistory();
    objs[store] = list().filter(x => x.id !== id);
    if (selectedId === id) selectedId = null;
    save(); draw();
  }

  function openDialog() {
    const o = selected();
    if (!o || !giftData) return;
    const chosen = new Set(o.students);
    const popupFlag = $("#cafe-now-popup-flag");
    const popupNote = $("#cafe-now-popup-note");
    const studentSection = $("#cafe-now-student-section");
    const allowed = popupAllowed(o);
    popupFlag.checked = isPopup(o);
    popupFlag.disabled = !allowed;
    const syncMode = () => {
      const on = popupFlag.checked;
      studentSection.classList.toggle("is-disabled", on);
      studentSection.inert = on;
      const others = popupCellCount() - (isPopup(o) ? o.w * o.h : 0);
      const total = others + (on ? o.w * o.h : 0);
      popupNote.textContent = allowed
        ? `このオブジェクト：${o.w * o.h}マス／この店舗の指定済み空きマス：${total}マス${total < 6 ? `（6マスに足りない分は自動で追加）` : ""}`
        : "上辺・右辺にかかるオブジェクトは、生徒用の空きマスにできません。";
    };
    popupFlag.onchange = syncMode;
    syncMode();
    const box = $("#cafe-now-student-list");
    const search = $("#cafe-now-student-search");
    const count = $("#cafe-now-student-count");
    const students = sortStudentsByKana(giftData.students);
    const render = () => {
      const q = search.value.trim().toLocaleLowerCase("ja");
      box.innerHTML = students.filter(s => !q || s.studentName.toLocaleLowerCase("ja").includes(q)).map(s =>
        `<label class="cn-student"><input type="checkbox" value="${escapeHtml(s.sourceVariantId)}" ${chosen.has(s.sourceVariantId) ? "checked" : ""}>${escapeHtml(s.studentName)}</label>`).join("") || `<p class="note">該当する生徒がいません。</p>`;
      count.textContent = `${chosen.size}人選択中`;
    };
    search.value = "";
    box.onchange = event => {
      const input = event.target;
      if (input.matches("input[type=checkbox]")) { input.checked ? chosen.add(input.value) : chosen.delete(input.value); count.textContent = `${chosen.size}人選択中`; }
    };
    search.oninput = render;
    $("#cafe-now-student-clear").onclick = () => { chosen.clear(); render(); };
    $("#cafe-now-student-save").onclick = () => {
      pushHistory();
      if (popupFlag.checked && allowed) { o.kind = "popup"; o.students = []; }
      else { delete o.kind; o.students = students.map(s => s.sourceVariantId).filter(id => chosen.has(id)); }
      save(); dialog.close(); draw();
    };
    render();
    dialog.showModal();
  }
  $("#cafe-now-student-cancel").addEventListener("click", () => dialog.close());
  $("#cafe-now-dialog-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });

  // --- 店舗の切り替え・戻る・クリア ---
  document.querySelectorAll(".mini-tab").forEach(btn => btn.addEventListener("click", () => {
    store = Number(btn.dataset.store); drag = null; selectedId = null; updateUndo();
    document.querySelectorAll(".mini-tab").forEach(b => b.classList.toggle("active", b === btn));
    draw();
  }));
  $("#cafe-now-clear").addEventListener("click", () => {
    if (!list().length || !confirm(`${store + 1}号店のオブジェクトをすべて削除しますか？`)) return;
    pushHistory(); objs[store] = []; selectedId = null; save(); draw();
  });
  undoBtn.addEventListener("click", () => {
    const prev = history[store].pop();
    if (!prev) return;
    objs[store] = prev.list; colorIdx = prev.colorIdx;
    if (!selected()) { selectedId = null; }
    save(); updateUndo(); draw();
  });

  // --- ホイールで拡大縮小（カーソル位置を中心に） ---
  const fitSize = () => Math.max(40, Math.floor(Math.min(stage.clientWidth, stage.clientHeight)) - 2);
  const applySize = () => {
    const px = Math.round(fitSize() * zoom);
    board.style.width = board.style.height = px + "px";
    // 拡大中は盤面の四方に余白を足し、盤面のどの位置でも画面中央まで寄せられるようにする（上辺・下辺・左右の端でも同じ操作感）。
    board.style.margin = zoom > 1 ? `${Math.round(stage.clientHeight / 2)}px ${Math.round(stage.clientWidth / 2)}px` : "";
    renderSelBar();
  };
  stage.addEventListener("wheel", e => {
    if (!window.matchMedia("(min-width: 721px)").matches) return;
    e.preventDefault();
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    if (next === zoom) return;
    const r = board.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    zoom = next; applySize();
    const n = board.getBoundingClientRect();
    stage.scrollLeft += n.left + fx * n.width - e.clientX;
    stage.scrollTop += n.top + fy * n.height - e.clientY;
  }, { passive: false });
  new ResizeObserver(applySize).observe(stage);
  applySize(); updateUndo(); draw();

  return {
    redraw: draw,
    /** 最適化に渡す設置済みオブジェクト。[1号店, 2号店] */
    getFixedObjects: () => objs.map(items => items.map(o => ({ x: o.x, y: o.y, width: o.w, height: o.h, studentIds: [...o.students], ...(isPopup(o) ? { kind: "popup" } : {}) })))
  };
})();

loadData().then(() => cafeNowApi?.redraw?.()).catch((err) => {
  dataStatus.textContent = "データ読込エラー";
  dataStatus.classList.add("error");
  $("#results").textContent = err.message;
});


// ---------- 表示モード（ライト／ダーク／端末に合わせる） ----------
(function initTheme() {
  const KEY = "ba-theme";
  const media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const read = () => { try { return localStorage.getItem(KEY) || "light"; } catch { return "light"; } };
  const apply = (pref) => {
    const dark = pref === "dark" || (pref === "auto" && media?.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121820" : "#25354a");
  };
  document.querySelectorAll('input[name="theme"]').forEach((input) => {
    input.checked = input.value === read();
    input.addEventListener("change", () => {
      try { localStorage.setItem(KEY, input.value); } catch {}
      apply(input.value);
    });
  });
  media?.addEventListener?.("change", () => { if (read() === "auto") apply("auto"); });
  apply(read());
})();

// 使い方ダイアログ
{
  const dialog = $("#help-dialog");
  $("#help-open").addEventListener("click", () => dialog.showModal());
  $("#help-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
}

// 贈り物・家具・選択ボックスの画像の拡大表示（PCはホバー、スマホはタップ）
{
  const SELECTOR = ".inventory-tile > img, .box-name img, .cafe-box-row img, .cafe-tile";
  const zoom = document.createElement("div");
  zoom.className = "image-zoom";
  zoom.hidden = true;
  zoom.innerHTML = "<img class=\"zoom-main\" alt=\"\"><div class=\"zoom-badges\"></div><div class=\"zoom-gift-badges\"></div>";
  document.body.appendChild(zoom);
  const zoomImg = zoom.querySelector(".zoom-main");
  const badges = zoom.querySelector(".zoom-badges");
  const giftBadges = zoom.querySelector(".zoom-gift-badges");
  // 設定タブ：相性のいい生徒の表示（初期値オン。オフなら以前と同じ画像のみの拡大表示）
  const giftBadgeSetting = $("#gift-zoom-badges");
  try { if (localStorage.getItem("ba-gift-badges") === "0") giftBadgeSetting.checked = false; } catch {}
  giftBadgeSetting.addEventListener("change", () => { try { localStorage.setItem("ba-gift-badges", giftBadgeSetting.checked ? "1" : "0"); } catch {} });
  // 贈り物：好物（特大＝右、大＝左）の生徒アイコンを下部に並べる。多いときは最大1/3まで重ね、入りきらない分は「+N」。
  const GIFT_ICON = 32, GIFT_GAP = 16, GIFT_STEP = GIFT_ICON * 0.6, GIFT_ROW = 28, GIFT_MORE = 36;
  const pickedNames = () => new Set(selectedStudents.map(s => s.studentName));
  const giftGroups = giftId => {
    const ultra = [], big = [];
    const picked = pickedNames();
    // 育成対象に選んだ生徒を先頭に、そのあとは五十音順。
    const ordered = sortStudentsByKana(giftData.students);
    for (const student of [...ordered.filter(s => picked.has(s.studentName)), ...ordered.filter(s => !picked.has(s.studentName))]) {
      const reaction = student.gifts.find(g => g.giftId === giftId)?.reaction;
      if (reaction === "ultra") ultra.push(student.studentName);
      else if (reaction === "super") big.push(student.studentName);
    }
    return { big, ultra };
  };
  // 各群の列数を決める。1段で収まれば1段、収まらなければ最大2段。2段でも入らない分は省略する。
  const layoutGiftGroups = (counts, avail) => {
    const G = counts.length;
    const C = Math.floor((avail - GIFT_ICON * G) / GIFT_STEP) + G; // 全群あわせて置ける列数
    if (counts.reduce((a, n) => a + n, 0) <= C) return counts.map(n => ({ cols: n, shown: n }));
    const half = counts.map(n => Math.ceil(n / 2));
    let cols;
    if (half.reduce((a, n) => a + n, 0) <= C) {
      cols = [...half];
      let left = C - cols.reduce((a, n) => a + n, 0);
      for (const i of counts.map((n, k) => k).sort((x, y) => counts[x] - counts[y])) {
        const add = Math.min(left, counts[i] - cols[i]); cols[i] += add; left -= add;
      }
    } else {
      const total = half.reduce((a, n) => a + n, 0);
      cols = half.map(h => Math.max(1, Math.floor(C * h / total)));
    }
    return counts.map((n, i) => ({ cols: cols[i], shown: Math.min(n, cols[i] * 2) }));
  };
  const renderGiftBadges = giftId => {
    const { big, ultra } = giftGroups(giftId);
    if (!big.length && !ultra.length) { giftBadges.innerHTML = ""; giftBadges.hidden = true; return; }
    const total = Math.min(340, document.documentElement.clientWidth * 0.86) - 16;
    zoom.style.minWidth = `${total + 16}px`;
    const groups = [["ultra", "特大", ultra], ["big", "大", big]].filter(g => g[2].length);
    const counts = groups.map(g => g[2].length);
    const base = total - GIFT_GAP * (groups.length - 1);
    let plan = layoutGiftGroups(counts, base);
    if (plan.some((p, i) => p.shown < counts[i])) plan = layoutGiftGroups(counts, base - GIFT_MORE * groups.length);
    const picked = pickedNames();
    giftBadges.style.width = `${total}px`;
    giftBadges.innerHTML = groups.map((g, i) => {
      const { cols, shown } = plan[i];
      const names = g[2].slice(0, shown);
      const more = g[2].length - shown;
      const rows = [names.slice(0, cols), names.slice(cols)].filter(r => r.length);
      let order = 0;
      const rowHtml = rows.map((row, r) => `<span class="gift-row">${row.map(n => {
        const z = names.length - order++;
        return `<img class="${picked.has(n) ? "is-picked" : ""}" style="z-index:${z}" src="./images/students/${encodeURIComponent(n)}.png" alt="" title="${escapeHtml(n)}" onerror="this.remove()">`;
      }).join("")}${more && r === rows.length - 1 ? `<span class="zoom-more">+${more}</span>` : ""}</span>`).join("");
      return `<div class="gift-group gift-group-${g[0]}" title="${g[1]}（${g[2].length}人）"><span class="gift-group-label">${g[1]}</span><span class="gift-group-icons" style="--step:${GIFT_STEP - GIFT_ICON}px">${rowHtml}</span></div>`;
    }).join("");
    giftBadges.hidden = false;
  };
  // 配置図の家具は画像要素ではないので、家具名から画像を引く（読み込めなければ表示しない）。
  const isTile = el => el?.classList?.contains("cafe-tile");
  const usable = el => isTile(el) || (el && !el.classList.contains("image-missing") && el.complete && el.naturalWidth > 0);
  zoomImg.addEventListener("error", () => { zoom.hidden = true; });
  const hide = () => { zoom.hidden = true; };
  const show = (source, x, y, centered) => {
    zoomImg.src = isTile(source) ? `./images/furniture/${encodeURIComponent(source.dataset.furnitureName)}.png` : source.src;
    // 家具は、対応する生徒の画像を右下にバッジとして添える。
    const names = (source.dataset.students || "").split("|").filter(Boolean);
    const shown = names.slice(0, 5);
    badges.innerHTML = shown.map(name => `<img src="./images/students/${encodeURIComponent(name)}.png" alt="" title="${escapeHtml(name)}" onerror="this.remove()">`).join("")
      + (names.length > shown.length ? `<span class="zoom-more">+${names.length - shown.length}</span>` : "");
    zoom.style.minWidth = "";
    const withGiftBadges = Boolean(source.dataset.giftBadge && giftData && giftBadgeSetting.checked);
    zoom.classList.toggle("is-gift", withGiftBadges);
    if (withGiftBadges) renderGiftBadges(source.dataset.giftBadge); else { giftBadges.innerHTML = ""; giftBadges.hidden = true; }
    zoom.hidden = false;
    const w = zoom.offsetWidth, h = zoom.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    let left = centered ? (vw - w) / 2 : x + 16;
    let top = centered ? (vh - h) / 2 : y + 16;
    if (!centered) {
      if (left + w > vw - 8) left = x - w - 16;
      if (top + h > vh - 8) top = vh - h - 8;
    }
    zoom.style.left = Math.max(8, left) + "px";
    zoom.style.top = Math.max(8, top) + "px";
  };
  document.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse") return;
    const img = event.target.closest?.(SELECTOR);
    if (usable(img)) show(img, event.clientX, event.clientY, false); else hide();
  });
  document.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || zoom.hidden || !event.target.closest?.(SELECTOR)) return;
    show(event.target.closest(SELECTOR), event.clientX, event.clientY, false);
  });
  document.addEventListener("pointerout", event => {
    if (event.pointerType === "mouse" && event.target.closest?.(SELECTOR)) hide();
  });
  // タッチ：画像をタップで拡大、もう一度どこかをタップで閉じる
  document.addEventListener("click", event => {
    const touch = !window.matchMedia("(hover: hover)").matches;
    if (!touch) return;
    const img = event.target.closest?.(SELECTOR);
    if (usable(img) && zoom.hidden) { event.preventDefault(); show(img, 0, 0, true); } else hide();
  }, true);
  window.addEventListener("scroll", hide, true);
}

$("#student-selected-only").addEventListener("click", event => {
  const button = event.currentTarget;
  button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
  button.classList.toggle("is-on", button.getAttribute("aria-pressed") === "true");
  renderStudentList();
});

// その他エリアの折りたたみ（パソコンのみ）
{
  const KEY = "ba-other-collapsed";
  const dashboard = document.querySelector(".input-dashboard");
  const button = $("#other-toggle");
  const apply = collapsed => {
    dashboard.classList.toggle("is-other-collapsed", collapsed);
    button.setAttribute("aria-expanded", String(!collapsed));
    button.textContent = collapsed ? "▸ 開く" : "▾ 折りたたむ";
    button.title = collapsed ? "その他を開く" : "その他を折りたたむ";
  };
  let collapsed = false;
  try { collapsed = localStorage.getItem(KEY) === "1"; } catch {}
  apply(collapsed);
  button.addEventListener("click", () => {
    collapsed = !collapsed;
    apply(collapsed);
    try { localStorage.setItem(KEY, collapsed ? "1" : "0"); } catch {}
  });
}
