// File: js/app.js
(function () {
  "use strict";

  const L = window.StudyLogic;
  const MATH_DELIMITERS = [
    { left: "\\[", right: "\\]", display: true },
    { left: "\\(", right: "\\)", display: false }
  ];
  const RESULT_LABELS = { correct: "正解", incorrect: "不正解", skipped: "未回答" };
  const MAX_MESSAGES = 20;

  const state = {
    fileName: null,
    data: null,
    loadWarnings: [],
    dirty: false,
    limitSec: null,
    plan: null,
    session: null,
    lastSession: null,
    timerId: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach((key) => {
        const value = props[key];
        if (value === undefined || value === null || value === false) {
          return;
        }
        if (key === "className") {
          node.className = value;
        } else if (key === "text") {
          node.textContent = value;
        } else if (key.startsWith("on") && typeof value === "function") {
          node.addEventListener(key.slice(2), value);
        } else {
          node.setAttribute(key, value === true ? "" : String(value));
        }
      });
    }
    (children || []).forEach((child) => {
      if (child === null || child === undefined) {
        return;
      }
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function formatSec(totalSec) {
    const s = Math.max(0, Math.round(totalSec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function formatPercent(value) {
    if (value === null || value === undefined) {
      return "—";
    }
    return `${Math.round(value * 100)}%`;
  }

  function renderMath(target, text) {
    target.textContent = text;
    if (typeof window.renderMathInElement === "function") {
      try {
        window.renderMathInElement(target, {
          delimiters: MATH_DELIMITERS,
          throwOnError: false,
          errorColor: "#cf222e"
        });
      } catch (e) {
        target.textContent = text;
      }
    }
  }

  function messageBox(kind, title, items) {
    const list = el("ul", null, items.slice(0, MAX_MESSAGES).map((t) => el("li", { text: t })));
    if (items.length > MAX_MESSAGES) {
      list.appendChild(el("li", { text: `ほか ${items.length - MAX_MESSAGES} 件` }));
    }
    return el("div", {
      className: `message message-${kind}`,
      role: kind === "error" ? "alert" : "status"
    }, [el("p", { className: "message-title", text: title }), list]);
  }

  function renderMessages(container, errors, warnings) {
    clear(container);
    if (errors.length > 0) {
      container.appendChild(messageBox("error", `エラー（${errors.length}件）: 読み込みを中止しました`, errors));
    }
    if (warnings.length > 0) {
      container.appendChild(messageBox("warning", `注意（${warnings.length}件）`, warnings));
    }
  }

  function showScreen(name) {
    ["load", "setup", "session", "result"].forEach((n) => {
      $(`screen-${n}`).hidden = n !== name;
    });
    window.scrollTo(0, 0);
  }

  function updateFileBadge() {
    const badge = $("file-badge");
    if (state.fileName) {
      badge.textContent = `${state.fileName}${state.dirty ? "（未保存の変更あり）" : ""}`;
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  function setDirty(value) {
    state.dirty = value;
    updateFileBadge();
    const status = $("save-status");
    status.textContent = value
      ? "未保存の結果があります。ダウンロードして次回はそのファイルを読み込んでください。"
      : "ダウンロード済みです。保存したファイルを次回読み込んでください。";
    status.classList.toggle("saved", !value);
    $("btn-download-setup").hidden = !value;
  }

  // 読み込み

  function confirmDiscard() {
    return !state.dirty || window.confirm("ダウンロードしていない結果があります。破棄して続けますか？");
  }

  function handleFile(file) {
    if (!file) {
      return;
    }
    if (!confirmDiscard()) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadText(String(reader.result), file.name);
    reader.onerror = () => renderMessages($("load-messages"), ["ファイルを読み込めませんでした。"], []);
    reader.readAsText(file, "utf-8");
  }

  function loadText(text, fileName) {
    const parsed = L.parseJsonText(text);
    if (!parsed.ok) {
      renderMessages($("load-messages"), [parsed.error], []);
      showScreen("load");
      return;
    }
    const result = L.validateAndNormalize(parsed.data);
    if (result.errors.length > 0) {
      renderMessages($("load-messages"), result.errors, result.warnings);
      showScreen("load");
      return;
    }
    clear($("load-messages"));
    state.fileName = fileName;
    state.data = result.data;
    state.loadWarnings = result.warnings;
    state.plan = null;
    state.session = null;
    state.lastSession = null;
    setDirty(false);
    setDefaultLimit();
    renderSetup();
    showScreen("setup");
  }

  function loadSample() {
    if (!confirmDiscard()) {
      return;
    }
    fetch("samples/sample_A.json")
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.text();
      })
      .then((text) => loadText(text, "sample_A.json"))
      .catch(() => {
        renderMessages($("load-messages"), [
          "サンプルを取得できませんでした。ローカルでファイルを直接開いている場合は、サンプルJSONをダウンロードして「ファイルを選択」から読み込んでください。"
        ], []);
      });
  }

  // 出題設定

  function setDefaultLimit() {
    const history = state.data.session_history;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const h = history[i];
      if (h && h.mode === "normal" && typeof h.limit_sec === "number" && h.limit_sec > 0) {
        $("limit-minutes").value = String(Math.round(h.limit_sec / 60));
        return;
      }
    }
  }

  function renderSetup() {
    const d = state.data;
    const qs = d.questions;
    const factor = d.time_calibration.factor;
    let totalAttempts = 0;
    let totalCorrect = 0;
    let tried = 0;
    let allTime = 0;
    qs.forEach((q) => {
      totalAttempts += q.user_stats.attempts;
      totalCorrect += q.user_stats.correct_count;
      if (q.user_stats.attempts > 0) {
        tried += 1;
      }
      allTime += L.calibratedTime(q.estimated_time_sec, factor);
    });

    const rows = [
      ["ファイル", state.fileName],
      ["問題数", `${qs.length}問（挑戦済み ${tried}問）`],
      ["通算正答率", totalAttempts > 0 ? `${formatPercent(totalCorrect / totalAttempts)}（${totalCorrect} / ${totalAttempts}）` : "—"],
      ["記録済みセッション", `${d.session_history.length}回`],
      ["時間補正係数", `${factor.toFixed(2)}（補正に使用したセッション ${d.time_calibration.session_count}回）`],
      ["全問の補正後予想時間", formatSec(allTime)]
    ];

    const dl = $("file-summary");
    clear(dl);
    rows.forEach(([k, v]) => {
      dl.appendChild(el("dt", { text: k }));
      dl.appendChild(el("dd", { text: v }));
    });

    renderMessages($("setup-warnings"), [], state.loadWarnings);
    clear($("plan-area"));
    $("btn-start").hidden = true;
    $("btn-reshuffle").hidden = true;
    $("btn-download-setup").hidden = !state.dirty;
    updateFileBadge();
  }

  function makePlan() {
    const minutes = Number($("limit-minutes").value);
    const area = $("plan-area");
    if (!Number.isFinite(minutes) || minutes <= 0) {
      clear(area);
      area.appendChild(el("div", { className: "message message-error", role: "alert" }, [
        el("p", { text: "必要時間は1分以上の数値で入力してください。" })
      ]));
      $("btn-start").hidden = true;
      $("btn-reshuffle").hidden = true;
      return;
    }
    state.limitSec = Math.round(minutes * 60);
    state.plan = L.selectQuestions(state.data.questions, state.limitSec, state.data.time_calibration.factor);
    renderPlan();
  }

  function renderPlan() {
    const p = state.plan;
    const area = $("plan-area");
    clear(area);

    if (p.status !== "ok") {
      const title = p.status === "limit_too_short"
        ? `必要時間が余裕時間（${p.bufferSec}秒）以下のため、出題できません。`
        : "必要時間内に収まる問題がありません。";
      area.appendChild(el("div", { className: "message message-error", role: "alert" }, [
        el("p", { className: "message-title", text: title }),
        el("p", {
          text: `最も短い問題でも補正後 ${formatSec(p.minTimeSec)} かかります。余裕時間を含めて ${Math.ceil(p.minRequiredSec / 60)}分以上を指定してください。`
        })
      ]));
      $("btn-start").hidden = true;
      $("btn-reshuffle").hidden = true;
      return;
    }

    const lines = [
      `${p.selected.length}問を出題します（全${p.candidateCount}問中）。`,
      `予想合計 ${formatSec(p.plannedSec)} ＋ 余裕 ${p.bufferSec}秒 ＝ ${formatSec(p.totalSec)}（必要時間 ${formatSec(p.limitSec)}）`
    ];
    if (p.skippedForTime > 0) {
      lines.push(`残り時間に収まらない ${p.skippedForTime}問は今回は出題しません。`);
    } else {
      lines.push("読み込んだ全問題が時間内に収まりました。");
    }

    area.appendChild(el("div", { className: "message message-info" }, lines.map((t) => el("p", { text: t }))));

    const tbody = el("tbody", null, p.selected.map((item, i) => el("tr", null, [
      el("td", { text: String(i + 1) }),
      el("td", { text: item.question.id }),
      el("td", { text: formatPercent(item.predicted) }),
      el("td", { text: item.confidence }),
      el("td", { text: formatSec(item.timeSec) })
    ])));

    area.appendChild(el("div", { className: "table-wrap" }, [
      el("table", null, [
        el("thead", null, [el("tr", null, [
          el("th", { text: "順" }),
          el("th", { text: "ID" }),
          el("th", { text: "予測正答率" }),
          el("th", { text: "信頼度" }),
          el("th", { text: "補正後予想時間" })
        ])]),
        tbody
      ])
    ]));

    $("btn-start").hidden = false;
    $("btn-reshuffle").hidden = false;
  }

  // セッション

  function startSession(items, limitSec, mode) {
    state.session = {
      mode,
      limitSec,
      factorUsed: state.data.time_calibration.factor,
      plannedSec: items.reduce((sum, item) => sum + item.timeSec, 0),
      items,
      results: items.map(() => null),
      revealed: items.map(() => false),
      index: 0,
      startedAt: Date.now(),
      startedAtIso: new Date().toISOString(),
      pausedMs: 0,
      pauseStartedAt: null
    };
    $("session-mode").hidden = mode !== "retry";
    $("btn-pause").textContent = "一時停止";
    $("pause-overlay").hidden = true;
    const buffer = mode === "normal" ? L.CONFIG.BUFFER_SEC : 0;
    $("timer-planned").textContent = formatSec(state.session.plannedSec + buffer);
    showScreen("session");
    renderNav();
    renderQuestion();
    startTimer();
  }

  function startRetry() {
    const last = state.lastSession;
    if (!last) {
      return;
    }
    const factor = state.data.time_calibration.factor;
    const prior = L.computePriorMean(state.data.questions);
    const items = last.items
      .filter((item, i) => last.results[i].result === "incorrect")
      .map((item) => ({
        question: item.question,
        predicted: L.predictedAccuracy(item.question.user_stats, prior),
        timeSec: L.calibratedTime(item.question.estimated_time_sec, factor),
        confidence: L.confidenceLabel(item.question.user_stats.attempts)
      }));
    if (items.length === 0) {
      return;
    }
    startSession(L.shuffle(items, Math.random), null, "retry");
  }

  function elapsedMs(s, now) {
    const pausing = s.pauseStartedAt ? now - s.pauseStartedAt : 0;
    return now - s.startedAt - s.pausedMs - pausing;
  }

  function updateTimer() {
    const s = state.session;
    if (!s) {
      return;
    }
    const sec = Math.floor(elapsedMs(s, Date.now()) / 1000);
    $("timer-elapsed").textContent = formatSec(sec);
    const rem = $("timer-remaining");
    if (s.limitSec === null) {
      rem.textContent = "—";
      rem.classList.remove("over");
    } else {
      const left = s.limitSec - sec;
      rem.textContent = left >= 0 ? formatSec(left) : `+${formatSec(-left)}`;
      rem.classList.toggle("over", left < 0);
    }
  }

  function startTimer() {
    stopTimer();
    updateTimer();
    state.timerId = window.setInterval(updateTimer, 250);
  }

  function stopTimer() {
    if (state.timerId !== null) {
      window.clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function togglePause() {
    const s = state.session;
    if (!s) {
      return;
    }
    if (s.pauseStartedAt) {
      s.pausedMs += Date.now() - s.pauseStartedAt;
      s.pauseStartedAt = null;
      $("pause-overlay").hidden = true;
      $("btn-pause").textContent = "一時停止";
    } else {
      s.pauseStartedAt = Date.now();
      $("pause-overlay").hidden = false;
      $("btn-pause").textContent = "再開";
      $("btn-resume").focus();
    }
    updateTimer();
  }

  function renderNav() {
    const s = state.session;
    const nav = $("question-nav");
    clear(nav);
    s.items.forEach((item, i) => {
      const r = s.results[i];
      nav.appendChild(el("button", {
        type: "button",
        className: `nav-item${i === s.index ? " current" : ""}${r ? ` result-${r}` : ""}`,
        "aria-current": i === s.index ? "true" : null,
        title: r ? RESULT_LABELS[r] : "未採点",
        text: String(i + 1),
        onclick: () => goTo(i)
      }));
    });
  }

  function renderQuestion() {
    const s = state.session;
    const item = s.items[s.index];
    const q = item.question;
    const revealed = s.revealed[s.index];
    const r = s.results[s.index];

    $("question-number").textContent = `問題 ${s.index + 1} / ${s.items.length}`;
    $("question-meta").textContent = `ID: ${q.id}　予想 ${formatSec(item.timeSec)}　予測正答率 ${formatPercent(item.predicted)}`;
    renderMath($("question-text"), q.question);

    $("btn-reveal").hidden = revealed;
    $("answer-area").hidden = !revealed;
    if (revealed) {
      renderMath($("answer-text"), q.answer);
      renderMath($("explanation-text"), q.explanation);
    }

    document.querySelectorAll(".btn-grade").forEach((btn) => {
      const value = btn.dataset.result;
      btn.disabled = value !== "skipped" && !revealed;
      btn.classList.toggle("selected", r === value);
    });

    $("current-result").textContent = r ? `（記録: ${RESULT_LABELS[r]}）` : "（未採点）";
    $("btn-prev").disabled = s.index === 0;
    $("btn-next").disabled = s.index === s.items.length - 1;
    $("all-graded").hidden = !s.results.every(Boolean);
  }

  function goTo(index) {
    const s = state.session;
    if (!s || index < 0 || index >= s.items.length) {
      return;
    }
    s.index = index;
    renderNav();
    renderQuestion();
  }

  function reveal() {
    const s = state.session;
    if (!s || s.pauseStartedAt) {
      return;
    }
    s.revealed[s.index] = true;
    renderQuestion();
  }

  function findNextUngraded(from) {
    const s = state.session;
    const n = s.items.length;
    for (let k = 1; k <= n; k += 1) {
      const i = (from + k) % n;
      if (!s.results[i]) {
        return i;
      }
    }
    return -1;
  }

  function grade(result) {
    const s = state.session;
    if (!s || s.pauseStartedAt) {
      return;
    }
    if (result !== "skipped" && !s.revealed[s.index]) {
      return;
    }
    s.results[s.index] = result;
    const next = findNextUngraded(s.index);
    if (next !== -1) {
      s.index = next;
    }
    renderNav();
    renderQuestion();
  }

  function endSession() {
    const s = state.session;
    if (!s) {
      return;
    }
    const ungraded = s.results.filter((r) => !r).length;
    const message = ungraded > 0
      ? `未採点の問題が${ungraded}問あります。未回答として記録し、セッションを終了しますか？`
      : "セッションを終了しますか？";
    if (!window.confirm(message)) {
      return;
    }

    const now = Date.now();
    if (s.pauseStartedAt) {
      s.pausedMs += now - s.pauseStartedAt;
      s.pauseStartedAt = null;
    }
    stopTimer();

    const actualSec = Math.round(elapsedMs(s, now) / 1000);
    const pausedSec = Math.round(s.pausedMs / 1000);
    const results = s.items.map((item, i) => ({ id: item.question.id, result: s.results[i] || "skipped" }));
    const isNormal = s.mode === "normal";

    const summary = L.applySessionResult(state.data, {
      mode: s.mode,
      started_at: s.startedAtIso,
      ended_at: new Date(now).toISOString(),
      limit_sec: s.limitSec,
      factor_used: s.factorUsed,
      planned_sec: s.plannedSec,
      actual_sec: actualSec,
      paused_sec: pausedSec,
      results
    }, { updateStats: isNormal, updateCalibration: isNormal });

    state.lastSession = {
      mode: s.mode,
      items: s.items,
      results,
      summary,
      actualSec,
      pausedSec,
      plannedSec: s.plannedSec,
      limitSec: s.limitSec
    };
    state.session = null;
    $("pause-overlay").hidden = true;
    setDirty(true);
    renderResult();
    showScreen("result");
  }

  // 結果

  function statBox(kind, label, value) {
    return el("div", { className: `stat-box stat-${kind}` }, [
      el("span", { className: "stat-label", text: label }),
      el("span", { className: "stat-value", text: value })
    ]);
  }

  function renderResult() {
    const last = state.lastSession;
    const sm = last.summary;

    const note = $("result-mode-note");
    if (last.mode === "retry") {
      note.textContent = "再挑戦セッションのため、問題ごとの成績と時間補正には反映していません（セッション履歴には記録しました）。";
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    const stats = $("result-stats");
    clear(stats);
    stats.appendChild(statBox("correct", "正解", `${sm.correct}問`));
    stats.appendChild(statBox("incorrect", "不正解", `${sm.incorrect}問`));
    stats.appendChild(statBox("skipped", "未回答", `${sm.skipped}問`));
    stats.appendChild(statBox("accuracy", "正答率（未回答を除く）", formatPercent(sm.accuracy)));

    const buffer = last.mode === "normal" ? L.CONFIG.BUFFER_SEC : 0;
    const timeLines = [
      `実測時間 ${formatSec(last.actualSec)}${last.pausedSec > 0 ? `（一時停止 ${formatSec(last.pausedSec)} を除く）` : ""}`,
      `予定時間 ${formatSec(last.plannedSec + buffer)}${last.limitSec !== null ? `／必要時間 ${formatSec(last.limitSec)}` : ""}`
    ];
    if (sm.calibrationApplied) {
      timeLines.push(`時間補正係数 ${sm.oldFactor.toFixed(2)} → ${sm.newFactor.toFixed(2)}`);
    }
    if (sm.calibrationNote) {
      timeLines.push(sm.calibrationNote);
    }
    const timeArea = $("result-time");
    clear(timeArea);
    timeLines.forEach((t) => timeArea.appendChild(el("p", { text: t })));

    const tbody = $("result-table-body");
    clear(tbody);
    last.items.forEach((item, i) => {
      const r = last.results[i].result;
      const us = item.question.user_stats;
      tbody.appendChild(el("tr", null, [
        el("td", { text: String(i + 1) }),
        el("td", { text: item.question.id }),
        el("td", { className: `result-label-${r}`, text: RESULT_LABELS[r] }),
        el("td", { text: `${us.correct_count} / ${us.attempts}` }),
        el("td", { text: formatPercent(us.predicted_accuracy) })
      ]));
    });

    $("btn-retry").hidden = sm.incorrect === 0;
  }

  function downloadJson() {
    if (!state.data) {
      return;
    }
    const text = L.serialize(state.data);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.fileName || "questions.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDirty(false);
  }

  // イベント

  function onKeyDown(e) {
    const s = state.session;
    if (!s || $("screen-session").hidden) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    const tag = e.target && e.target.tagName ? e.target.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return;
    }
    if (tag === "BUTTON" && (e.key === " " || e.key === "Enter")) {
      return;
    }
    if (s.pauseStartedAt) {
      if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        togglePause();
      }
      return;
    }
    switch (e.key) {
      case " ":
      case "Enter":
        if (!s.revealed[s.index]) {
          e.preventDefault();
          reveal();
        }
        break;
      case "1":
        grade("correct");
        break;
      case "2":
        grade("incorrect");
        break;
      case "3":
        grade("skipped");
        break;
      case "ArrowLeft":
        goTo(s.index - 1);
        break;
      case "ArrowRight":
        goTo(s.index + 1);
        break;
      case "p":
      case "P":
        e.preventDefault();
        togglePause();
        break;
      default:
        break;
    }
  }

  function bindEvents() {
    const fileInput = $("file-input");
    fileInput.addEventListener("change", () => {
      handleFile(fileInput.files[0]);
      fileInput.value = "";
    });

    const drop = $("drop-zone");
    drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("dragover");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("dragover");
      if (e.dataTransfer && e.dataTransfer.files.length > 0) {
        handleFile(e.dataTransfer.files[0]);
      }
    });

    $("btn-sample").addEventListener("click", loadSample);

    $("setup-form").addEventListener("submit", (e) => {
      e.preventDefault();
      makePlan();
    });
    $("btn-reshuffle").addEventListener("click", makePlan);
    $("btn-start").addEventListener("click", () => {
      if (state.plan && state.plan.status === "ok") {
        startSession(state.plan.selected, state.limitSec, "normal");
      }
    });
    $("btn-download-setup").addEventListener("click", downloadJson);

    const changeFile = () => {
      if (!confirmDiscard()) {
        return;
      }
      setDirty(false);
      state.fileName = null;
      state.data = null;
      updateFileBadge();
      showScreen("load");
    };
    $("btn-change-file").addEventListener("click", changeFile);
    $("btn-change-file-result").addEventListener("click", changeFile);

    $("btn-reveal").addEventListener("click", reveal);
    document.querySelectorAll(".btn-grade").forEach((btn) => {
      btn.addEventListener("click", () => grade(btn.dataset.result));
    });
    $("btn-prev").addEventListener("click", () => goTo(state.session.index - 1));
    $("btn-next").addEventListener("click", () => goTo(state.session.index + 1));
    $("btn-pause").addEventListener("click", togglePause);
    $("btn-resume").addEventListener("click", togglePause);
    $("btn-end").addEventListener("click", endSession);
    $("btn-end-inline").addEventListener("click", endSession);

    $("btn-download").addEventListener("click", downloadJson);
    $("btn-retry").addEventListener("click", startRetry);
    $("btn-new-session").addEventListener("click", () => {
      renderSetup();
      showScreen("setup");
    });

    document.addEventListener("keydown", onKeyDown);

    window.addEventListener("beforeunload", (e) => {
      if (state.dirty || state.session) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  bindEvents();
  showScreen("load");
})();
