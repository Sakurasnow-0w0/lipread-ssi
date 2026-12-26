// 前端核心模組（assets/core.js、assets/phrases.js、assets/fonts/kai-chars.js）自動測試
// 執行：node tests/core.test.js
// 涵蓋：DTW 與距離矩陣、留一法／8:2 切分／跨錄製者評估、Precision／Recall／F1 摘要、
//       即時取樣與前處理、樣本格式驗證、CSV 公式注入防護、DOM 事件防護、設定／通行證／同意規則、句庫字型一致性。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const readAsset = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key(i) { return [...m.keys()][i] ?? null; },
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); },
  };
}

class MockNode {}
class MockElement extends MockNode {
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.listeners = new Map();
    this.children = [];
    this.style = { cssText: "" };
    this.className = "";
    this.textContent = "";
  }
  setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
  getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  append(...items) { this.children.push(...items); }
}

function makeEnv(configOverride) {
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  const env = {
    console,
    Math, Date, JSON, Array, Object, Number, String, Boolean, RegExp, Error, Map, Set, Promise,
    Float32Array, Float64Array, Uint8Array,
    TextEncoder, TextDecoder, URLSearchParams, EventTarget, Event,
    isFinite, isNaN, parseInt, parseFloat, encodeURIComponent, decodeURIComponent,
    setTimeout, clearTimeout,
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    crypto: { getRandomValues: (arr) => crypto.randomFillSync(arr) },
    localStorage,
    sessionStorage,
    Node: MockNode,
    document: {
      createElement: (tag) => new MockElement(tag),
      createElementNS: (_ns, tag) => new MockElement(tag),
      body: new MockElement("body"),
      head: new MockElement("head"),
      documentElement: new MockElement("html"),
    },
    matchMedia: () => ({ matches: false }),
    location: { search: "", href: "https://sakurasnow-0w0.github.io/lipread-ssi/" },
  };
  env.window = env;
  vm.createContext(env);
  vm.runInContext(readAsset("assets/config.js"), env);
  if (configOverride) Object.assign(env.LR_CONFIG, configOverride);
  vm.runInContext(readAsset("assets/core.js"), env);
  vm.runInContext(readAsset("assets/phrases.js"), env);
  vm.runInContext(readAsset("assets/fonts/kai-chars.js"), env);
  return env;
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); }
}
const near = (a, b, eps = 1e-6) => Number.isFinite(a) && Math.abs(a - b) <= eps;

// 建立可區分的 20 維特徵序列（每個類別在不同維度有明顯波形）
function makeFrames(seed, len = 12, noise = 0) {
  return Array.from({ length: len }, (_, t) =>
    Array.from({ length: 20 }, (_, d) => {
      const base = d === (seed % 20) ? Math.sin((t + 1) / len * Math.PI) * 2.0 : 0.05 * Math.cos(t + d + seed);
      const jitter = noise ? (((t * 31 + d * 17 + seed * 13) % 11) - 5) * noise : 0;
      return Math.round((base + jitter) * 1e4) / 1e4;
    })
  );
}

(async function main() {
  console.log("1. DTW、權重、分類與距離矩陣");
  {
    const { LR } = makeEnv();
    const a = makeFrames(0, 10), b = makeFrames(3, 14);
    const w1 = Array(20).fill(1);
    check("相同序列 DTW 距離為 0", LR.dtw(a, a, w1) === 0);
    check("DTW 具備對稱性 d(a,b) === d(b,a)", near(LR.dtw(a, b, w1), LR.dtw(b, a, w1), 1e-9));
    check("不同序列 DTW 距離 > 0", LR.dtw(a, b, w1) > 0.1);
    check("單格資料權重退回全 1", LR.weights([{ frames: [Array(20).fill(0.5)] }]).every((x) => x === 1));

    const samples = [
      { id: "s1", label: "你好", speaker: "A", frames: makeFrames(0, 10) },
      { id: "s2", label: "你好", speaker: "B", frames: makeFrames(0, 12, 0.01) },
      { id: "s3", label: "謝謝", speaker: "A", frames: makeFrames(5, 10) },
      { id: "s4", label: "喝水", speaker: "B", frames: makeFrames(10, 10) },
    ];
    const w = LR.weights(samples);
    check("權重長度為 20 且全為正有限數", w.length === 20 && w.every((x) => Number.isFinite(x) && x > 0));
    const ranked = LR.classify(makeFrames(0, 11), samples, w);
    check("classify 每個內容只留最近一筆並由近到遠排序", ranked.length === 3 && ranked[0].label === "你好" && ranked[0].dist <= ranked[1].dist && ranked[1].dist <= ranked[2].dist, ranked.map((x) => [x.label, x.dist]));

    let lastProg = -1;
    const D = await LR.distanceMatrix(samples, w, (f) => { lastProg = f; });
    check("distanceMatrix 對角為 0、對稱且回報進度", D[0] === 0 && D[5] === 0 && near(D[1], D[4], 1e-6) && D[1] > 0 && lastProg >= 0.99, { d01: D[1], d10: D[4], lastProg });
  }

  console.log("2. 評估方式（留一法／8:2 切分／跨錄製者）");
  {
    const { LR } = makeEnv();
    const words = ["你好", "謝謝", "不要", "吃飯", "喝水"];
    const samples = [];
    // 模擬 12 月實驗規格：5 詞 × 30 段（兩位錄製者各 15 段）
    words.forEach((word, wi) => {
      for (let k = 0; k < 30; k++) {
        samples.push({
          id: `20261223-120000-${wi}x${String(k).padStart(2, "0")}aa`,
          label: word,
          speaker: k < 15 ? "A" : "B",
          frames: makeFrames(wi * 3, 10 + (k % 3), 0.005),
        });
      }
    });
    const w = LR.weights(samples);
    const D = await LR.distanceMatrix(samples, w);

    const loo = LR.evaluate(samples, D, "loo");
    check("留一法評估全部 150 段且全數正確", loo.length === 150 && loo.every((r) => r.correct));

    const sp1 = LR.evaluate(samples, D, "split8020");
    check("8:2 切分：5 詞 × 30 段切出 30 段測試（每詞 6 段）", sp1.length === 30, sp1.length);
    const perWordCount = new Map();
    for (const r of sp1) perWordCount.set(r.truth, (perWordCount.get(r.truth) || 0) + 1);
    check("8:2 切分：每詞固定分層取 6 段", words.every((wd) => perWordCount.get(wd) === 6), [...perWordCount.entries()]);

    // 打亂輸入順序後重新算距離矩陣與 8:2 切分，測試集 ID 集合必須完全一致（可重現性）
    const shuffled = samples.slice().reverse();
    const D2 = await LR.distanceMatrix(shuffled, LR.weights(shuffled));
    const sp2 = LR.evaluate(shuffled, D2, "split8020");
    const ids1 = sp1.map((r) => r.sample.id).sort().join(",");
    const ids2 = sp2.map((r) => r.sample.id).sort().join(",");
    check("8:2 切分結果不受輸入順序影響（可重現）", ids1 === ids2);

    const cross = LR.evaluate(samples, D, "cross");
    check("跨錄製者：全部 150 段皆只用對方的範本比對", cross.length === 150 && cross.every((r) => r.nearest.speaker !== r.sample.speaker));

    // 邊界條件：樣本數 1 與 2、單一錄製者與缺錄製者
    const edge = [
      { id: "e1", label: "孤詞", speaker: "A", frames: makeFrames(0, 8) },
      { id: "e2", label: "雙詞", speaker: "A", frames: makeFrames(4, 8) },
      { id: "e3", label: "雙詞", speaker: "A", frames: makeFrames(4, 8) },
      { id: "e4", label: "無名", speaker: "", frames: makeFrames(8, 8) },
      { id: "e5", label: "無名", speaker: "", frames: makeFrames(8, 8) },
    ];
    const De = await LR.distanceMatrix(edge, LR.weights(edge));
    check("留一法略過只有 1 段的孤詞", LR.evaluate(edge, De, "loo").every((r) => r.truth !== "孤詞"));
    check("8:2 切分對 2 段詞切 1 測試、略過 1 段孤詞", LR.evaluate(edge, De, "split8020").filter((r) => r.truth === "雙詞").length === 1 && LR.evaluate(edge, De, "split8020").every((r) => r.truth !== "孤詞"));
    check("跨錄製者略過單一錄製者與未填錄製者", LR.evaluate(edge, De, "cross").length === 0);
  }

  console.log("3. 混淆矩陣與 Precision／Recall／F1 摘要");
  {
    const { LR } = makeEnv();
    const labels = ["你好", "謝謝", "喝水"];
    // 你好：2 正確、1 誤判成謝謝（rowN=3, tp=2）
    // 謝謝：2 正確、0 誤判（rowN=2, tp=2, colN=4 → precision=0.5, recall=1.0, f1=2/3）
    // 喝水：0 正確、1 誤判成謝謝（rowN=1, tp=0, colN=0 → precision=NaN, recall=0, f1=0）
    const results = [
      { sample: { speaker: "A" }, truth: "你好", pred: "你好", correct: true },
      { sample: { speaker: "A" }, truth: "你好", pred: "你好", correct: true },
      { sample: { speaker: "B" }, truth: "你好", pred: "謝謝", correct: false },
      { sample: { speaker: "A" }, truth: "謝謝", pred: "謝謝", correct: true },
      { sample: { speaker: "B" }, truth: "謝謝", pred: "謝謝", correct: true },
      { sample: { speaker: "" }, truth: "喝水", pred: "謝謝", correct: false },
    ];
    const sum = LR.summarize(results, labels);
    check("整體準確率 4/6", sum.n === 6 && sum.hit === 4 && near(sum.acc, 4 / 6));
    const pHi = sum.perLabel.find((x) => x.key === "你好");
    const pTh = sum.perLabel.find((x) => x.key === "謝謝");
    const pWa = sum.perLabel.find((x) => x.key === "喝水");
    check("「你好」Precision=1, Recall=2/3, F1=0.8", near(pHi.precision, 1) && near(pHi.recall, 2 / 3) && near(pHi.f1, 0.8), pHi);
    check("「謝謝」Precision=0.5, Recall=1, F1=2/3", near(pTh.precision, 0.5) && near(pTh.recall, 1) && near(pTh.f1, 2 / 3), pTh);
    check("「喝水」無人預測時 Precision=NaN, Recall=0, F1=0", Number.isNaN(pWa.precision) && pWa.recall === 0 && pWa.f1 === 0, pWa);
    check("Macro Precision 忽略 NaN（(1+0.5)/2 = 0.75）", near(sum.macroPrecision, 0.75), sum.macroPrecision);
    check("Macro Recall 與 Macro F1 計算正確", near(sum.macroRecall, (2 / 3 + 1 + 0) / 3) && near(sum.macroF1, (0.8 + 2 / 3 + 0) / 3));
    check("confusions 依誤判次數與占比排序（喝水→謝謝 100% 排在 你好→謝謝 33% 前）",
      sum.confusions.length === 2 && sum.confusions[0].truth === "喝水" && sum.confusions[1].truth === "你好", sum.confusions);
    check("未填錄製者歸入「（未填）」", sum.perSpeaker.some((s) => s.key === "（未填）" && s.n === 1 && s.hit === 0));

    const empty = LR.summarize([], labels);
    check("空結果摘要安全回傳 NaN", empty.n === 0 && Number.isNaN(empty.acc) && Number.isNaN(empty.macroF1));
  }

  console.log("4. 即時取樣（LR.fromLiveSamples）與前處理");
  {
    const { LR } = makeEnv();
    const lipRow = Array(80).fill(0.1);
    const liveSamples = [];
    for (let i = 0; i < 30; i++) {
      // 前 5 格靜止（全 0.2），中間 15 格張嘴（第 0 維升至 1.2），後 10 格回靜止
      const v = i >= 6 && i <= 20 ? 1.2 : 0.2;
      const feat = Array(20).fill(0.2);
      feat[0] = v;
      liveSamples.push({ t: i * 40, feature: feat, lips: lipRow });
    }
    const res = LR.fromLiveSamples(liveSamples);
    check("即時取樣成功且 quality.source === 'live'", res.quality.source === "live" && res.quality.missed === 0 && res.frames.length >= 3, res.quality);
    check("前處理扣除開頭靜止基準並裁去前後靜止影格", res.frames.length < liveSamples.length && Math.max(...res.frames.map((f) => f[0])) > 0.9, res.frames.length);

    let threwEmpty = false;
    try { LR.fromLiveSamples([]); } catch { threwEmpty = true; }
    check("空取樣陣列拋出錯誤", threwEmpty);

    let threwMiss = false;
    try {
      const mostlyNull = Array.from({ length: 20 }, (_, i) => ({ t: i * 40, feature: i < 5 ? Array(20).fill(0.1) : null, lips: lipRow }));
      LR.fromLiveSamples(mostlyNull);
    } catch (e) { threwMiss = /抓不到臉/.test(e.message); }
    check("超過半數格數抓不到臉時拋錯提醒重錄", threwMiss);
  }

  console.log("5. 樣本格式驗證（LR.validateSample）");
  {
    const { LR } = makeEnv();
    const good = {
      id: "20261223-120000-abc123",
      label: "喝水",
      speaker: "小明",
      frames: makeFrames(1, 8),
      lips: Array.from({ length: 8 }, () => Array(80).fill(0.2)),
      video: { name: "a.mp4", path: "a.mp4", source: "google-drive", driveId: "FILEabcdef123456", folder: "喝水" },
      quality: { frames: 40, missed: 1, duration: 1.6, source: "live" },
      createdAt: "2026-12-23T12:00:00.000Z",
      createdBy: "訪客：小明",
      consent: { version: "2026-11-20", at: "2026-12-23T11:59:00.000Z" },
    };
    const v = LR.validateSample(good);
    check("合法樣本通過並保留 quality.source='live' 與合法 lips／driveId",
      v !== null && v.quality.source === "live" && Array.isArray(v.lips) && v.video.driveId === "FILEabcdef123456", v && v.quality);
    check("合法 quality.source='file' 保留，非法值歸為空字串",
      LR.validateSample(Object.assign({}, good, { quality: { frames: 10, missed: 0, duration: 0.4, source: "file" } })).quality.source === "file" &&
      LR.validateSample(Object.assign({}, good, { quality: { frames: 10, missed: 0, duration: 0.4, source: "hack" } })).quality.source === "");
    check("路徑穿越 id 被拒", LR.validateSample(Object.assign({}, good, { id: "../evil" })) === null);
    check("少於 3 格或超過 2000 格被拒",
      LR.validateSample(Object.assign({}, good, { frames: makeFrames(1, 2) })) === null &&
      LR.validateSample(Object.assign({}, good, { frames: makeFrames(1, 2001) })) === null);
    const nanFrames = makeFrames(1, 5); nanFrames[2][3] = NaN;
    check("frames 含 NaN 被拒", LR.validateSample(Object.assign({}, good, { frames: nanFrames })) === null);
    const badLips = LR.validateSample(Object.assign({}, good, { lips: [[1, 2]] }));
    check("格式不對的 lips 降級為 null 而非整筆失效", badLips !== null && badLips.lips === null);
    const badDrive = LR.validateSample(Object.assign({}, good, { video: { driveId: "bad/id" } }));
    check("非法 driveId 清為空字串", badDrive !== null && badDrive.video.driveId === "");
  }

  console.log("6. 工具函式與前端安全邊界");
  {
    const env = makeEnv();
    const { LR } = env;

    // CSV 防公式注入 + BOM
    const csv = LR.toCsv([
      ["標題", "公式", "逗號與引號"],
      ["正常", "=CMD|' /C calc'!A0", '說"你好",謝謝'],
      ["減號", "-1+1", "+SUM(A1)"],
      ["符號", "@HYPERLINK", "\t隱藏"],
    ]);
    check("toCsv 開頭含 UTF-8 BOM", csv.startsWith("\uFEFF"));
    check("toCsv 替 = + - @ \\t 開頭儲存格補前導單引號防公式注入",
      csv.includes("'=CMD") && csv.includes("'-1+1") && csv.includes("'+SUM(A1)") && csv.includes("'@HYPERLINK") && csv.includes("'\t隱藏"), csv);
    check("toCsv 正確跳脫雙引號與逗號", csv.includes('"說""你好"",謝謝"'));

    // 檔名解析
    check("parseVideoName 正確解析「喝水_小明_01.mp4」",
      LR.parseVideoName("喝水_小明_01.mp4").label === "喝水" && LR.parseVideoName("喝水_小明_01.mp4").speaker === "小明");
    check("parseVideoName 濾除手機相機自動檔名",
      LR.parseVideoName("IMG_0001.MOV").label === "" &&
      LR.parseVideoName("VID_20261223_120000.mp4").label === "" &&
      LR.parseVideoName("PXL_20261223.mp4").label === "" &&
      LR.parseVideoName("12345_A.mp4").label === "");

    // cleanText
    check("cleanText 移除控制字元並限制長度", LR.cleanText("  你\x00好\n世界\x7f  ", 3) === "你好世");

    // M11：LR.el 拒絕字串型 on* 事件屬性
    let elThrew = false;
    try { LR.el("button", { onclick: "alert(1)" }); } catch { elThrew = true; }
    check("M11：LR.el 傳入字串 on* 屬性必須拋錯", elThrew);
    const fn = () => {};
    const btn = LR.el("button", { onclick: fn, text: "測試" });
    check("LR.el 傳入函式 on* 屬性正常註冊事件", btn.listeners.get("click")[0] === fn && btn.textContent === "測試");

    // URL 白名單與 repo 名稱驗證
    check("settings.validUploadUrl 只允許 script.google.com/macros/s/.../exec",
      LR.settings.validUploadUrl("") &&
      LR.settings.validUploadUrl("https://script.google.com/macros/s/AKfycbx1BaHDXw8TOnZJr1OSrMFkMBcOr6qrCspMv9Qw5GAwHBDJO5npExrMmFMb05OqI7E15g/exec") &&
      !LR.settings.validUploadUrl("https://evil.example.com/macros/s/aaaaaaaaaaaaaaaaaaaa/exec") &&
      !LR.settings.validUploadUrl("http://script.google.com/macros/s/aaaaaaaaaaaaaaaaaaaa/exec") &&
      !LR.settings.validUploadUrl("https://script.google.com/macros/s/short/exec"));
    check("settings.valid 拒絕含斜線或空白的 repo 名稱",
      LR.settings.valid({ owner: "Sakurasnow-0w0", repo: "lipread-ssi-data", branch: "main" }) &&
      !LR.settings.valid({ owner: "bad/owner", repo: "r", branch: "main" }));

    // session：管理員通行證只進 sessionStorage，不進 localStorage
    const tok = "a".repeat(64);
    LR.session.save({ session: tok, role: "admin", expiresIn: 3600 }, true);
    check("管理員通行證即使 persist=true 也只存 sessionStorage、不存 localStorage",
      env.sessionStorage.getItem("lr-session") !== null && env.localStorage.getItem("lr-session") === null && LR.session.get().role === "admin");
    LR.session.save({ session: tok, role: "team", expiresIn: 3600 }, true);
    check("一般團隊通行證 persist=true 時存進 localStorage",
      env.localStorage.getItem("lr-session") !== null && LR.session.get().role === "team");
    LR.session.save({ session: tok, role: "team", expiresIn: 60 }, true);
    check("距離過期不到 120 秒的通行證直接視為失效", LR.session.get() === null);
    let badSess = false;
    try { LR.session.save({ session: "not-64-hex", role: "team", expiresIn: 3600 }, false); } catch { badSess = true; }
    check("格式不對的通行證被拒收", badSess);

    // policy：同意紀錄綁定人與版本
    LR.team.save("test-code", "小明", false);
    LR.policy.accept();
    check("本人同意目前版本有效", LR.policy.accepted() !== null);
    LR.team.save("test-code", "小華", false);
    check("共用裝置換人後，舊的同意紀錄立即失效", LR.policy.accepted() === null);
    LR.policy.accept();
    LR.policy.withdraw();
    check("withdraw() 後同意紀錄清除", LR.policy.accepted() === null);

    // contactFormUrl 白名單
    const badCfgEnv = makeEnv({ contactFormUrl: "https://evil.example.com/phish" });
    check("contactFormUrl 拒絕非 Google 表單網域", badCfgEnv.LR.policy.contactFormUrl === "");
    check("正式 config.js 的 contactFormUrl 通過白名單", LR.policy.contactFormUrl.startsWith("https://forms.gle/"));
  }

  console.log("7. 句庫（phrases.js）與楷體子集（kai-chars.js）一致性");
  {
    const env = makeEnv();
    const groups = env.LR_PHRASES;
    const kai = new Set([...env.LR_KAI_CHARS]);
    check("12 月實驗 5 組兩字詞置頂且標記 first: true",
      Array.isArray(groups) && groups[0].first === true && groups[0].items.join(",") === "你好,謝謝,不要,吃飯,喝水");

    const seen = new Set();
    const dupes = [];
    const missing = [];
    for (const g of groups) {
      for (const item of g.items) {
        if (seen.has(item)) dupes.push(item);
        seen.add(item);
        for (const ch of [...item]) {
          if (ch !== " " && !kai.has(ch)) missing.push(`${item}:${ch}`);
        }
      }
    }
    check("句庫所有詞組沒有重複詞", dupes.length === 0, dupes);
    check("句庫所有字元皆已收錄在楷體子集 kai-chars.js", missing.length === 0, missing);
  }

  console.log("8. 全站頁面內嵌腳本語法與靜態安全檢查");
  {
    const pages = ["index.html", "report.html", "schedule.html", "log.html", "architecture.html", "privacy.html"];
    const syntaxErrs = [];
    const unsafeSinks = [];
    const sinkRe = /\.\s*innerHTML\s*=|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(|\beval\s*\(/g;
    for (const p of pages) {
      const html = readAsset(p);
      let idx = 0;
      for (const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
        const body = m[1].trim();
        if (!body) continue;
        idx++;
        try { new vm.Script(body, { filename: `${p}#script${idx}` }); }
        catch (e) { syntaxErrs.push(`${p}#script${idx}: ${e.message}`); }
        if (sinkRe.test(body)) unsafeSinks.push(`${p}#script${idx}`);
        sinkRe.lastIndex = 0;
      }
    }
    check("6 個 HTML 頁面的所有內嵌 <script> 皆通過 JS 語法檢查", syntaxErrs.length === 0, syntaxErrs);
    check("6 個 HTML 頁面內嵌腳本無 innerHTML／insertAdjacentHTML／document.write／eval 寫入", unsafeSinks.length === 0, unsafeSinks);

    // core.js 的 innerHTML 只允許出現在 LR.icon 與 talkingLips 兩處常數 SVG
    const coreSrc = readAsset("assets/core.js");
    const coreInner = [...coreSrc.matchAll(/\.\s*innerHTML\s*=/g)];
    check("core.js 僅保留 2 處常數 SVG 的 innerHTML（LR.icon 與 talkingLips）", coreInner.length === 2, coreInner.length);

    // 確認公開設定檔不含疑似 token／私鑰
    const cfgSrc = readAsset("assets/config.js");
    check("assets/config.js 不含 GitHub token 或私鑰模式", !/(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|BEGIN [A-Z ]*PRIVATE KEY)/.test(cfgSrc));
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
