const stageInfo = {
  "1": { name: "Deep", className: "deep" },
  "2": { name: "Light", className: "light" },
  "3": { name: "REM", className: "rem" },
  "4": { name: "Awake", className: "awake" },
};

const activityInfo = {
  "0": "No wear",
  "1": "Rest",
  "2": "Inactive",
  "3": "Low activity",
  "4": "Medium activity",
  "5": "High activity",
};

const hiddenSeries = new Set();
const byId = (id) => document.getElementById(id);
const dateInput = (date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};
const parseDateInput = (value) => new Date(`${value}T00:00:00`);
const shiftDate = (value, days) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

function setLoading(form, loading) {
  form.classList.toggle("is-loading", loading);
  form.querySelectorAll("button, select, input").forEach((control) => {
    control.disabled = loading;
  });
}

function setError(message) {
  byId("error-message").textContent = message;
  byId("error-notice").hidden = false;
}

function clearError() {
  byId("error-notice").hidden = true;
  byId("error-message").textContent = "";
}

async function requestJson(path) {
  const response = await fetch(path);
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The app returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(payload.detail || `The request failed (${response.status}).`);
  }
  return payload;
}

async function refreshStatus() {
  const status = await requestJson("/api/status");
  const connected = status.oura_connected;
  byId("connection-label").textContent = connected
    ? "Oura connected"
    : status.oura_configured
      ? "Not connected"
      : "Setup needed";
  byId("connection-dot").classList.toggle("connected", connected);
  byId("connection-dot").classList.toggle("error", !status.oura_configured);
  byId("connect-link").hidden = !status.oura_configured;
  byId("connect-link").textContent = connected ? "Reconnect Oura" : "Connect Oura";
  return status;
}

function groupSleepByDay(sleeps) {
  const grouped = new Map();
  for (const sleep of sleeps) {
    if (["deleted", "rest"].includes(sleep.type)) continue;
    const day = sleep.day ?? sleep.bedtime_end?.slice(0, 10) ?? sleep.bedtime_start?.slice(0, 10);
    if (!day) continue;
    if (!grouped.has(day)) grouped.set(day, { day, periods: [] });
    grouped.get(day).periods.push(sleep);
  }

  return [...grouped.values()];
}

function displayDate(value, options = { month: "short", day: "numeric" }) {
  if (!value) return "Unknown date";
  const parsed = parseDateInput(value.slice(0, 10));
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, options).format(parsed);
}

function createTimeGrid() {
  const grid = document.createElement("div");
  grid.className = "timeline-grid";
  for (let index = 0; index < 4; index += 1) {
    grid.append(document.createElement("span"));
  }
  return grid;
}

function formatClockTime(minutes) {
  const totalMinutes = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hour24 = Math.floor(totalMinutes / 60);
  const hour12 = hour24 % 12 || 12;
  const minute = String(totalMinutes % 60).padStart(2, "0");
  return `${hour12}:${minute} ${hour24 < 12 ? "AM" : "PM"}`;
}

function formatTimelineTime(minutesFromAxisStart, axisStartOffset) {
  return formatClockTime(axisStartOffset + minutesFromAxisStart);
}

function getActivityIntervals(record, axisDay, axisStartOffset) {
  const intervals = [];
  const classes = record?.class_5_min;
  if (typeof classes !== "string" || !classes.length || !record.day) return intervals;

  const [axisYear, axisMonth, axisDate] = axisDay.split("-").map(Number);
  const [recordYear, recordMonth, recordDate] = record.day.split("-").map(Number);
  const axisMidnight = Date.UTC(axisYear, axisMonth - 1, axisDate);
  const recordStart = (
    Date.UTC(recordYear, recordMonth - 1, recordDate) - axisMidnight
  ) / 60_000 + 4 * 60 - axisStartOffset;
  const intervalLength = 1440 / classes.length;

  let runStart = 0;
  while (runStart < classes.length) {
    const code = classes[runStart];
    let runEnd = runStart + 1;
    while (runEnd < classes.length && classes[runEnd] === code) runEnd += 1;

    if (activityInfo[code]) {
      const start = Math.max(0, recordStart + runStart * intervalLength);
      const end = Math.min(1440, recordStart + runEnd * intervalLength);
      if (end > start) intervals.push({ start, end, activityCode: code });
    }
    runStart = runEnd;
  }
  return intervals;
}

function getSleepMidpointMinutes(day, sleep) {
  const bedtime = new Date(sleep.bedtime_start);
  const bedEnd = new Date(sleep.bedtime_end);
  if (Number.isNaN(bedtime.getTime()) || Number.isNaN(bedEnd.getTime()) || bedEnd <= bedtime) {
    return null;
  }

  const [year, month, dayOfMonth] = day.day.split("-").map(Number);
  const [startDate, startTime] = sleep.bedtime_start.split("T");
  if (!startDate || !startTime) return null;
  const [startYear, startMonth, startDay] = startDate.split("-").map(Number);
  const [startHour, startMinute, startSecond = "0"] = startTime.split(":");
  const axisMidnight = Date.UTC(year, month - 1, dayOfMonth);
  const periodStart = Date.UTC(
    startYear,
    startMonth - 1,
    startDay,
    Number(startHour),
    Number(startMinute),
    Number.parseInt(startSecond, 10),
  );
  const startOffset = (periodStart - axisMidnight) / 60_000;
  const durationMinutes = (bedEnd - bedtime) / 60_000;
  return ((startOffset + durationMinutes / 2) % 1440 + 1440) % 1440;
}

function findCircularMedian(values) {
  const candidates = values
    .map((value) => ((Math.round(value) % 1440) + 1440) % 1440)
    .sort((left, right) => left - right);
  if (!candidates.length) return null;

  let bestCandidate = candidates[0];
  let smallestDistance = Infinity;
  for (const candidate of candidates) {
    const totalDistance = candidates.reduce((total, value) => {
      const distance = Math.abs(value - candidate);
      return total + Math.min(distance, 1440 - distance);
    }, 0);
    if (totalDistance < smallestDistance) {
      bestCandidate = candidate;
      smallestDistance = totalDistance;
    }
  }
  return bestCandidate;
}

function getMedianSleepCenter(sleepDays) {
  const nightlyMidpoints = [];
  for (const day of sleepDays) {
    const longSleeps = day.periods.filter((sleep) => sleep.type === "long_sleep");
    const periods = longSleeps.length ? longSleeps : day.periods;
    const midpoints = periods
      .map((sleep) => getSleepMidpointMinutes(day, sleep))
      .filter(Number.isFinite);
    const nightlyMidpoint = findCircularMedian(midpoints);
    if (nightlyMidpoint !== null) nightlyMidpoints.push(nightlyMidpoint);
  }
  return findCircularMedian(nightlyMidpoints) ?? 6 * 60;
}

function getSleepIntervals(day, axisStartOffset) {
  const intervals = [];
  for (const sleep of day.periods) {
    const bedtime = new Date(sleep.bedtime_start);
    const bedEnd = new Date(sleep.bedtime_end);
    const stages = sleep.sleep_phase_30_sec || sleep.sleep_phase_5_min || sleep.app_sleep_phase_5_min;
    if (!stages || Number.isNaN(bedtime.getTime()) || Number.isNaN(bedEnd.getTime())) continue;

    const durationMinutes = Math.max(0, (bedEnd - bedtime) / 60_000);
    if (!durationMinutes) continue;
    const [year, month, dayOfMonth] = day.day.split("-").map(Number);
    const [startDate, startTime] = sleep.bedtime_start.split("T");
    const [startYear, startMonth, startDay] = startDate.split("-").map(Number);
    const [startHour, startMinute, startSecond = "0"] = startTime.split(":");
    const axisStart = Date.UTC(year, month - 1, dayOfMonth) + axisStartOffset * 60_000;
    const periodStart = Date.UTC(
      startYear,
      startMonth - 1,
      startDay,
      Number(startHour),
      Number(startMinute),
      Number.parseInt(startSecond, 10),
    );
    const startOffset = (periodStart - axisStart) / 60_000;
    let runStart = 0;
    while (runStart < stages.length) {
      const code = stages[runStart];
      let runEnd = runStart + 1;
      while (runEnd < stages.length && stages[runEnd] === code) runEnd += 1;
      const stage = stageInfo[code];
      if (stage) {
        const left = Math.max(0, startOffset + durationMinutes * runStart / stages.length);
        const right = Math.min(1440, startOffset + durationMinutes * runEnd / stages.length);
        if (right > left) intervals.push({ start: left, end: right, stageCode: code });
      }
      runStart = runEnd;
    }
  }
  return intervals.sort((a, b) => a.start - b.start);
}

function combineTimelineIntervals(day, axisStartOffset) {
  const sleepIntervals = getSleepIntervals(day, axisStartOffset);
  const activityIntervals = [
    day.previousActivity,
    day.activity,
    day.nextActivity,
  ].flatMap((record) => getActivityIntervals(record, day.day, axisStartOffset));
  const boundaries = [...new Set([
    0,
    1440,
    ...sleepIntervals.flatMap((interval) => [interval.start, interval.end]),
    ...activityIntervals.flatMap((interval) => [interval.start, interval.end]),
  ])].sort((a, b) => a - b);
  const combined = [];
  let sleepIndex = 0;
  let activityIndex = 0;

  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end <= start) continue;
    while (sleepIndex < sleepIntervals.length && sleepIntervals[sleepIndex].end <= start) {
      sleepIndex += 1;
    }
    while (
      activityIndex < activityIntervals.length
      && activityIntervals[activityIndex].end <= start
    ) {
      activityIndex += 1;
    }

    const sleep = sleepIntervals[sleepIndex];
    const activity = activityIntervals[activityIndex];
    const activeSleep = sleep?.start <= start && sleep.end >= end ? sleep : null;
    const activeActivity = activity?.start <= start && activity.end >= end ? activity : null;
    let className = "";
    let label = "";
    let sleepStage = "";
    let activityCode = "";
    let activityLabel = "";

    if (activeSleep && ["1", "2", "3"].includes(activeSleep.stageCode)) {
      const stage = stageInfo[activeSleep.stageCode];
      className = stage.className;
      label = stage.name;
      sleepStage = stage.className;
    } else if (activeSleep?.stageCode === "4") {
      sleepStage = "awake";
      if (activeActivity && Number(activeActivity.activityCode) >= 2) {
        className = `awake-tinted activity-${activeActivity.activityCode}`;
        label = `Awake · ${activityInfo[activeActivity.activityCode]}`;
        activityCode = activeActivity.activityCode;
        activityLabel = activityInfo[activityCode];
      } else {
        className = "awake";
        label = "Awake";
      }
    } else if (activeActivity) {
      className = `activity-${activeActivity.activityCode}`;
      label = activityInfo[activeActivity.activityCode];
      activityCode = activeActivity.activityCode;
      activityLabel = label;
    }

    if (!className) continue;
    const previous = combined[combined.length - 1];
    if (
      previous?.className === className
      && previous.sleepStage === sleepStage
      && previous.activityCode === activityCode
      && previous.end === start
    ) {
      previous.end = end;
    } else {
      combined.push({ start, end, className, label, sleepStage, activityCode, activityLabel });
    }
  }
  return combined;
}

function updateTimelineSegment(segment, day) {
  const sleepStage = segment.dataset.sleepStage;
  const activityCode = segment.dataset.activityCode;
  const activityVisible = activityCode !== "" && !hiddenSeries.has(`activity-${activityCode}`);
  const activityLabel = segment.dataset.activityLabel;
  let className = "";
  let label = "";
  let visible = true;

  if (["deep", "light", "rem"].includes(sleepStage)) {
    visible = !hiddenSeries.has(sleepStage);
    className = sleepStage;
    label = sleepStage === "rem" ? "REM" : sleepStage === "deep" ? "Deep" : "Light";
  } else if (sleepStage === "awake") {
    const awakeVisible = !hiddenSeries.has("awake");
    if (awakeVisible && activityVisible && Number(activityCode) >= 2) {
      className = `awake-tinted activity-${activityCode}`;
      label = `Awake · ${activityLabel}`;
    } else if (awakeVisible) {
      className = "awake";
      label = "Awake";
    } else if (activityVisible) {
      className = `activity-${activityCode}`;
      label = activityLabel;
    } else {
      visible = false;
    }
  } else if (activityCode !== "") {
    visible = activityVisible;
    className = `activity-${activityCode}`;
    label = activityLabel;
  }

  segment.hidden = !visible;
  segment.className = `timeline-segment ${className}`;
  segment.title = `${label} · ${displayDate(day.day)} · ${formatTimelineTime(
    Number(segment.dataset.start),
    Number(segment.dataset.axisStart),
  )}–${formatTimelineTime(
    Number(segment.dataset.end),
    Number(segment.dataset.axisStart),
  )}`;
}

function updateSeriesVisibility() {
  document.querySelectorAll(".series-toggle[data-series]").forEach((button) => {
    const visible = !hiddenSeries.has(button.dataset.series);
    const label = button.dataset.seriesLabel;
    button.setAttribute("aria-pressed", String(visible));
    button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${label}`);
    button.title = `${visible ? "Hide" : "Show"} ${label}`;
    button.classList.toggle("is-off", !visible);
  });

  const container = byId("hypnogram");
  container.querySelectorAll(".timeline-segment").forEach((segment) => {
    updateTimelineSegment(segment, { day: segment.dataset.day });
  });
  container.querySelectorAll("[data-score-series]").forEach((element) => {
    element.style.visibility = hiddenSeries.has(element.dataset.scoreSeries) ? "hidden" : "visible";
  });
}

function toggleSeries(event) {
  const button = event.target.closest("button[data-series]");
  if (!button) return;
  const { series } = button.dataset;
  if (hiddenSeries.has(series)) hiddenSeries.delete(series);
  else hiddenSeries.add(series);
  updateSeriesVisibility();
}

function renderTimelineSegments(graph, day, axisStartOffset) {
  for (const interval of combineTimelineIntervals(day, axisStartOffset)) {
    const segment = document.createElement("span");
    segment.className = `timeline-segment ${interval.className}`;
    segment.style.left = `${interval.start / 1440 * 100}%`;
    segment.style.width = `${(interval.end - interval.start) / 1440 * 100}%`;
    segment.dataset.day = day.day;
    segment.dataset.start = String(interval.start);
    segment.dataset.end = String(interval.end);
    segment.dataset.axisStart = String(axisStartOffset);
    segment.dataset.sleepStage = interval.sleepStage;
    segment.dataset.activityCode = interval.activityCode;
    segment.dataset.activityLabel = interval.activityLabel;
    graph.append(segment);
  }
}

function buildTimeline(startDate, endDate, sleepDays, activityRecords, readinessRecords, sleepScoreRecords) {
  const container = byId("hypnogram");
  container.replaceChildren();
  const hasData = [
    sleepDays,
    activityRecords,
    readinessRecords,
    sleepScoreRecords,
  ].some((records) => records.length > 0);
  if (!hasData) {
    byId("hypnogram-count").textContent = "No data";
    byId("sleep-empty").hidden = false;
    container.hidden = true;
    return;
  }

  const sleepByDay = new Map(sleepDays.map((day) => [day.day, day]));
  const activityByDay = new Map(activityRecords.map((record) => [record.day, record]));
  const readinessByDay = new Map(readinessRecords.map((record) => [record.day, record]));
  const sleepScoresByDay = new Map(sleepScoreRecords.map((record) => [record.day, record]));
  const axisStartOffset = getMedianSleepCenter(sleepDays) - 720;
  const days = [];
  for (let day = startDate; day <= endDate; day = shiftDate(day, 1)) {
    days.push({
      day,
      periods: sleepByDay.get(day)?.periods ?? [],
      activity: activityByDay.get(day),
      previousActivity: activityByDay.get(shiftDate(day, -1)),
      nextActivity: activityByDay.get(shiftDate(day, 1)),
      readinessScore: readinessByDay.get(day)?.score,
      sleepScore: sleepScoresByDay.get(day)?.score,
      activityScore: activityByDay.get(day)?.score,
    });
  }

  byId("hypnogram-count").textContent = `${days.length} ${days.length === 1 ? "day" : "days"}`;
  byId("sleep-empty").hidden = days.length > 0;
  container.hidden = days.length === 0;
  if (!days.length) return;

  const hourLabels = Array.from({ length: 5 }, (_, index) =>
    formatClockTime(axisStartOffset + index * 360),
  );
  const headings = ["DAY", "READINESS", "SLEEP", "ACTIVITY", "TIME"];
  const header = document.createElement("div");
  header.className = "timeline-header";
  const scoreSeries = ["", "readiness-score", "sleep-score", "activity-score", ""];
  headings.forEach((text, index) => {
    const heading = document.createElement("span");
    heading.className = "timeline-heading";
    heading.textContent = text;
    if (scoreSeries[index]) heading.dataset.scoreSeries = scoreSeries[index];
    header.append(heading);
  });
  container.append(header);

  for (const day of days) {
    const row = document.createElement("div");
    row.className = "timeline-row";
    const dateLabel = document.createElement("div");
    dateLabel.className = "hypno-date";
    dateLabel.textContent = displayDate(day.day);

    const scoreCells = [
      ["readiness-score", "Readiness", day.readinessScore],
      ["sleep-score", "Sleep", day.sleepScore],
      ["activity-score", "Activity", day.activityScore],
    ].map(([series, label, score]) => {
      const cell = document.createElement("div");
      cell.className = "timeline-score";
      cell.dataset.scoreSeries = series;
      cell.textContent = Number.isFinite(score) ? String(score) : "—";
      cell.title = `${label} score · ${displayDate(day.day)}`;
      return cell;
    });

    const graph = document.createElement("div");
    graph.className = "timeline-track";
    graph.append(createTimeGrid());
    renderTimelineSegments(graph, day, axisStartOffset);
    row.append(dateLabel, ...scoreCells, graph);
    container.append(row);
  }

  const axis = document.createElement("div");
  axis.className = "hypno-axis";
  for (let index = 0; index < 4; index += 1) {
    const spacer = document.createElement("span");
    spacer.className = "hypno-axis-spacer";
    axis.append(spacer);
  }
  const labels = document.createElement("div");
  labels.className = "axis-labels";
  hourLabels.forEach((label) => {
    const tick = document.createElement("span");
    tick.textContent = label;
    labels.append(tick);
  });
  axis.append(labels);
  container.append(axis);
  updateSeriesVisibility();
}

async function loadDashboardRange(startDate, endDate) {
  const form = byId("range-form");
  setLoading(form, true);
  clearError();
  byId("hypnogram-count").textContent = "Loading data…";
  try {
    const activityStartDate = shiftDate(startDate, -1);
    const activityEndDate = shiftDate(endDate, 1);
    const requests = [
      ["sleep", startDate, endDate],
      ["daily_activity", activityStartDate, activityEndDate],
      ["daily_readiness", startDate, endDate],
      ["daily_sleep", startDate, endDate],
    ].map(([collection, rangeStart, rangeEnd]) => {
      const query = new URLSearchParams({ start_date: rangeStart, end_date: rangeEnd });
      return requestJson(`/api/data/${collection}?${query}`);
    });
    const [sleepPayload, activityPayload, readinessPayload, dailySleepPayload] =
      await Promise.all(requests);
    for (const [label, payload] of [
      ["sleep", sleepPayload],
      ["activity", activityPayload],
      ["readiness", readinessPayload],
      ["daily sleep", dailySleepPayload],
    ]) {
      if (!Array.isArray(payload.data)) {
        throw new Error(`The ${label} data response has an unexpected format.`);
      }
    }

    const days = groupSleepByDay(sleepPayload.data);
    buildTimeline(
      startDate,
      endDate,
      days,
      activityPayload.data,
      readinessPayload.data,
      dailySleepPayload.data,
    );
    await refreshStatus();
  } catch (error) {
    byId("hypnogram-count").textContent = "Could not load";
    setError(error.message);
  } finally {
    setLoading(form, false);
  }
}

function applyPreset(days) {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  byId("start-date").value = dateInput(start);
  byId("end-date").value = dateInput(end);
  document.querySelectorAll(".preset-button").forEach((button) => {
    button.classList.toggle("active", Number(button.dataset.days) === days);
  });
  loadDashboardRange(byId("start-date").value, byId("end-date").value);
}

async function initialize() {
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 29);
  byId("start-date").value = dateInput(start);
  byId("end-date").value = dateInput(today);

  document.querySelectorAll(".preset-button").forEach((button) => {
    button.addEventListener("click", () => applyPreset(Number(button.dataset.days)));
  });
  byId("range-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const startDate = byId("start-date").value;
    const endDate = byId("end-date").value;
    if (startDate > endDate) {
      setError("Invalid date range.");
      return;
    }
    document.querySelectorAll(".preset-button").forEach((button) => button.classList.remove("active"));
    loadDashboardRange(startDate, endDate);
  });
  byId("dismiss-error").addEventListener("click", clearError);
  byId("timeline-legend").addEventListener("click", toggleSeries);
  byId("hypnogram").addEventListener("click", toggleSeries);

  try {
    const status = await refreshStatus();
    if (status.oura_connected) {
      byId("hypnogram-count").textContent = "No data";
    } else {
      byId("hypnogram-count").textContent = "Not connected";
    }
  } catch (error) {
    byId("connection-label").textContent = "App unavailable";
    byId("connection-dot").classList.add("error");
    setError(error.message);
  }
}

initialize();
