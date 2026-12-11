import { optimizeGifts } from "./gift_optimizer.js?v=44";
import { buildCafeData } from "./cafe_data.js?v=44";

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
  const students = sortStudentsByKana(giftData.students).filter(s => s.studentName.toLocaleLowerCase("ja").includes(query));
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
  }).join("") || `<div class="empty-state">該当する生徒がいません。</div>`;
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
      <img src="./images/presents/${encodeURIComponent(g.name)}.png" alt="" loading="lazy" onerror="this.classList.add('image-missing')">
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
    layoutSeed: readValue("#cafe-layout-seed", "")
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
  renderFurnitureInventory();
  renderCafeBoxInventory();
}

/** 家具名の並び：数字始まり → 英字始まり → 五十音（読みは furniture_data.json の reading、無ければ名前）。 */
const furnitureSortKey = item => {
  const text = (item.reading || item.name).normalize("NFKC");
  const first = text[0] || "";
  return { group: /[0-9]/.test(first) ? 0 : /[A-Za-z]/.test(first) ? 1 : 2, text };
};
const furnitureCollator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
function sortFurniture(list) {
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
  const items = sortFurniture(furnitureData.furniture).filter(item =>
    (rank === "all" || item.rank === rank) &&
    (type === "all" || item.type === type) &&
    `${item.name} ${(item.studentNames || []).join(" ")}`.toLocaleLowerCase("ja").includes(query)
  );
  $("#furniture-inventory").innerHTML = items.map(item => `
    <article class="inventory-tile furniture-tile ${Number(saved.ownedCounts?.[item.id] || 0) > 0 ? "has-count" : ""} ${isTarget(item) ? "is-target" : ""}"${isTarget(item) ? ' title="育成対象の生徒に対応"' : ""}>
      <img src="./images/furniture/${encodeURIComponent(item.name)}.png" alt="" loading="lazy" onerror="this.classList.add('image-missing')">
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
  const rendered = layoutBoardTiles(store, storeNo, colorSeed).map(({ item, placement, size, hue, title }) =>
    `<div class="cafe-tile" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" style="grid-column:${placement.x+1}/span ${size.width};grid-row:${placement.y+1}/span ${size.height};--tile-hue:${hue}"><span>${escapeHtml(item.name)}</span></div>`);
  return `<div class="cafe-store"><h3>${storeNo}号店</h3><div class="cafe-board" aria-label="${storeNo}号店 20×20マス">${cells.join("")}${rendered.join("")}</div><p class="note">配置家具：${store.placements.length}個／ポップアップ用空きマス：6個</p></div>`;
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
  const boxText = Object.entries(best.selectionBoxesUsed).map(([id,count]) => `${boxNames[id]}：${count}個`).join("／");
  const progressText = progress
    ? `${progress.iteration.toLocaleString("ja-JP")} / ${progress.iterations.toLocaleString("ja-JP")}回`
    : `${(best.iterations ?? best.iteration ?? 0).toLocaleString("ja-JP")}回（局所改善 ${Number(best.refinementEvaluations || 0).toLocaleString("ja-JP")}候補）`;
  const noteText = best.note || "探索途中で見つかった暫定最良配置です。探索は大域最適解を保証しません。";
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
  currentCafeResult = best;
  currentCafeMode = mode;
  $("#cafe-boards-top").innerHTML = `<div class="cafe-boards">${renderCafeBoard(best.store1,1,best.layoutSeed ?? best.seed)}${renderCafeBoard(best.store2,2,best.layoutSeed ?? best.seed)}</div>`;
  $("#cafe-result").innerHTML = `
    <div class="cafe-result-actions"><button type="button" class="button button-secondary" id="export-cafe-image" ${progress ? "disabled" : ""}>画像に出力</button><button type="button" class="button button-secondary" id="save-cafe-layout" ${progress ? "disabled" : ""}>この配置を保存</button></div>
    <div class="cafe-result-summary"><div><span>${metricTitle}</span><strong>${metricValue}</strong></div><div><span>全生徒の1日期待EXP</span><strong>${best.totalExpectedDailyExp.toFixed(1)} EXP</strong></div><div><span>${progress ? "探索進行" : "探索"}</span><strong>${progressText}</strong></div></div>
    <p class="note">${escapeHtml(noteText)} 抽選試行：${best.sampleCount.toLocaleString("ja-JP")}回　配置の乱数の種：${best.layoutSeed ?? "-"}（設定タブに入力すると同じ配置を再現できます）</p>
    ${layoutQualityLine(best)}
    <div class="cafe-usage-summary"><div><span>評価対象</span><strong>${best.requestedUnits ?? (placedUnits + unplaced.length)}個</strong></div><div><span>配置済み</span><strong>${placedUnits}個</strong></div><div><span>未配置</span><strong>${unplaced.length}個</strong></div><div><span>選択ボックス使用</span><strong>${boxUsedTotal}個</strong></div></div>
    ${unplacedPanel}
    <details class="fold"><summary>育成対象の訪問確率（1更新あたり）</summary><div class="fold-body table-wrap"><table><thead><tr><th>生徒</th><th>1号店</th><th>2号店</th><th>合計</th></tr></thead><tbody>${studentRows}</tbody></table></div></details>
    <p class="note">家具選択ボックス使用数：${boxText || "0個"}。配置色は隣接家具を見分けるための表示で、家具の属性を示すものではありません。</p>`;
}

function layoutQualityLine(best) {
  const m = best.layoutMetrics;
  if (!m) return "";
  const pairs = m.store1.alignedPairs + m.store2.alignedPairs;
  const skew = m.store1.misalignedPairs + m.store2.misalignedPairs;
  const other = best.nonTarget
    ? `／育成対象以外の生徒の訪問確率：合計 ${best.nonTarget.totalVisitProbability.toFixed(2)}人分（1更新あたり、2店舗で計10人中）・最大 ${(best.nonTarget.maxVisitProbability * 100).toFixed(1)}%（${escapeHtml(best.nonTarget.maxStudentName)}）`
    : "";
  return `<p class="note">空きマス（ポップアップ用6マスを除く）：1号店 ${m.store1.emptyCells}／2号店 ${m.store2.emptyCells}${m.fillAdded ? `（効果の変わらない余り家具を${m.fillAdded}個追加）` : ""}／同じ家具が向きを揃えて隣り合う組：${pairs}（ずれた接し方：${skew}）／空きマスの離れ島：1号店 ${m.store1.gapIslands ?? 0}・2号店 ${m.store2.gapIslands ?? 0}／下4行の外にある空きマス：1号店 ${m.store1.gapOutsideBottom ?? 0}・2号店 ${m.store2.gapOutsideBottom ?? 0}${other}</p>`;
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

function runCafeOptimization() {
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
    const cafeMode = getCafeMode();
    const touchesPerUpdate = [Number(readValue("#cafe-touch-1", 1)), Number(readValue("#cafe-touch-2", 1))];
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 5000) throw new Error("探索回数は1〜5000の整数にしてください。");
    if (!Number.isInteger(sampleCount) || sampleCount < 100 || sampleCount > 100000) throw new Error("抽選試行回数は100〜100000の整数にしてください。");
    if (cafeWorker) cafeWorker.terminate();
    saveCafeInputs();
    $("#run-cafe-optimization").disabled = true;
    $("#cancel-cafe-optimization").hidden = false;
    $("#cancel-cafe-optimization").disabled = false;
    $("#cafe-result").innerHTML = "";
    $("#cafe-progress").textContent = "最適化を開始しています…";
    cafeWorker = new Worker("./cafe_optimizer_worker.js?v=44", { type: "module" });
    cafeWorker.onmessage = event => {
      const message = event.data;
      if (message.type === "progress") {
        const best = message.progress.best;
        const value = best ? `${best.targetExpectedDailyExp.toFixed(1)} EXP` : "評価中";
        const phaseLabel = message.progress.phase === "refinement" ? "配置改善中" : "探索中";
        $("#cafe-progress").textContent = `${phaseLabel}：${message.progress.iteration.toLocaleString("ja-JP")} / ${message.progress.iterations.toLocaleString("ja-JP")} 回　現在の最良値：${value}`;
        if (best) renderCafeResult(best, cafeMode, message.progress);
      } else if (message.type === "done") {
        renderCafeResult(message.result, cafeMode);
        $("#cafe-progress").textContent = `完了：${message.result.iterations.toLocaleString("ja-JP")}回の探索を実行しました。`;
        $("#run-cafe-optimization").disabled = false;
        $("#cancel-cafe-optimization").hidden = true;
        cafeWorker.terminate(); cafeWorker = null;
      } else if (message.type === "error") {
        $("#cafe-progress").textContent = `エラー：${message.message}`;
        $("#run-cafe-optimization").disabled = false;
        $("#cancel-cafe-optimization").hidden = true;
        cafeWorker.terminate(); cafeWorker = null;
      }
    };
    cafeWorker.onerror = error => {
      $("#cafe-progress").textContent = `エラー：${error.message || "ワーカーを実行できませんでした。"}`;
      $("#run-cafe-optimization").disabled = false;
      $("#cancel-cafe-optimization").hidden = true;
      cafeWorker?.terminate(); cafeWorker = null;
    };
    cafeWorker.postMessage({
      giftData, furnitureData, targetStudentIds: cafeTargets,
      mode: cafeMode,
      ownedCounts, selectionBoxCounts, enabledSelectionBoxes,
      iterations, sampleCount, touchesPerUpdate, layoutSeed
    });
  } catch (error) { alert(error.message || String(error)); }
}

function cancelCafeOptimization() {
  if (!cafeWorker) return;
  cafeWorker.terminate();
  cafeWorker = null;
  $("#run-cafe-optimization").disabled = false;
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
$("#run-cafe-optimization").addEventListener("click", runCafeOptimization);
$("#cancel-cafe-optimization").addEventListener("click", cancelCafeOptimization);
$("#cafe-result").addEventListener("click", event => {
  if (event.target.closest("#save-cafe-layout")) saveCafeLayout();
  if (event.target.closest("#export-cafe-image")) exportCafeImage();
});
$("#cafe-saved-layouts").addEventListener("click", handleCafeSavedLayoutAction);
$("#cafe-saved-layouts").addEventListener("change", handleCafeCompareChange);
["#cafe-touch-1", "#cafe-touch-2", "#cafe-iterations", "#cafe-samples", "#cafe-layout-seed"].forEach(selector => {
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

/* ===== 現在のカフェ（1号店／2号店）：ドラッグで長方形を塗る ===== */
(() => {
  const SIZE = 20, KEY = "ba-cafe-now-v1";
  const COLORS = ["#f28b82", "#fbbc57", "#8fd18a", "#6cc3e8", "#8e9cf0", "#d58ae0"];
  const board = $("#cafe-now-board");
  if (!board) return;
  const stage = $("#cafe-now-stage"), undoBtn = $("#cafe-now-undo");
  const UNDO_LIMIT = 5, ZOOM_MIN = 1, ZOOM_MAX = 6;
  let store = 0, colorIdx = 0, drag = null, zoom = 1;
  const history = [[], []];
  let data = [Array(SIZE * SIZE).fill(-1), Array(SIZE * SIZE).fill(-1)];
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s && Array.isArray(s.data) && s.data.length === 2 && s.data.every(d => Array.isArray(d) && d.length === SIZE * SIZE)) {
      data = s.data; colorIdx = Number(s.colorIdx) || 0;
    }
  } catch {}
  const updateUndo = () => { undoBtn.disabled = history[store].length === 0; };
  const pushHistory = () => {
    history[store].push({ cells: data[store].slice(), colorIdx });
    if (history[store].length > UNDO_LIMIT) history[store].shift();
    updateUndo();
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ data, colorIdx })); } catch {} };
  board.innerHTML = Array.from({ length: SIZE * SIZE }, () => '<i class="cn-cell"></i>').join("");
  const cells = [...board.children];
  const rect = () => drag && {
    x0: Math.min(drag.sx, drag.ex), x1: Math.max(drag.sx, drag.ex),
    y0: Math.min(drag.sy, drag.ey), y1: Math.max(drag.sy, drag.ey)
  };
  function draw() {
    const r = rect(), color = COLORS[colorIdx % COLORS.length];
    cells.forEach((el, i) => {
      const x = i % SIZE, y = Math.floor(i / SIZE);
      const inDrag = r && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
      const c = inDrag ? color : (data[store][i] >= 0 ? COLORS[data[store][i]] : "");
      el.style.background = c;
      el.classList.toggle("is-preview", !!inDrag);
    });
  }
  function cellAt(event) {
    const b = board.getBoundingClientRect();
    const clamp = v => Math.max(0, Math.min(SIZE - 1, v));
    return {
      x: clamp(Math.floor((event.clientX - b.left) / b.width * SIZE)),
      y: clamp(Math.floor((event.clientY - b.top) / b.height * SIZE))
    };
  }
  board.addEventListener("pointerdown", e => {
    if (e.button !== undefined && e.button !== 0) return;
    const c = cellAt(e);
    drag = { sx: c.x, sy: c.y, ex: c.x, ey: c.y };
    board.setPointerCapture(e.pointerId);
    draw();
  });
  board.addEventListener("pointermove", e => {
    if (!drag) return;
    const c = cellAt(e);
    if (c.x !== drag.ex || c.y !== drag.ey) { drag.ex = c.x; drag.ey = c.y; draw(); }
  });
  const finish = commit => {
    if (!drag) return;
    const r = rect();
    drag = null;
    if (commit) {
      pushHistory();
      for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) data[store][y * SIZE + x] = colorIdx % COLORS.length;
      colorIdx = (colorIdx + 1) % COLORS.length;
      save();
    }
    draw();
  };
  board.addEventListener("pointerup", () => finish(true));
  board.addEventListener("pointercancel", () => finish(false));
  document.querySelectorAll(".mini-tab").forEach(btn => btn.addEventListener("click", () => {
    store = Number(btn.dataset.store); drag = null; updateUndo();
    document.querySelectorAll(".mini-tab").forEach(b => b.classList.toggle("active", b === btn));
    draw();
  }));
  $("#cafe-now-clear").addEventListener("click", () => {
    if (!data[store].some(v => v >= 0) || !confirm(`${store + 1}号店の色塗りをクリアしますか？`)) return;
    pushHistory(); data[store].fill(-1); save(); draw();
  });
  undoBtn.addEventListener("click", () => {
    const prev = history[store].pop();
    if (!prev) return;
    data[store] = prev.cells; colorIdx = prev.colorIdx;
    save(); updateUndo(); draw();
  });

  // --- ホイールで拡大縮小（カーソル位置を中心に）。ミニタブ領域全体をビューポートとして使う ---
  const fitSize = () => Math.max(40, Math.floor(Math.min(stage.clientWidth, stage.clientHeight)) - 2);
  const applySize = () => { const px = Math.round(fitSize() * zoom); board.style.width = board.style.height = px + "px"; };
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
  applySize(); updateUndo();
  draw();
})();

loadData().catch((err) => {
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
