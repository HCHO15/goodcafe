import { buildCafeData } from "./cafe_data.js?v=51";
import { optimizeCafeFurniture } from "./cafe_optimizer.js?v=51";

self.onmessage = event => {
  try {
    const options = event.data;
    const cafeData = buildCafeData(options.giftData, options.furnitureData);
    const result = optimizeCafeFurniture({
      cafeData,
      furnitureData: options.furnitureData,
      targetStudentIds: options.targetStudentIds,
      mode: "target-exp",
      ownedCounts: options.ownedCounts,
      selectionBoxCounts: options.selectionBoxCounts,
      enabledSelectionBoxes: options.enabledSelectionBoxes,
      iterations: options.iterations,
      sampleCount: options.sampleCount,
      refinementPasses: options.refinementPasses ?? 2,
      refinementCandidates: options.refinementCandidates ?? 16,
      touchesPerUpdate: options.touchesPerUpdate,
      fixedObjects: options.fixedObjects ?? null,
      ...(Number.isInteger(options.layoutSeed) ? { layoutSeed: options.layoutSeed } : {}),
      onProgress: progress => self.postMessage({ type: "progress", progress })
    });
    self.postMessage({ type: "done", result });
  } catch (error) {
    self.postMessage({ type: "error", message: error?.message || String(error) });
  }
};
