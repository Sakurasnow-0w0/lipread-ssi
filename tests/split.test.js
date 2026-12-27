// 8:2 切分與評估（assets/core.js 的 LR.splitSamples / LR.evaluate "split8020"）自動測試。
// 執行：node tests/split.test.js
// 只載入 core.js 的純計算部分：用最小的假 window / document 讓檔案能執行，不碰鏡頭、網路或後端。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "assets", "core.js"), "utf8");
const noop = () => {};
const fakeEl = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => "" : fakeEl()), apply: () => fakeEl() });
const store = new Map();
const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const win = {
  LR_CONFIG: {}, addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
  localStorage: storage, sessionStorage: storage, location: { search: "", href: "http://127.0.0.1/", hostname: "127.0.0.1" },
  navigator: { userAgent: "node" }, setTimeout, clearTimeout,
};
win.window = win;
const ctx = Object.assign(win, { document: fakeEl(), EventTarget, console, URLSearchParams, Map, Set, Math, JSON, Promise, Date });
vm.createContext(ctx);
vm.runInContext(src, ctx);
const LR = ctx.LR;

let pass = 0, fail = 0;
function check(name, cond) { if (cond) pass++; else { fail++; console.log("✗ " + name); } }

// 5 詞 × 2 人 × 30 段，和 12 月實驗一樣
const WORDS = ["你好", "謝謝", "不要", "吃飯", "喝水"];
const samples = [];
for (const label of WORDS) for (const speaker of ["A", "B"]) for (let k = 0; k < 30; k++)
  samples.push({ id: `20261201-1200${String(k).padStart(2, "0")}-${label.charCodeAt(0).toString(16)}${speaker}${k}`, label, speaker });

const sp = LR.splitSamples(samples, { seed: 1 });
check("長度一致", sp.length === samples.length);
check("只有 train / test", sp.every((v) => v === "train" || v === "test"));
for (const label of WORDS) for (const speaker of ["A", "B"]) {
  const idx = samples.map((s, i) => i).filter((i) => samples[i].label === label && samples[i].speaker === speaker);
  const t = idx.filter((i) => sp[i] === "test").length;
  check(`${label}/${speaker} 是 24 訓練 + 6 評估`, t === 6 && idx.length - t === 24);
}
check("總共 240 訓練、60 評估", sp.filter((v) => v === "test").length === 60);

// 同一個 seed 結果固定；順序打亂、加入別的樣本後原本的分組不變
const again = LR.splitSamples(samples, { seed: 1 });
check("同 seed 結果相同", again.every((v, i) => v === sp[i]));
const shuffled = samples.slice().reverse();
const spR = LR.splitSamples(shuffled, { seed: 1 });
const byId = new Map(samples.map((s, i) => [s.id, sp[i]]));
check("樣本順序不影響分組", shuffled.every((s, i) => byId.get(s.id) === spR[i]));
const other = LR.splitSamples(samples, { seed: 2 });
check("不同 seed 分組不同", other.some((v, i) => v !== sp[i]));

// 小組合：1 段全部訓練；2 段 → 1/1；7 段 → round(1.4)=1 評估
const small = [{ id: "a1", label: "x", speaker: "A" }, { id: "b1", label: "y", speaker: "A" }, { id: "b2", label: "y", speaker: "A" },
  ...Array.from({ length: 7 }, (_, k) => ({ id: "c" + k, label: "z", speaker: "" }))];
const ss = LR.splitSamples(small, { seed: 1 });
check("只有 1 段的組合全放訓練", ss[0] === "train");
check("2 段 → 1 訓練 1 評估", ss.slice(1, 3).filter((v) => v === "test").length === 1);
check("7 段 → 1 評估", ss.slice(3).filter((v) => v === "test").length === 1);
check("空陣列", LR.splitSamples([], {}).length === 0);

// evaluate "split8020"：只評估 test、範本只用 train
// 距離：同詞 1、不同詞 5；但把每個 test 與其他 test 的距離設成 0，確認不會拿 test 當範本
const n = samples.length;
const D = new Float32Array(n * n);
for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
  if (i === j) continue;
  D[i * n + j] = sp[i] === "test" && sp[j] === "test" && samples[i].label !== samples[j].label ? 0 : samples[i].label === samples[j].label ? 1 : 5;
}
const res = LR.evaluate(samples, D, "split8020", { split: sp });
check("只評估 60 段 test", res.length === 60 && res.every((r) => sp[samples.indexOf(r.sample)] === "test"));
check("最近鄰都來自 train", res.every((r) => sp[samples.indexOf(r.nearest)] === "train"));
check("全部答對", res.every((r) => r.correct));
check("summarize 100%", LR.summarize(res, WORDS).acc === 1);
let threw = false;
try { LR.evaluate(samples, D, "split8020", { split: sp.slice(1) }); } catch { threw = true; }
check("切分長度不符會丟錯", threw);
check("沒給切分時用 seed 1", LR.evaluate(samples, D, "split8020").length === 60);
// 舊模式不受影響
check("留一法仍評估全部", LR.evaluate(samples, D, "loo").length === n);

console.log(`${pass} 項通過，${fail} 項失敗`);
process.exit(fail ? 1 : 0);
