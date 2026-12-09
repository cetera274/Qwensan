// File: tests/tests.js
(function () {
  "use strict";

  const L = window.StudyLogic;
  const results = [];

  function test(name, fn) {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (e) {
      results.push({ name, ok: false, message: e.message });
    }
  }

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || "assertion failed");
    }
  }

  function assertEqual(actual, expected, message) {
    if (actual !== expected) {
      throw new Error(`${message || ""} 期待値 ${JSON.stringify(expected)}、実際 ${JSON.stringify(actual)}`);
    }
  }

  function mulberry32(seed) {
    let a = seed;
    return function () {
      a += 0x6D2B79F5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeQuestion(id, est, attempts, correct) {
    const a = attempts || 0;
    const c = correct || 0;
    return {
      id,
      question: `問題${id}`,
      answer: "答え",
      explanation: "解説",
      estimated_time_sec: est,
      user_stats: {
        attempts: a,
        correct_count: c,
        accuracy: a > 0 ? c / a : null,
        predicted_accuracy: null,
        last_result: null
      }
    };
  }

  function makeData(questions) {
    return { schema_version: "1.0", questions };
  }

  function load(obj) {
    const r = L.validateAndNormalize(obj);
    if (r.errors.length > 0) {
      throw new Error(`検証失敗: ${r.errors.join(" / ")}`);
    }
    return r.data;
  }

  function hasErrorContaining(obj, text) {
    const r = L.validateAndNormalize(obj);
    return r.errors.some((e) => e.includes(text));
  }

  // 読み込み・検証

  test("正常なJSONを読み込める", () => {
    const parsed = L.parseJsonText(JSON.stringify(makeData([makeQuestion("q1", 60)])));
    assert(parsed.ok, "構文解析に失敗");
    const r = L.validateAndNormalize(parsed.data);
    assertEqual(r.errors.length, 0, "エラー数");
  });

  test("user_stats などが省略されたJSONを初期化して読み込める", () => {
    const data = load({
      schema_version: "1.0",
      questions: [{ id: "q1", question: "Q", answer: "A", explanation: "E", estimated_time_sec: 30 }]
    });
    assertEqual(data.questions[0].user_stats.attempts, 0);
    assertEqual(data.time_calibration.factor, 1);
    assert(Array.isArray(data.session_history), "session_history が配列でない");
  });

  test("JSON構文エラーを行番号付きで通知する", () => {
    const parsed = L.parseJsonText("{\n  \"questions\": [\n    {\"id\": \"q1\",}\n  ]\n}");
    assert(!parsed.ok, "エラーにならない");
    assert(parsed.error.includes("構文エラー"), "メッセージが不適切");
  });

  test("空ファイルを通知する", () => {
    assert(!L.parseJsonText("   ").ok);
  });

  test("最上位が配列ならエラー", () => {
    assert(L.validateAndNormalize([]).errors.length > 0);
  });

  test("questions がなければエラー", () => {
    assert(hasErrorContaining({ schema_version: "1.0" }, "questions"));
  });

  test("答えの不足を検出する", () => {
    const q = makeQuestion("q1", 60);
    delete q.answer;
    assert(hasErrorContaining(makeData([q]), "answer"));
  });

  test("空の解説を検出する", () => {
    const q = makeQuestion("q1", 60);
    q.explanation = "  ";
    assert(hasErrorContaining(makeData([q]), "explanation"));
  });

  test("問題IDの重複を検出する", () => {
    assert(hasErrorContaining(makeData([makeQuestion("q1", 60), makeQuestion("q1", 30)]), "重複"));
  });

  test("文字列の予想時間を検出する", () => {
    const q = makeQuestion("q1", 60);
    q.estimated_time_sec = "60";
    assert(hasErrorContaining(makeData([q]), "estimated_time_sec"));
  });

  test("0以下の予想時間を検出する", () => {
    assert(hasErrorContaining(makeData([makeQuestion("q1", -5)]), "estimated_time_sec"));
  });

  test("正解回数が挑戦回数を超えるとエラー", () => {
    assert(hasErrorContaining(makeData([makeQuestion("q1", 60, 2, 3)]), "超えています"));
  });

  test("非対応のメジャーバージョンはエラー", () => {
    const d = makeData([makeQuestion("q1", 60)]);
    d.schema_version = "2.0";
    assert(hasErrorContaining(d, "対応していません"));
  });

  test("正答率の不整合を警告し再計算する", () => {
    const q = makeQuestion("q1", 60, 4, 1);
    q.user_stats.accuracy = 0.9;
    const r = L.validateAndNormalize(makeData([q]));
    assertEqual(r.errors.length, 0);
    assert(r.warnings.some((w) => w.includes("accuracy")), "警告がない");
    assertEqual(r.data.questions[0].user_stats.accuracy, 0.25);
  });

  test("未知の項目を保持する", () => {
    const d = makeData([makeQuestion("q1", 60)]);
    d.title = "一次方程式A";
    d.questions[0].tags = ["方程式"];
    const data = load(d);
    assertEqual(data.title, "一次方程式A");
    assertEqual(data.questions[0].tags[0], "方程式");
  });

  // 出題選定

  test("読み込んだJSON内の問題だけを重複なく出題する", () => {
    const qs = load(makeData([makeQuestion("a", 60), makeQuestion("b", 60), makeQuestion("c", 60)])).questions;
    const plan = L.selectQuestions(qs, 3600, 1.0, { rng: mulberry32(1) });
    const ids = plan.selected.map((s) => s.question.id);
    assertEqual(new Set(ids).size, ids.length, "重複あり");
    ids.forEach((id) => assert(["a", "b", "c"].includes(id), `不明なID ${id}`));
  });

  test("予測正答率が低い問題が優先される", () => {
    const qs = load(makeData([
      makeQuestion("high", 60, 5, 5),
      makeQuestion("low", 60, 5, 0),
      makeQuestion("new", 60)
    ])).questions;
    for (let seed = 1; seed <= 20; seed += 1) {
      const plan = L.selectQuestions(qs, 3600, 1.0, { rng: mulberry32(seed) });
      const ids = plan.selected.map((s) => s.question.id);
      assertEqual(ids[0], "low", `seed ${seed} 先頭`);
      assertEqual(ids[2], "high", `seed ${seed} 末尾`);
    }
  });

  test("予想時間合計と余裕時間が必要時間を超えない", () => {
    const rng = mulberry32(42);
    const qs = [];
    for (let i = 0; i < 40; i += 1) {
      qs.push(makeQuestion(`q${i}`, 20 + Math.floor(rng() * 300), Math.floor(rng() * 5), 0));
    }
    const data = load(makeData(qs));
    for (let seed = 1; seed <= 30; seed += 1) {
      const limit = 60 + seed * 97;
      const plan = L.selectQuestions(data.questions, limit, 1.3, { rng: mulberry32(seed) });
      const sum = plan.selected.reduce((a, s) => a + s.timeSec, 0);
      assertEqual(sum, plan.plannedSec, "合計の不一致");
      assert(plan.plannedSec + plan.bufferSec <= limit, `limit ${limit} を超過`);
    }
  });

  test("収まらない問題を飛ばして後続の問題を確認する", () => {
    const qs = load(makeData([
      makeQuestion("long", 500, 3, 0),
      makeQuestion("short", 30, 3, 3)
    ])).questions;
    const plan = L.selectQuestions(qs, 120, 1.0, { rng: mulberry32(3) });
    assertEqual(plan.selected.length, 1);
    assertEqual(plan.selected[0].question.id, "short");
    assertEqual(plan.skippedForTime, 1);
  });

  test("同程度の問題の順番がランダムになる", () => {
    const qs = load(makeData(["a", "b", "c", "d"].map((id) => makeQuestion(id, 30)))).questions;
    const orders = new Set();
    for (let seed = 1; seed <= 30; seed += 1) {
      const plan = L.selectQuestions(qs, 3600, 1.0, { rng: mulberry32(seed) });
      orders.add(plan.selected.map((s) => s.question.id).join(","));
    }
    assert(orders.size > 1, "順番が変化しない");
  });

  test("時間内に収まらない場合の状態を返す", () => {
    const qs = load(makeData([makeQuestion("q1", 60)])).questions;
    const none = L.selectQuestions(qs, 30, 1.0);
    assertEqual(none.status, "none_fit");
    assertEqual(none.minRequiredSec, 70);
    assertEqual(L.selectQuestions(qs, 10, 1.0).status, "limit_too_short");
  });

  test("補正係数が予想時間に反映される", () => {
    assertEqual(L.calibratedTime(60, 1.5), 90);
    assertEqual(L.calibratedTime(10, 0.33), 4);
  });

  // 結果の反映

  function sampleRecord(results, actual) {
    return {
      mode: "normal",
      started_at: "2026-01-01T00:00:00.000Z",
      ended_at: "2026-01-01T00:05:00.000Z",
      limit_sec: 300,
      factor_used: 1.0,
      planned_sec: 120,
      actual_sec: actual,
      paused_sec: 0,
      results
    };
  }

  test("セッション結果で成績・履歴・補正係数が更新される", () => {
    const data = load(makeData([makeQuestion("q1", 60), makeQuestion("q2", 60), makeQuestion("q3", 60)]));
    const sm = L.applySessionResult(data, sampleRecord([
      { id: "q1", result: "correct" },
      { id: "q2", result: "incorrect" },
      { id: "q3", result: "skipped" }
    ], 200));
    const [q1, q2, q3] = data.questions;
    assertEqual(q1.user_stats.attempts, 1);
    assertEqual(q1.user_stats.correct_count, 1);
    assertEqual(q2.user_stats.attempts, 1);
    assertEqual(q2.user_stats.correct_count, 0);
    assertEqual(q3.user_stats.attempts, 0, "未回答は挑戦回数に含めない");
    assertEqual(q3.user_stats.last_result, "skipped");
    assertEqual(data.session_history.length, 1);
    assertEqual(data.session_history[0].actual_sec, 200, "実測時間の保存");
    assertEqual(data.time_calibration.total_predicted_sec, 120);
    assertEqual(data.time_calibration.factor, Math.round((800 / 720) * 10000) / 10000);
    assert(sm.calibrationApplied);
  });

  test("極端な実測時間は補正への寄与が制限される", () => {
    const data = load(makeData([makeQuestion("q1", 60)]));
    L.applySessionResult(data, sampleRecord([{ id: "q1", result: "correct" }], 100000));
    assertEqual(data.time_calibration.total_actual_sec, 60 * L.CONFIG.FACTOR_MAX);
  });

  test("再挑戦セッションは成績と補正を変更しない", () => {
    const data = load(makeData([makeQuestion("q1", 60, 1, 0)]));
    const record = sampleRecord([{ id: "q1", result: "correct" }], 50);
    record.mode = "retry";
    L.applySessionResult(data, record, { updateStats: false, updateCalibration: false });
    assertEqual(data.questions[0].user_stats.attempts, 1);
    assertEqual(data.time_calibration.session_count, 0);
    assertEqual(data.session_history.length, 1);
  });

  test("更新JSONを再読み込みして成績が保持される", () => {
    const data = load(makeData([makeQuestion("q1", 60), makeQuestion("q2", 90)]));
    L.applySessionResult(data, sampleRecord([
      { id: "q1", result: "correct" },
      { id: "q2", result: "incorrect" }
    ], 180));
    const text = L.serialize(data);
    const parsed = L.parseJsonText(text);
    assert(parsed.ok, "再読み込みの構文解析に失敗");
    const r = L.validateAndNormalize(parsed.data);
    assertEqual(r.errors.length, 0, "再読み込みでエラー");
    assertEqual(r.warnings.length, 0, "再読み込みで警告");
    assertEqual(r.data.questions[0].user_stats.correct_count, 1);
    assertEqual(r.data.questions[1].user_stats.attempts, 1);
    assertEqual(r.data.session_history.length, 1);
    assertEqual(r.data.time_calibration.factor, data.time_calibration.factor);
  });

  test("未挑戦問題の予測正答率はファイル全体の平均に近い値になる", () => {
    const data = load(makeData([makeQuestion("a", 60, 10, 8), makeQuestion("new", 60)]));
    const prior = L.computePriorMean(data.questions);
    assertEqual(data.questions[1].user_stats.predicted_accuracy, Math.round(prior * 10000) / 10000);
  });

  // 表示

  const list = document.getElementById("results");
  results.forEach((r) => {
    const li = document.createElement("li");
    li.className = r.ok ? "pass" : "fail";
    li.textContent = r.ok ? `✔ ${r.name}` : `✘ ${r.name}: ${r.message}`;
    list.appendChild(li);
  });
  const failed = results.filter((r) => !r.ok).length;
  const summary = document.getElementById("summary");
  summary.textContent = `${results.length}件中 ${results.length - failed}件成功、${failed}件失敗`;
  summary.className = failed === 0 ? "pass" : "fail";
})();w
