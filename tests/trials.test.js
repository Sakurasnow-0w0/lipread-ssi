// 實測紀錄（assets/trials.js）自動測試：用假的 localStorage 跑一遍。
// 執行：node tests/trials.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const code = fs.readFileSync(path.join(__dirname, "..", "assets", "trials.js"), "utf8");

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name, extra === undefined ? "" : JSON.stringify(extra)); }
}

function makeEnv({ full = false } = {}) {
  const data = new Map();
  const localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { if (full) throw new Error("QuotaExceededError"); data.set(k, String(v)); },
    removeItem: (k) => data.delete(k),
  };
  const ctx = { localStorage, JSON, Math, Date, Number, String, Array, Map, Set, Object, Error, Infinity, NaN };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { T: ctx.LR.trials, data };
}
const R = (...pairs) => pairs.map(([label, dist]) => ({ label, dist, sample: { speaker: "A" } }));

console.log("T1 記錄與判斷對錯");
{
  const { T } = makeEnv();
  let changes = 0;
  T.onChange(() => changes++);
  const a = T.add({ target: "喝水", ranked: R(["喝水", 1.2], ["謝謝", 2.5], ["不要", 3], ["你好", 4]), tester: "A", by: "訪客：A", templates: 150, labels: 5 });
  const b = T.add({ target: "喝水", ranked: R(["謝謝", 1.1], ["喝水", 1.3]), tester: "A" });
  check("第一名等於目標詞 → 正確", a.correct === true && a.predicted === "喝水");
  check("第一名不等於目標詞 → 錯誤", b.correct === false && b.predicted === "謝謝");
  check("只存前三名", a.top.length === 3 && a.top[2].label === "不要");
  check("存下範本數與詞數", a.templates === 150 && a.labels === 5);
  check("讀回 2 筆", T.all().length === 2);
  check("每次變動都通知畫面", changes === 2);
  let threw = false;
  try { T.add({ target: "  ", ranked: R(["喝水", 1]) }); } catch { threw = true; }
  check("目標詞空白會擋下", threw && T.all().length === 2);
}

console.log("T2 統計");
{
  const { T } = makeEnv();
  for (let i = 0; i < 10; i++) T.add({ target: "喝水", ranked: R([i < 7 ? "喝水" : (i < 9 ? "謝謝" : "不要"), 1]), tester: i % 2 ? "A" : "B" });
  for (let i = 0; i < 4; i++) T.add({ target: "你好", ranked: R([i < 1 ? "你好" : "謝謝", 1]), tester: "A" });
  T.add({ target: "會痛", ranked: R(["會痛", 1]), tester: "C" });
  const s = T.stats(undefined, ["你好", "謝謝", "喝水"]);
  check("依給定順序排（你好、喝水，其餘在後）", s.rows.map((r) => r.target).join() === "你好,喝水,會痛", s.rows.map((r) => r.target));
  const w = s.rows.find((r) => r.target === "喝水");
  check("喝水 10 次 7 對", w.n === 10 && w.correct === 7 && Math.abs(w.acc - 0.7) < 1e-9);
  check("錯成次數由多到少", JSON.stringify(w.wrong) === JSON.stringify([["謝謝", 2], ["不要", 1]]), w.wrong);
  check("合計 15 次 9 對", s.total.n === 15 && s.total.correct === 9);
  check("受測者清單", T.testers().join() === "A,B,C");
  const onlyA = T.stats(T.all().filter((t) => t.tester === "A"));
  check("可以只算某個受測者", onlyA.total.n === 9, onlyA.total);
  const rows = T.statRows(undefined, ["喝水"], 10);
  check("統計 CSV：喝水達到 10 次", rows[1][0] === "喝水" && rows[1][4] === "是" && rows[1][3] === "70.0%", rows[1]);
  check("統計 CSV：最後一列是合計", rows[rows.length - 1][0] === "合計" && rows[rows.length - 1][1] === 15);
  const d = T.detailRows();
  check("明細 CSV：表頭＋15 列", d.length === 16 && d[0][2] === "目標詞");
  const empty = makeEnv().T.stats();
  check("沒有紀錄時正確率是 NaN、不會出錯", empty.rows.length === 0 && Number.isNaN(empty.total.acc));
}

console.log("T3 刪除、清除");
{
  const { T } = makeEnv();
  const a = T.add({ target: "喝水", ranked: R(["喝水", 1]) });
  T.add({ target: "喝水", ranked: R(["謝謝", 1]) });
  check("刪除一筆", T.remove(a.id) === 1 && T.all().length === 1);
  check("刪不存在的 id 回 0", T.remove("nope-nope") === 0);
  T.clear();
  check("全部清除", T.all().length === 0);
}

console.log("T4 匯出、匯入合併");
{
  const A = makeEnv().T, B = makeEnv().T;
  A.add({ target: "喝水", ranked: R(["喝水", 1]), tester: "A" });
  A.add({ target: "謝謝", ranked: R(["不要", 1]), tester: "A" });
  B.add({ target: "你好", ranked: R(["你好", 1]), tester: "B" });
  const json = A.exportJson();
  const r1 = B.importJson(json);
  check("匯入 2 筆", r1.added === 2 && r1.skipped === 0 && B.all().length === 3, r1);
  const r2 = B.importJson(json);
  check("重複匯入不會變兩筆", r2.added === 0 && r2.skipped === 2 && B.all().length === 3, r2);
  const bad = JSON.parse(json);
  bad.trials.push({ id: "x", target: "喝水", at: "nope" }, { id: "20261214-120000-abcdef", target: "喝水", predicted: "謝謝", correct: true, at: "2026-12-14T04:00:00Z", tester: "<img src=x>" });
  const r3 = makeEnv().T;
  const res = r3.importJson(JSON.stringify(bad));
  check("格式不對的略過", res.added === 3 && res.skipped === 1, res);
  const forged = r3.all().find((t) => t.id === "20261214-120000-abcdef");
  check("檔案裡寫 correct: true 但詞不同 → 仍判錯誤", forged && forged.correct === false);
  check("純陣列也能匯入", makeEnv().T.importJson(JSON.stringify(JSON.parse(json).trials)).added === 2);
  let msg = "";
  try { B.importJson("{not json"); } catch (e) { msg = e.message; }
  check("壞檔給清楚的錯誤", /不是 JSON/.test(msg));
  try { B.importJson('{"foo":1}'); msg = ""; } catch (e) { msg = e.message; }
  check("不是實測檔給清楚的錯誤", /找不到實測紀錄/.test(msg));
}

console.log("T5 儲存異常");
{
  const { T, data } = makeEnv();
  data.set(T.KEY, "{壞掉");
  check("localStorage 內容壞掉時當作空的", T.all().length === 0);
  const full = makeEnv({ full: true }).T;
  let msg = "";
  try { full.add({ target: "喝水", ranked: R(["喝水", 1]) }); } catch (e) { msg = e.message; }
  check("空間滿了給清楚的錯誤", /空間滿了/.test(msg), msg);
}

console.log(`\n結果：${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
