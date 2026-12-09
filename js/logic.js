// File: js/logic.js
(function (global) {
  "use strict";

  const CONFIG = Object.freeze({
    CURRENT_SCHEMA_VERSION: "1.0",
    SUPPORTED_MAJOR: 1,
    BUFFER_SEC: 10,
    PRIOR_STRENGTH: 2,
    CALIBRATION_PSEUDO_SEC: 600,
    FACTOR_MIN: 0.5,
    FACTOR_MAX: 3.0,
    BUCKET_WIDTH: 0.1,
    MAX_ESTIMATED_SEC: 7200
  });

  const RESULTS = Object.freeze(["correct", "incorrect", "skipped"]);

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim() !== "";
  }

  function isNonNegativeInteger(value) {
    return Number.isInteger(value) && value >= 0;
  }

  function isNonNegativeNumber(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  function round(value, digits) {
    const p = Math.pow(10, digits);
    return Math.round(value * p) / p;
  }

  function defaultUserStats() {
    return {
      attempts: 0,
      correct_count: 0,
      accuracy: null,
      predicted_accuracy: null,
      last_result: null
    };
  }

  function defaultTimeCalibration() {
    return {
      session_count: 0,
      total_predicted_sec: 0,
      total_actual_sec: 0,
      factor: 1.0
    };
  }

  function positionToLineColumn(text, position) {
    const lines = text.slice(0, position).split("\n");
    return { line: lines.length, column: lines[lines.length - 1].length + 1 };
  }

  function parseJsonText(rawText) {
    const text = String(rawText).replace(/^\uFEFF/, "");
    if (text.trim() === "") {
      return { ok: false, error: "ファイルが空です。" };
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      let location = "";
      const lineMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
      const posMatch = /position\s+(\d+)/i.exec(message);
      if (lineMatch) {
        location = `${lineMatch[1]}行目 ${lineMatch[2]}文字目付近`;
      } else if (posMatch) {
        const lc = positionToLineColumn(text, Number(posMatch[1]));
        location = `${lc.line}行目 ${lc.column}文字目付近`;
      }
      const hint = "カンマの過不足、引用符の閉じ忘れ、数式のバックスラッシュが \\\\ になっていない箇所がないか確認してください。";
      return {
        ok: false,
        error: `JSONの構文エラーです${location ? `（${location}）` : ""}。${hint}（詳細: ${message}）`
      };
    }
  }

  function computeAccuracy(stats) {
    if (!stats || !stats.attempts) {
      return null;
    }
    return stats.correct_count / stats.attempts;
  }

  // 読み込んだファイル全体の正答率（ラプラス平滑化）を、各問題の事前平均とする
  function computePriorMean(questions) {
    let correct = 0;
    let attempts = 0;
    questions.forEach((q) => {
      correct += q.user_stats.correct_count;
      attempts += q.user_stats.attempts;
    });
    return (correct + 1) / (attempts + 2);
  }

  // ベイズ縮小推定: (正解数 + k × 事前平均) ÷ (挑戦回数 + k)
  function predictedAccuracy(stats, priorMean) {
    const k = CONFIG.PRIOR_STRENGTH;
    return (stats.correct_count + k * priorMean) / (stats.attempts + k);
  }

  function confidenceLabel(attempts) {
    if (attempts <= 0) {
      return "なし";
    }
    if (attempts < 3) {
      return "低";
    }
    if (attempts < 6) {
      return "中";
    }
    return "高";
  }

  // 補正係数 = (実測合計 + 擬似秒) ÷ (予想合計 + 擬似秒)。セッションが少ないうちは1.0に近づく
  function calibrationFactor(tc) {
    const p = CONFIG.CALIBRATION_PSEUDO_SEC;
    if (!tc || tc.total_predicted_sec <= 0) {
      return 1.0;
    }
    const raw = (tc.total_actual_sec + p) / (tc.total_predicted_sec + p);
    return round(Math.min(CONFIG.FACTOR_MAX, Math.max(CONFIG.FACTOR_MIN, raw)), 4);
  }

  function calibratedTime(estimatedSec, factor) {
    return Math.max(1, Math.ceil(estimatedSec * factor));
  }

  function recomputeStats(data) {
    const prior = computePriorMean(data.questions);
    data.questions.forEach((q) => {
      const s = q.user_stats;
      const acc = computeAccuracy(s);
      s.accuracy = acc === null ? null : round(acc, 4);
      s.predicted_accuracy = round(predictedAccuracy(s, prior), 4);
    });
    data.time_calibration.factor = calibrationFactor(data.time_calibration);
    return data;
  }

  function questionLabel(q, index) {
    const idPart = isPlainObject(q) && isNonEmptyString(q.id) ? `（id: ${q.id}）` : "";
    return `questions[${index}]${idPart}`;
  }

  function validateUserStats(stats, label, errors, warnings) {
    const path = `${label}.user_stats`;

    if (stats.attempts === undefined) {
      stats.attempts = 0;
    } else if (!isNonNegativeInteger(stats.attempts)) {
      errors.push(`${path}.attempts: 0以上の整数にしてください。`);
    }

    if (stats.correct_count === undefined) {
      stats.correct_count = 0;
    } else if (!isNonNegativeInteger(stats.correct_count)) {
      errors.push(`${path}.correct_count: 0以上の整数にしてください。`);
    }

    const countsValid = isNonNegativeInteger(stats.attempts) && isNonNegativeInteger(stats.correct_count);

    if (countsValid && stats.correct_count > stats.attempts) {
      errors.push(`${path}: 正解回数（${stats.correct_count}）が挑戦回数（${stats.attempts}）を超えています。`);
    }

    if (stats.last_result === undefined) {
      stats.last_result = null;
    } else if (stats.last_result !== null && !RESULTS.includes(stats.last_result)) {
      errors.push(`${path}.last_result: "correct"・"incorrect"・"skipped"・null のいずれかにしてください。`);
    }

    if (countsValid && stats.accuracy !== undefined) {
      const expected = computeAccuracy(stats);
      const stored = stats.accuracy;
      const mismatch = expected === null
        ? stored !== null
        : typeof stored !== "number" || Math.abs(stored - expected) > 0.001;
      if (mismatch) {
        const shown = expected === null ? "null" : String(round(expected, 4));
        warnings.push(`${path}.accuracy: 正解回数・挑戦回数と一致しないため、再計算した値（${shown}）に置き換えます。`);
      }
    }

    const pa = stats.predicted_accuracy;
    if (pa !== undefined && pa !== null && !(typeof pa === "number" && pa >= 0 && pa <= 1)) {
      warnings.push(`${path}.predicted_accuracy: 0〜1の数値ではないため再計算します。`);
    }
  }

  function validateSchemaVersion(data, errors, warnings) {
    const current = CONFIG.CURRENT_SCHEMA_VERSION.split(".").map(Number);
    if (data.schema_version === undefined) {
      warnings.push(`schema_version がないため "${CONFIG.CURRENT_SCHEMA_VERSION}" として扱います。`);
      data.schema_version = CONFIG.CURRENT_SCHEMA_VERSION;
      return;
    }
    if (typeof data.schema_version !== "string") {
      errors.push("schema_version: 文字列（例: \"1.0\"）で指定してください。");
      return;
    }
    const m = /^(\d+)\.(\d+)$/.exec(data.schema_version);
    if (!m) {
      errors.push(`schema_version: "${data.schema_version}" は「数字.数字」の形式ではありません。`);
      return;
    }
    const major = Number(m[1]);
    const minor = Number(m[2]);
    if (major !== CONFIG.SUPPORTED_MAJOR) {
      errors.push(`schema_version: バージョン ${data.schema_version} には対応していません（対応: ${CONFIG.SUPPORTED_MAJOR}.x）。`);
    } else if (minor > current[1]) {
      warnings.push(`schema_version ${data.schema_version} はこのアプリ（${CONFIG.CURRENT_SCHEMA_VERSION}）より新しい形式です。未知の項目はそのまま保持します。`);
    }
  }

  function validateTimeCalibration(data, errors, warnings) {
    if (data.time_calibration === undefined) {
      data.time_calibration = defaultTimeCalibration();
      return;
    }
    if (!isPlainObject(data.time_calibration)) {
      errors.push("time_calibration: オブジェクトにしてください。");
      return;
    }
    const tc = data.time_calibration;
    if (tc.session_count === undefined) {
      tc.session_count = 0;
    } else if (!isNonNegativeInteger(tc.session_count)) {
      errors.push("time_calibration.session_count: 0以上の整数にしてください。");
    }
    ["total_predicted_sec", "total_actual_sec"].forEach((key) => {
      if (tc[key] === undefined) {
        tc[key] = 0;
      } else if (!isNonNegativeNumber(tc[key])) {
        errors.push(`time_calibration.${key}: 0以上の数値にしてください。`);
      }
    });
    if (isNonNegativeNumber(tc.total_predicted_sec) && isNonNegativeNumber(tc.total_actual_sec) && tc.factor !== undefined) {
      const expected = calibrationFactor(tc);
      if (typeof tc.factor !== "number" || Math.abs(tc.factor - expected) > 0.0001) {
        warnings.push(`time_calibration.factor: 合計時間から再計算した値（${expected}）に置き換えます。`);
      }
    }
  }

  function validateAndNormalize(input) {
    const errors = [];
    const warnings = [];

    if (!isPlainObject(input)) {
      errors.push("ルート: JSONの最上位はオブジェクト（{ ... }）である必要があります。");
      return { errors, warnings, data: null };
    }

    const data = JSON.parse(JSON.stringify(input));

    validateSchemaVersion(data, errors, warnings);

    if (!Array.isArray(data.questions)) {
      errors.push("questions: 問題の配列が必要です。");
      return { errors, warnings, data: null };
    }
    if (data.questions.length === 0) {
      errors.push("questions: 問題が1問もありません。");
    }

    const seenIds = new Map();
    let initializedStats = 0;

    data.questions.forEach((q, i) => {
      const label = questionLabel(q, i);

      if (!isPlainObject(q)) {
        errors.push(`${label}: 問題はオブジェクトである必要があります。`);
        return;
      }

      if (!isNonEmptyString(q.id)) {
        errors.push(`${label}.id: 空でない文字列のIDが必要です。`);
      } else if (seenIds.has(q.id)) {
        errors.push(`${label}.id: ID "${q.id}" が questions[${seenIds.get(q.id)}] と重複しています。`);
      } else {
        seenIds.set(q.id, i);
      }

      [["question", "問題文"], ["answer", "答え"], ["explanation", "解説"]].forEach(([key, name]) => {
        if (q[key] === undefined) {
          errors.push(`${label}.${key}: ${name}がありません。`);
        } else if (!isNonEmptyString(q[key])) {
          errors.push(`${label}.${key}: ${name}は空でない文字列にしてください。`);
        }
      });

      const t = q.estimated_time_sec;
      if (t === undefined) {
        errors.push(`${label}.estimated_time_sec: 予想回答時間（秒）がありません。`);
      } else if (typeof t !== "number" || !Number.isFinite(t)) {
        errors.push(`${label}.estimated_time_sec: 数値で指定してください（"60" のような文字列は不可）。`);
      } else if (t <= 0) {
        errors.push(`${label}.estimated_time_sec: 0より大きい値にしてください。`);
      } else if (t > CONFIG.MAX_ESTIMATED_SEC) {
        warnings.push(`${label}.estimated_time_sec: ${t}秒は非常に長い値です。単位が秒か確認してください。`);
      }

      if (q.user_stats === undefined) {
        q.user_stats = defaultUserStats();
        initializedStats += 1;
      } else if (!isPlainObject(q.user_stats)) {
        errors.push(`${label}.user_stats: オブジェクトにしてください。`);
      } else {
        validateUserStats(q.user_stats, label, errors, warnings);
      }
    });

    if (initializedStats > 0) {
      warnings.push(`${initializedStats}問に user_stats がなかったため、未挑戦として初期化しました。`);
    }

    validateTimeCalibration(data, errors, warnings);

    if (data.session_history === undefined) {
      data.session_history = [];
    } else if (!Array.isArray(data.session_history)) {
      errors.push("session_history: 配列にしてください。");
    }

    if (errors.length > 0) {
      return { errors, warnings, data: null };
    }

    recomputeStats(data);
    return { errors, warnings, data };
  }

  function shuffle(array, rng) {
    const random = rng || Math.random;
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function selectQuestions(questions, limitSec, factor, options) {
    const opts = Object.assign({ rng: Math.random, bufferSec: CONFIG.BUFFER_SEC }, options);
    const prior = computePriorMean(questions);
    const budgetSec = limitSec - opts.bufferSec;
    const maxBucket = Math.round(1 / CONFIG.BUCKET_WIDTH) - 1;

    const candidates = questions.map((q) => {
      const predicted = predictedAccuracy(q.user_stats, prior);
      return {
        question: q,
        predicted,
        bucket: Math.min(Math.floor(predicted / CONFIG.BUCKET_WIDTH + 1e-9), maxBucket),
        timeSec: calibratedTime(q.estimated_time_sec, factor),
        confidence: confidenceLabel(q.user_stats.attempts)
      };
    });

    // 先にシャッフルしてから安定ソートすることで、同じ区間内の順序がランダムになる
    const ordered = shuffle(candidates, opts.rng);
    ordered.sort((a, b) => a.bucket - b.bucket);

    const selected = [];
    let used = 0;
    let skippedForTime = 0;

    if (budgetSec > 0) {
      ordered.forEach((c) => {
        if (used + c.timeSec <= budgetSec) {
          selected.push(c);
          used += c.timeSec;
        } else {
          skippedForTime += 1;
        }
      });
    }

    const minTimeSec = candidates.reduce((min, c) => Math.min(min, c.timeSec), Infinity);

    let status = "ok";
    if (budgetSec <= 0) {
      status = "limit_too_short";
    } else if (selected.length === 0) {
      status = "none_fit";
    }

    return {
      status,
      selected,
      plannedSec: used,
      bufferSec: opts.bufferSec,
      totalSec: used + opts.bufferSec,
      limitSec,
      budgetSec,
      candidateCount: candidates.length,
      skippedForTime,
      minTimeSec: Number.isFinite(minTimeSec) ? minTimeSec : 0,
      minRequiredSec: (Number.isFinite(minTimeSec) ? minTimeSec : 0) + opts.bufferSec
    };
  }

  function applySessionResult(data, record, options) {
    const opts = Object.assign({ updateStats: true, updateCalibration: true }, options);
    const byId = new Map(data.questions.map((q) => [q.id, q]));
    let correct = 0;
    let incorrect = 0;
    let skipped = 0;
    let rawPredictedSec = 0;

    record.results.forEach((r) => {
      const q = byId.get(r.id);
      if (!q) {
        return;
      }
      if (r.result === "correct") {
        correct += 1;
      } else if (r.result === "incorrect") {
        incorrect += 1;
      } else {
        skipped += 1;
      }
      if (r.result !== "skipped") {
        rawPredictedSec += q.estimated_time_sec;
      }
      if (opts.updateStats) {
        const s = q.user_stats;
        if (r.result === "correct") {
          s.attempts += 1;
          s.correct_count += 1;
        } else if (r.result === "incorrect") {
          s.attempts += 1;
        }
        s.last_result = r.result;
      }
    });

    const tc = data.time_calibration;
    const oldFactor = tc.factor;
    let calibrationApplied = false;
    let calibrationActualSec = null;
    let calibrationNote = "";

    if (!opts.updateCalibration) {
      calibrationNote = "再挑戦セッションのため、時間補正には使用しません。";
    } else if (rawPredictedSec <= 0) {
      calibrationNote = "正解・不正解の問題がないため、時間補正には使用しません。";
    } else if (!(record.actual_sec > 0)) {
      calibrationNote = "実測時間が0秒のため、時間補正には使用しません。";
    } else {
      // 終了忘れなどの極端な値が補正を壊さないよう、1回分の寄与を範囲内に制限する
      calibrationActualSec = Math.min(
        Math.max(record.actual_sec, rawPredictedSec * CONFIG.FACTOR_MIN),
        rawPredictedSec * CONFIG.FACTOR_MAX
      );
      tc.session_count += 1;
      tc.total_predicted_sec += rawPredictedSec;
      tc.total_actual_sec += calibrationActualSec;
      calibrationApplied = true;
      if (calibrationActualSec !== record.actual_sec) {
        calibrationNote = `実測時間が極端なため、補正には ${Math.round(calibrationActualSec)}秒として反映しました。`;
      }
    }

    data.session_history.push({
      session_id: `s${Date.now()}`,
      mode: record.mode,
      started_at: record.started_at,
      ended_at: record.ended_at,
      limit_sec: record.limit_sec,
      buffer_sec: record.mode === "normal" ? CONFIG.BUFFER_SEC : 0,
      factor_used: record.factor_used,
      planned_sec: record.planned_sec,
      predicted_raw_sec: rawPredictedSec,
      actual_sec: record.actual_sec,
      paused_sec: record.paused_sec,
      calibration_applied: calibrationApplied,
      calibration_actual_sec: calibrationActualSec,
      stats_applied: opts.updateStats,
      results: record.results.map((r) => ({ id: r.id, result: r.result }))
    });

    recomputeStats(data);

    const graded = correct + incorrect;
    return {
      correct,
      incorrect,
      skipped,
      accuracy: graded > 0 ? correct / graded : null,
      rawPredictedSec,
      oldFactor,
      newFactor: tc.factor,
      calibrationApplied,
      calibrationNote,
      statsApplied: opts.updateStats
    };
  }

  function serialize(data) {
    recomputeStats(data);
    return `${JSON.stringify(data, null, 2)}\n`;
  }

  global.StudyLogic = Object.freeze({
    CONFIG,
    RESULTS,
    parseJsonText,
    validateAndNormalize,
    recomputeStats,
    computeAccuracy,
    computePriorMean,
    predictedAccuracy,
    confidenceLabel,
    calibrationFactor,
    calibratedTime,
    shuffle,
    selectQuestions,
    applySessionResult,
    serialize
  });
})(typeof window !== "undefined" ? window : globalThis);
