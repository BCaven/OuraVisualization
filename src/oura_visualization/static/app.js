import { createSpiral } from "./spiral.js";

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
let spiralView = null;
let browserSessionId = null;
let mergeCutoffPercent = 5;
const defaultRangeDays = 90;
const byId = (id) => document.getElementById(id);
const sessionStorageKey = "oura-visualization-session";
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

function saveSessionId(sessionId) {
  browserSessionId = sessionId;
  try {
    sessionStorage.setItem(sessionStorageKey, sessionId);
  } catch {
    // The OAuth callback fragment restores this ID when browser storage is unavailable.
  }
}

function createSessionId() {
  if (!window.crypto?.getRandomValues) return null;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const value = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function getSessionId() {
  if (browserSessionId) return browserSessionId;

  const callbackSessionId = new URLSearchParams(window.location.hash.slice(1)).get("session_id");
  if (callbackSessionId) {
    saveSessionId(callbackSessionId);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return browserSessionId;
  }

  try {
    browserSessionId = sessionStorage.getItem(sessionStorageKey);
  } catch {
    browserSessionId = null;
  }
  if (!browserSessionId) {
    const newSessionId = createSessionId();
    if (newSessionId) saveSessionId(newSessionId);
  }
  return browserSessionId;
}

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

async function requestJson(path, options = {}) {
  const sessionId = getSessionId();
  const response = await fetch(path, {
    ...options,
    headers: {
      ...options.headers,
      ...(sessionId ? { "X-Session-ID": sessionId } : {}),
    },
  });
  const assignedSessionId = response.headers.get("X-Session-ID");
  if (assignedSessionId) saveSessionId(assignedSessionId);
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

function formatActivityName(value) {
  return value
    .trim()
    .replace(/[_-]+/g, " ")
    .split(/\s+/)
    .map((word) => word ? `${word[0].toUpperCase()}${word.slice(1)}` : "")
    .join(" ");
}

function getWorkoutIntervals(workouts, axisDay, axisStartOffset) {
  const [axisYear, axisMonth, axisDate] = axisDay.split("-").map(Number);
  const axisMidnight = Date.UTC(axisYear, axisMonth - 1, axisDate);
  const localStartPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?/;

  return workouts.flatMap((workout) => {
    const startDateTime = workout.start_datetime;
    const endDateTime = workout.end_datetime;
    if (typeof startDateTime !== "string" || typeof endDateTime !== "string") return [];

    const startMatch = localStartPattern.exec(startDateTime);
    const startTimestamp = Date.parse(startDateTime);
    const endTimestamp = Date.parse(endDateTime);
    if (
      !startMatch
      || !Number.isFinite(startTimestamp)
      || !Number.isFinite(endTimestamp)
      || endTimestamp <= startTimestamp
    ) {
      return [];
    }

    const label = typeof workout.label === "string" ? workout.label.trim() : "";
    const activity = typeof workout.activity === "string" ? workout.activity.trim() : "";
    const name = label || formatActivityName(activity);
    if (!name) return [];

    const [, year, month, day, hour, minute, second = "0"] = startMatch;
    const localStart = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
    const startOffset = (localStart - axisMidnight) / 60_000 - axisStartOffset;
    const durationMinutes = (endTimestamp - startTimestamp) / 60_000;
    const start = Math.max(0, startOffset);
    const end = Math.min(1440, startOffset + durationMinutes);
    return end > start ? [{ start, end, name }] : [];
  }).sort((left, right) => left.start - right.start);
}

function addWorkoutNames(intervals, workouts) {
  if (!workouts.length) return intervals;

  const boundaries = [...new Set([
    ...intervals.flatMap((interval) => [interval.start, interval.end]),
    ...workouts.flatMap((workout) => [workout.start, workout.end]),
  ])].sort((left, right) => left - right);
  const namedIntervals = [];
  let intervalIndex = 0;
  let previousSignature = "";

  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    while (intervalIndex < intervals.length && intervals[intervalIndex].end <= start) {
      intervalIndex += 1;
    }
    const interval = intervals[intervalIndex];
    if (!interval || interval.start > start || interval.end < end) continue;

    const activityName = [...new Set(
      workouts
        .filter((workout) => workout.start <= start && workout.end >= end)
        .map((workout) => workout.name),
    )].join(", ");
    const signature = JSON.stringify([
      interval.className,
      interval.label,
      interval.sleepStage,
      interval.activityCode,
      activityName,
    ]);
    const previous = namedIntervals[namedIntervals.length - 1];
    if (previous && signature === previousSignature && previous.end === start) {
      previous.end = end;
    } else {
      namedIntervals.push({ ...interval, start, end, activityName });
      previousSignature = signature;
    }
  }
  return namedIntervals;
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

function getSleepIntervals(axisDay, axisStartOffset, sleepPeriods) {
  const intervals = [];
  const [year, month, dayOfMonth] = axisDay.split("-").map(Number);
  const axisMidnight = Date.UTC(year, month - 1, dayOfMonth);
  for (const sleep of sleepPeriods) {
    const bedtime = new Date(sleep.bedtime_start);
    const bedEnd = new Date(sleep.bedtime_end);
    const stages = sleep.sleep_phase_30_sec || sleep.sleep_phase_5_min || sleep.app_sleep_phase_5_min;
    if (!stages || Number.isNaN(bedtime.getTime()) || Number.isNaN(bedEnd.getTime())) continue;

    const durationMinutes = Math.max(0, (bedEnd - bedtime) / 60_000);
    if (!durationMinutes) continue;
    const [startDate, startTime] = sleep.bedtime_start.split("T");
    if (!startDate || !startTime) continue;
    const [startYear, startMonth, startDay] = startDate.split("-").map(Number);
    const [startHour, startMinute, startSecond = "0"] = startTime.split(":");
    const periodStart = Date.UTC(
      startYear,
      startMonth - 1,
      startDay,
      Number(startHour),
      Number(startMinute),
      Number.parseInt(startSecond, 10),
    );
    const startOffset = (periodStart - axisMidnight) / 60_000 - axisStartOffset;
    let runStart = 0;
    while (runStart < stages.length) {
      const code = String(stages[runStart]);
      let runEnd = runStart + 1;
      while (runEnd < stages.length && String(stages[runEnd]) === code) runEnd += 1;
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

function combineTimelineIntervals(day, axisStartOffset, sleepPeriods) {
  const sleepIntervals = getSleepIntervals(day.day, axisStartOffset, sleepPeriods);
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

function updateSeriesVisibility() {
  document.querySelectorAll(".series-toggle[data-series]").forEach((button) => {
    const visible = !hiddenSeries.has(button.dataset.series);
    const label = button.dataset.seriesLabel;
    button.setAttribute("aria-pressed", String(visible));
    button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${label}`);
    button.title = `${visible ? "Hide" : "Show"} ${label}`;
    button.classList.toggle("is-off", !visible);
  });

  spiralView?.updateVisibility(hiddenSeries);
}

function toggleSeries(event) {
  const button = event.target.closest("button[data-series]");
  if (!button) return;
  const { series } = button.dataset;
  if (hiddenSeries.has(series)) hiddenSeries.delete(series);
  else hiddenSeries.add(series);
  updateSeriesVisibility();
}

function fillTimelineGaps(intervals) {
  const complete = [];
  let cursor = 0;
  for (const interval of intervals) {
    if (interval.start > cursor) {
      complete.push({
        start: cursor,
        end: interval.start,
        label: "No data",
        sleepStage: "",
        activityCode: "",
      });
    }
    complete.push(interval);
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < 1440) {
    complete.push({
      start: cursor,
      end: 1440,
      label: "No data",
      sleepStage: "",
      activityCode: "",
    });
  }
  return complete;
}

async function buildTimeline(startDate, endDate, sleepDays, activityRecords, workoutRecords) {
  const container = byId("hypnogram");
  if (spiralView) {
    spiralView.dispose();
    spiralView = null;
  }
  byId("spiral-stage").replaceChildren();
  const hasData = sleepDays.length > 0
    || activityRecords.length > 0
    || workoutRecords.length > 0;
  if (!hasData) {
    byId("hypnogram-count").textContent = "No data";
    byId("sleep-empty").hidden = false;
    container.hidden = true;
    return;
  }

  const sleepPeriods = sleepDays.flatMap((day) => day.periods);
  const activityByDay = new Map(activityRecords.map((record) => [record.day, record]));
  const chartSleepDays = sleepDays.filter((day) => day.day >= startDate && day.day <= endDate);
  const sleepCenterMinutes = getMedianSleepCenter(chartSleepDays);
  const axisStartOffset = ((sleepCenterMinutes - 720) % 1440 + 1440) % 1440;
  const days = [];
  for (let day = startDate; day <= endDate; day = shiftDate(day, 1)) {
    days.push({
      day,
      activity: activityByDay.get(day),
      previousActivity: activityByDay.get(shiftDate(day, -1)),
      nextActivity: activityByDay.get(shiftDate(day, 1)),
    });
  }

  byId("hypnogram-count").textContent = `${days.length} ${days.length === 1 ? "day" : "days"}`;
  byId("sleep-empty").hidden = days.length > 0;
  container.hidden = days.length === 0;
  if (!days.length) return;

  const spiralDays = days.map((day) => {
    const intervals = fillTimelineGaps(
      combineTimelineIntervals(day, axisStartOffset, sleepPeriods),
    );
    const workouts = getWorkoutIntervals(workoutRecords, day.day, axisStartOffset);
    return {
      day: day.day,
      intervals: addWorkoutNames(intervals, workouts),
    };
  });
  const updateAggregationLabel = (daysPerGroup) => {
    const rangeLabel = `${days.length} ${days.length === 1 ? "day" : "days"}`;
    byId("hypnogram-count").textContent = daysPerGroup > 1
      ? `${rangeLabel} · ${daysPerGroup}-day avg`
      : rangeLabel;
  };
  spiralView = await createSpiral(
    byId("spiral-stage"),
    spiralDays,
    axisStartOffset,
    hiddenSeries,
    sleepCenterMinutes,
    updateAggregationLabel,
    mergeCutoffPercent / 100,
  );
  spiralView.setMergeCutoff(mergeCutoffPercent / 100);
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
      ["sleep", activityStartDate, activityEndDate],
      ["daily_activity", activityStartDate, activityEndDate],
      ["workout", activityStartDate, activityEndDate],
    ].map(([collection, rangeStart, rangeEnd]) => {
      const query = new URLSearchParams({ start_date: rangeStart, end_date: rangeEnd });
      return requestJson(`/api/data/${collection}?${query}`);
    });
    const [sleepPayload, activityPayload, workoutPayload] = await Promise.all(requests);
    for (const [label, payload] of [
      ["sleep", sleepPayload],
      ["activity", activityPayload],
      ["workout", workoutPayload],
    ]) {
      if (!Array.isArray(payload.data)) {
        throw new Error(`The ${label} data response has an unexpected format.`);
      }
    }

    const days = groupSleepByDay(sleepPayload.data);
    await buildTimeline(
      startDate,
      endDate,
      days,
      activityPayload.data,
      workoutPayload.data,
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
  start.setDate(start.getDate() - (defaultRangeDays - 1));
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
  byId("merge-cutoff").addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (!input.validity.valid) {
      input.reportValidity();
      input.value = String(mergeCutoffPercent);
      return;
    }
    mergeCutoffPercent = Number(input.value);
    spiralView?.setMergeCutoff(mergeCutoffPercent / 100);
  });
  byId("connect-link").addEventListener("click", async () => {
    const button = byId("connect-link");
    button.disabled = true;
    try {
      const payload = await requestJson("/api/oauth/authorize", { method: "POST" });
      if (typeof payload.authorization_url !== "string") {
        throw new Error("The app returned an invalid Oura authorization URL.");
      }
      window.location.assign(payload.authorization_url);
    } catch (error) {
      setError(error.message);
    } finally {
      button.disabled = false;
    }
  });
  byId("overlay-toggle").addEventListener("click", () => {
    const overlays = byId("viewer-overlays");
    const visible = overlays.hidden;
    overlays.hidden = !visible;
    const toggle = byId("overlay-toggle");
    toggle.textContent = visible ? "Hide controls" : "Show controls";
    toggle.setAttribute("aria-expanded", String(visible));
  });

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
