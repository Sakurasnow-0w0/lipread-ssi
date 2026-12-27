/* 實測紀錄：每次辨識測試記下「目標詞、辨識結果、對不對」，算每個詞的正確率。
 *
 * 只存在這個瀏覽器的 localStorage，不會送到後端。要合併多台裝置的結果：
 * 各自「匯出 JSON」，再到同一台「匯入 JSON」（依 id 去重，重複匯入不會變兩筆）。
 *
 * 不依賴 core.js 的其他部分，方便在 Node 裡測試（tests/trials.test.js）。 */
(function (root) {
  "use strict";
  const LR = root.LR || (root.LR = {});

  const KEY = "lr-trials-v1";
  const MAX = 5000;              // localStorage 一般有 5 MB；一筆約 300 bytes，5000 筆約 1.5 MB
  const MAX_TEXT = 40;
  const TOP = 3;                 // 每筆另外存前三名，事後可以看「差一點」的情況
  const ID_RE = /^[0-9a-z-]{6,40}$/;

  const clean = (s, max = MAX_TEXT) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);

  function newId() {
    const t = new Date();
    const p = (n, w = 2) => String(n).padStart(w, "0");
    const rnd = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
    return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}-${rnd}`;
  }

  /** 把外來的資料（localStorage、匯入檔）整理成固定欄位；不合格回 null。 */
  function normalize(o) {
    if (!o || typeof o !== "object") return null;
    const id = clean(o.id, 40);
    const target = clean(o.target), predicted = clean(o.predicted);
    const at = clean(o.at, 40);
    if (!ID_RE.test(id) || !target || !Number.isFinite(Date.parse(at))) return null;
    const top = Array.isArray(o.top) ? o.top.slice(0, TOP).map((x) => ({ label: clean(x && x.label), dist: num(x && x.dist) }))
      .filter((x) => x.label && x.dist !== null) : [];
    const templates = num(o.templates), labels = num(o.labels);
    return {
      id, at, target, predicted,
      // 對不對一律由兩個詞比對決定，不採信檔案裡的 correct
      correct: !!predicted && predicted === target,
      tester: clean(o.tester, 20),
      by: clean(o.by, 60),
      top,
      templates: templates !== null && templates >= 0 ? Math.round(templates) : null,
      labels: labels !== null && labels >= 0 ? Math.round(labels) : null,
    };
  }

  function storage() {
    try { return root.localStorage || null; } catch { return null; }
  }

  function load() {
    const ls = storage();
    if (!ls) return [];
    try {
      const arr = JSON.parse(ls.getItem(KEY) || "[]");
      return Array.isArray(arr) ? arr.map(normalize).filter(Boolean) : [];
    } catch { return []; }
  }

  function save(list) {
    const ls = storage();
    if (!ls) throw new Error("這個瀏覽器不能存資料（可能是無痕模式或封鎖了儲存）");
    const sorted = list.slice().sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX);
    try { ls.setItem(KEY, JSON.stringify(sorted)); }
    catch { throw new Error("瀏覽器儲存空間滿了，請先匯出再清除舊紀錄"); }
    return sorted;
  }

  const listeners = new Set();
  const emit = () => { for (const f of listeners) { try { f(); } catch { /* 單一畫面出錯不影響其他 */ } } };

  const trials = {
    KEY, MAX, TOP, normalize,

    all: load,

    onChange(f) { listeners.add(f); return () => listeners.delete(f); },

    /**
     * 記一筆。ranked 是 LR.classify 的結果（由近到遠），第一名就是辨識結果。
     * 回傳存好的那筆。
     */
    add({ target, ranked, tester, by, templates, labels }) {
      const top = (ranked || []).slice(0, TOP).map((x) => ({ label: x.label, dist: Number(x.dist.toFixed(4)) }));
      const t = normalize({
        id: newId(), at: new Date().toISOString(), target,
        predicted: top[0] ? top[0].label : "", top, tester, by, templates, labels,
      });
      if (!t) throw new Error("目標詞不能空白");
      save(load().concat(t));
      emit();
      return t;
    },

    remove(id) {
      const list = load();
      const next = list.filter((t) => t.id !== id);
      if (next.length !== list.length) { save(next); emit(); }
      return list.length - next.length;
    },

    clear() {
      const ls = storage();
      if (ls) ls.removeItem(KEY);
      emit();
    },

    /** 合併匯入的紀錄（依 id 去重）。回傳 { added, skipped }。 */
    importJson(text) {
      let data;
      try { data = JSON.parse(text); } catch { throw new Error("不是 JSON 檔"); }
      const arr = Array.isArray(data) ? data : data && Array.isArray(data.trials) ? data.trials : null;
      if (!arr) throw new Error("找不到實測紀錄（要是這個網站匯出的實測 JSON）");
      const list = load();
      const seen = new Set(list.map((t) => t.id));
      let added = 0, skipped = 0;
      for (const o of arr) {
        const t = normalize(o);
        if (!t || seen.has(t.id)) { skipped++; continue; }
        seen.add(t.id); list.push(t); added++;
      }
      if (added) { save(list); emit(); }
      return { added, skipped };
    },

    exportJson(list = load()) {
      return JSON.stringify({ kind: "lipread-trials", version: 1, exportedAt: new Date().toISOString(), trials: list }, null, 1);
    },

    /** 每筆一列，給 Excel 用 */
    detailRows(list = load()) {
      const head = ["時間", "受測者", "目標詞", "辨識結果", "是否正確", "第2名", "第3名", "第1名距離", "範本數", "詞數", "記錄者", "id"];
      return [head].concat(list.map((t) => [
        t.at, t.tester, t.target, t.predicted, t.correct ? "正確" : "錯誤",
        t.top[1] ? t.top[1].label : "", t.top[2] ? t.top[2].label : "",
        t.top[0] ? t.top[0].dist : "", t.templates ?? "", t.labels ?? "", t.by, t.id,
      ]));
    },

    /**
     * 依目標詞統計。order 給定時照那個順序排（其餘接在後面，依次數多到少）。
     * 回傳 { rows: [{ target, n, correct, acc, wrong: [[詞, 次數], …] }], total: { n, correct, acc } }
     */
    stats(list = load(), order = []) {
      const m = new Map();
      for (const t of list) {
        let r = m.get(t.target);
        if (!r) m.set(t.target, (r = { target: t.target, n: 0, correct: 0, acc: NaN, wrongMap: new Map() }));
        r.n++;
        if (t.correct) r.correct++;
        else { const k = t.predicted || "（無結果）"; r.wrongMap.set(k, (r.wrongMap.get(k) || 0) + 1); }
      }
      const rank = new Map(order.map((w, i) => [w, i]));
      const rows = [...m.values()].map((r) => ({
        target: r.target, n: r.n, correct: r.correct, acc: r.correct / r.n,
        wrong: [...r.wrongMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
      })).sort((a, b) => {
        const ra = rank.has(a.target) ? rank.get(a.target) : Infinity, rb = rank.has(b.target) ? rank.get(b.target) : Infinity;
        return ra - rb || b.n - a.n || a.target.localeCompare(b.target);
      });
      const n = list.length, correct = list.filter((t) => t.correct).length;
      return { rows, total: { n, correct, acc: n ? correct / n : NaN } };
    },

    /** 統計表的 CSV 列 */
    statRows(list = load(), order = [], goal = 10) {
      const { rows, total } = trials.stats(list, order);
      const pct = (x) => (Number.isFinite(x) ? (x * 100).toFixed(1) + "%" : "");
      const head = ["目標詞", "實測次數", "答對", "正確率", `達到 ${goal} 次`, "錯成（次數）"];
      return [head].concat(rows.map((r) => [
        r.target, r.n, r.correct, pct(r.acc), r.n >= goal ? "是" : "否",
        r.wrong.map(([w, c]) => `${w}×${c}`).join("、"),
      ]), [["合計", total.n, total.correct, pct(total.acc), "", ""]]);
    },

    testers(list = load()) {
      return [...new Set(list.map((t) => t.tester).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    },
  };

  LR.trials = trials;
})(typeof window !== "undefined" ? window : globalThis);
