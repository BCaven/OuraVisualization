const TAU = Math.PI * 2;
const timeToAngle = (minutes) => Math.PI / 2 - minutes / 1440 * TAU;

const dateLabel = (value) => new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
}).format(new Date(`${value}T00:00:00`));

const clockLabel = (minutes) => {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hours = Math.floor(total / 60);
  return `${hours % 12 || 12}:${String(total % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
};

const categoryKey = (interval) => {
  if (interval.sleepStage) return `sleep:${interval.sleepStage}`;
  if (interval.activityCode !== "" && interval.activityCode != null) {
    return `activity:${interval.activityCode}`;
  }
  return "";
};

function averageIntervals(group) {
  const intervalIndexes = group.map(() => 0);
  const intervals = [];
  let previousSignature = "";
  let previousInterval = null;

  for (let minute = 0; minute < 1440; minute += 1) {
    const sampleMinute = minute + 0.5;
    const votes = new Map();
    const activityNameVotes = new Map();
    group.forEach((day, dayIndex) => {
      const dayIntervals = day.intervals;
      let intervalIndex = intervalIndexes[dayIndex];
      while (
        intervalIndex < dayIntervals.length
        && dayIntervals[intervalIndex].end <= sampleMinute
      ) {
        intervalIndex += 1;
      }
      intervalIndexes[dayIndex] = intervalIndex;
      const interval = dayIntervals[intervalIndex];
      if (!interval) return;
      if (interval.activityName) {
        const activityNameVote = activityNameVotes.get(interval.activityName) ?? {
          name: interval.activityName,
          count: 0,
        };
        activityNameVote.count += 1;
        activityNameVotes.set(interval.activityName, activityNameVote);
      }
      const key = categoryKey(interval);
      if (!key) return;

      let vote = votes.get(key);
      if (!vote) {
        vote = { key, count: 0, interval, activityVotes: new Map() };
        votes.set(key, vote);
      }
      vote.count += 1;
      if (interval.activityCode !== "") {
        const code = String(interval.activityCode);
        const activityVote = vote.activityVotes.get(code) ?? {
          code,
          count: 0,
          label: interval.activityLabel,
        };
        activityVote.count += 1;
        vote.activityVotes.set(code, activityVote);
      }
    });

    let winner = null;
    for (const vote of votes.values()) {
      if (
        !winner
        || vote.count > winner.count
        || (vote.count === winner.count
          && vote.key.startsWith("sleep:")
          && !winner.key.startsWith("sleep:"))
      ) {
        winner = vote;
      }
    }

    let interval;
    let key = "";
    if (winner) {
      key = winner.key;
      interval = { ...winner.interval };
      if (key === "sleep:awake" && winner.activityVotes.size) {
        let activityWinner = null;
        for (const vote of winner.activityVotes.values()) {
          if (!activityWinner || vote.count > activityWinner.count) activityWinner = vote;
        }
        interval.activityCode = activityWinner.code;
        interval.activityLabel = activityWinner.label;
        interval.label = Number(activityWinner.code) >= 2 && activityWinner.label
          ? `Awake · ${activityWinner.label}`
          : "Awake";
        interval.className = Number(activityWinner.code) >= 2
          ? `awake-tinted activity-${activityWinner.code}`
          : "awake";
      }
    } else {
      interval = {
        label: "No data",
        sleepStage: "",
        activityCode: "",
        activityLabel: "",
      };
    }

    let activityNameWinner = null;
    for (const vote of activityNameVotes.values()) {
      if (!activityNameWinner || vote.count > activityNameWinner.count) {
        activityNameWinner = vote;
      }
    }
    interval.activityName = activityNameWinner?.name ?? "";

    const signature = `${key}|${interval.activityCode}|${interval.label}|${interval.activityName}`;
    if (previousInterval && signature === previousSignature) {
      previousInterval.end = minute + 1;
    } else {
      previousInterval = { ...interval, start: minute, end: minute + 1 };
      intervals.push(previousInterval);
      previousSignature = signature;
    }
  }
  return intervals;
}

function aggregateDays(days, groupSize) {
  if (groupSize === 1) {
    return days.map((day) => ({ ...day, endDay: day.day, dayCount: 1 }));
  }
  const averaged = [];
  for (let start = 0; start < days.length; start += groupSize) {
    const group = days.slice(start, start + groupSize);
    averaged.push({
      day: group[0].day,
      endDay: group[group.length - 1].day,
      dayCount: group.length,
      intervals: averageIntervals(group),
    });
  }
  return averaged;
}

export async function createSpiral(
  stage,
  days,
  axisStartOffset,
  hiddenSeries,
  sleepCenterMinutes,
  onAggregationChange = () => {},
  initialMergeCutoff = 0.05,
) {
  if (!Number.isFinite(initialMergeCutoff) || initialMergeCutoff <= 0 || initialMergeCutoff > 1) {
    throw new RangeError("Merge cutoff must be greater than 0 and at most 1.");
  }
  const [THREE, { OrbitControls }] = await Promise.all([
    import("three"),
    import("three/addons/controls/OrbitControls.js"),
  ]);
  const theme = getComputedStyle(document.documentElement);
  const color = (name, fallback) => theme.getPropertyValue(name).trim() || fallback;
  const palette = {
    deep: color("--deep", "#304c73"),
    light: color("--light", "#5d94b7"),
    rem: color("--rem", "#66c5df"),
    awake: color("--awake", "#f1f2f4"),
    "activity-0": color("--activity-hatch", "#71787f"),
    "activity-1": color("--activity-rest", "#89949a"),
    "activity-2": color("--background", "#161a1d"),
    "activity-3": color("--activity-low", "#59456f"),
    "activity-4": color("--activity-medium", "#78648f"),
    "activity-5": color("--activity-high", "#9988ad"),
    noData: color("--background", "#161a1d"),
    neutral: color("--background", "#161a1d"),
  };
  const colors = Object.fromEntries(
    Object.entries(palette).map(([key, value]) => [key, new THREE.Color(value)]),
  );
  const activeHiddenSeries = new Set(hiddenSeries);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(color("--background", "#161a1d"));
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute(
    "aria-label",
    "Sleep and activity spiral.",
  );
  stage.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(color("--background", "#161a1d"));
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
  const radius = 4;
  const basePitch = Math.max(0.18, 8 / Math.max(days.length, 1));
  const frontAngle = timeToAngle(axisStartOffset + sleepCenterMinutes);
  camera.position.set(
    0.65 * Math.cos(frontAngle),
    0.25,
    0.65 * Math.sin(frontAngle),
  ).normalize().multiplyScalar(radius * 4);
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.enableZoom = false;

  const hatchColor = new THREE.Color(color("--background", "#161a1d"));
  const meshMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  meshMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.hatchColor = { value: hatchColor };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float hatch;\nattribute vec2 hatchUv;\nvarying float vHatch;\nvarying vec2 vHatchUv;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvHatch = hatch;\nvHatchUv = hatchUv;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 hatchColor;\nvarying float vHatch;\nvarying vec2 vHatchUv;",
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float hatchPhase = fract((vHatchUv.x + vHatchUv.y) * 5.0);
        float hatchDistance = min(hatchPhase, 1.0 - hatchPhase);
        float hatchLine = 1.0 - smoothstep(0.06, 0.12, hatchDistance);
        diffuseColor.rgb = mix(diffuseColor.rgb, hatchColor, hatchLine * vHatch);`,
      );
  };
  let surface = null;
  let hitInfo = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const tooltip = document.createElement("div");
  tooltip.className = "spiral-tooltip";
  tooltip.hidden = true;
  stage.append(tooltip);
  let mergeCutoff = initialMergeCutoff;
  let dayScale = 1;
  let wheelRemainder = 0;
  let visibleDays = aggregateDays(days, 1);

  const minimumDayScale = () => Math.min(1, mergeCutoff / Math.max(days.length, 1));
  const mergeGroupSize = () => {
    if (dayScale >= mergeCutoff) return 1;
    return Math.min(
      days.length,
      Math.max(2, Math.ceil(mergeCutoff / dayScale - 1e-10)),
    );
  };

  const fitCameraToVisibleGeometry = () => {
    const pitch = basePitch * (dayScale < mergeCutoff ? mergeCutoff : dayScale);
    const height = pitch * (visibleDays.length + 1);
    const target = new THREE.Vector3(0, pitch / 2, 0);
    const direction = camera.position.clone().sub(controls.target).normalize();
    camera.position.copy(direction.clone().add(target));
    camera.lookAt(target);

    const screenRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const screenUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const halfVerticalFov = THREE.MathUtils.degToRad(camera.fov) / 2;
    const halfHorizontalFov = Math.atan(
      Math.tan(halfVerticalFov) * camera.aspect,
    );
    const halfHeight = height / 2;
    const support = (vector) => (
      halfHeight * Math.abs(vector.y) + radius * Math.hypot(vector.x, vector.z)
    );
    const fitAxis = (axis, halfFov) => {
      const tangent = Math.tan(halfFov);
      return Math.max(...[-1, 1].map((sign) => {
        const extent = direction.clone().addScaledVector(axis, sign / tangent);
        return support(extent);
      }));
    };
    const distance = Math.max(
      fitAxis(screenUp, halfVerticalFov),
      fitAxis(screenRight, halfHorizontalFov),
      support(direction) + camera.near,
      camera.near * 2,
    ) * 1.03;
    const boundsRadius = Math.hypot(halfHeight, radius);
    const requiredFar = distance + boundsRadius * 1.1;
    if (requiredFar > camera.far) {
      camera.far = requiredFar;
      camera.updateProjectionMatrix();
    }
    camera.position.copy(direction.multiplyScalar(distance).add(target));
    controls.target.copy(target);
    camera.lookAt(target);
  };
  const frameVisibleDays = () => fitCameraToVisibleGeometry();

  const getVisibleColor = (interval) => {
    if (interval.label === "No data") return colors.noData;
    const activityKey = interval.activityCode === "" ? "" : `activity-${interval.activityCode}`;
    const activityVisible = activityKey && !activeHiddenSeries.has(activityKey);
    if (["deep", "light", "rem"].includes(interval.sleepStage)) {
      return activeHiddenSeries.has(interval.sleepStage) ? colors.neutral : colors[interval.sleepStage];
    }
    if (interval.sleepStage === "awake" && !activeHiddenSeries.has("awake")) {
      const awake = colors.awake.clone();
      if (activityVisible && Number(interval.activityCode) >= 2) {
        awake.lerp(colors[activityKey], 0.3);
      }
      return awake;
    }
    if (activityVisible) return colors[activityKey];
    return colors.neutral;
  };

  const rebuildCurve = () => {
    if (surface) {
      scene.remove(surface);
      surface.geometry.dispose();
    }
    const positions = [];
    const vertexColors = [];
    const hatchValues = [];
    const hatchUvs = [];
    const indices = [];
    hitInfo = [];
    const pitch = basePitch * (dayScale < mergeCutoff ? mergeCutoff : dayScale);
    const halfHeight = pitch * visibleDays.length / 2;
    const halfPitch = pitch / 2;
    visibleDays.forEach((day, dayIndex) => {
      for (const interval of day.intervals) {
        const segmentColor = getVisibleColor(interval);
        const hatchValue = interval.activityCode === "0"
          && !interval.sleepStage
          && !activeHiddenSeries.has("activity-0")
          ? 1
          : 0;
        const subdivisions = Math.max(1, Math.ceil((interval.end - interval.start) / 12));
        for (let step = 0; step < subdivisions; step += 1) {
          const start = interval.start + (interval.end - interval.start) * step / subdivisions;
          const end = interval.start + (interval.end - interval.start) * (step + 1) / subdivisions;
          const startAngle = timeToAngle(axisStartOffset + start);
          const endAngle = timeToAngle(axisStartOffset + end);
          const startY = (dayIndex + start / 1440 + 0.5) * pitch - halfHeight;
          const endY = (dayIndex + end / 1440 + 0.5) * pitch - halfHeight;
          const corners = [
            [startAngle, startY + halfPitch],
            [endAngle, endY + halfPitch],
            [endAngle, endY - halfPitch],
            [startAngle, startY - halfPitch],
          ];
          const firstVertex = positions.length / 3;
          for (const [angle, y] of corners) {
            positions.push(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
            vertexColors.push(segmentColor.r, segmentColor.g, segmentColor.b);
            hatchValues.push(hatchValue);
            hatchUvs.push(angle * radius, y);
          }
          indices.push(
            firstVertex, firstVertex + 1, firstVertex + 2,
            firstVertex, firstVertex + 2, firstVertex + 3,
          );
          hitInfo.push({
            day: day.day,
            endDay: day.endDay ?? day.day,
            dayCount: day.dayCount ?? 1,
            label: interval.label,
            activityName: interval.activityName,
            start,
            end,
          });
        }
      }
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(vertexColors, 3));
    geometry.setAttribute("hatch", new THREE.Float32BufferAttribute(hatchValues, 1));
    geometry.setAttribute("hatchUv", new THREE.Float32BufferAttribute(hatchUvs, 2));
    geometry.setIndex(indices);
    surface = new THREE.Mesh(geometry, meshMaterial);
    scene.add(surface);
    frameVisibleDays();
  };
  rebuildCurve();
  onAggregationChange(1);

  const onWheel = (event) => {
    event.preventDefault();
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * stage.clientHeight
        : event.deltaY;
    wheelRemainder += Math.sign(delta) * Math.min(Math.abs(delta), 60);
    if (Math.abs(wheelRemainder) < 60) return;
    const levelChange = Math.sign(wheelRemainder);
    wheelRemainder -= levelChange * 60;
    const nextScale = levelChange > 0 ? dayScale * 0.8 : dayScale / 0.8;
    const nextDayScale = Math.max(minimumDayScale(), Math.min(1, nextScale));
    if (nextDayScale === dayScale) return;
    dayScale = nextDayScale;
    const groupSize = mergeGroupSize();
    visibleDays = aggregateDays(days, groupSize);
    onAggregationChange(groupSize);
    rebuildCurve();
  };
  renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

  const showTooltipAtPointer = (event) => {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
    pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const intersection = raycaster.intersectObject(surface)[0];
    const info = intersection ? hitInfo[Math.floor((intersection.faceIndex ?? 0) / 2)] : null;
    if (!info) {
      tooltip.hidden = true;
      return;
    }
    const dateRange = info.dayCount > 1
      ? `${dateLabel(info.day)}–${dateLabel(info.endDay)} (${info.dayCount} days)`
      : dateLabel(info.day);
    const activityName = info.activityName ? ` · ${info.activityName}` : "";
    tooltip.textContent = `${info.label || "No data"}${activityName} · ${dateRange} · ${clockLabel(
      axisStartOffset + info.start,
    )}–${clockLabel(axisStartOffset + info.end)}`;
    tooltip.hidden = false;
    const left = Math.min(
      event.clientX - bounds.left + 12,
      bounds.width - tooltip.offsetWidth - 8,
    );
    const top = Math.min(
      event.clientY - bounds.top + 12,
      bounds.height - tooltip.offsetHeight - 8,
    );
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  };
  let latestPointerEvent = null;
  let hoverFrame = 0;
  const onPointerMove = (event) => {
    latestPointerEvent = event;
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (latestPointerEvent) showTooltipAtPointer(latestPointerEvent);
    });
  };
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  const onPointerLeave = () => {
    tooltip.hidden = true;
  };
  renderer.domElement.addEventListener("pointerleave", onPointerLeave);

  const resizeObserver = new ResizeObserver(() => {
    const { width, height: stageHeight } = stage.getBoundingClientRect();
    if (!width || !stageHeight) return;
    renderer.setSize(width, stageHeight, false);
    camera.aspect = width / stageHeight;
    camera.updateProjectionMatrix();
    frameVisibleDays();
  });
  resizeObserver.observe(stage);
  let animationFrame = 0;
  const animate = () => {
    animationFrame = requestAnimationFrame(animate);
    controls.update();
    fitCameraToVisibleGeometry();
    renderer.render(scene, camera);
  };
  animate();

  return {
    setMergeCutoff(nextCutoff) {
      if (!Number.isFinite(nextCutoff) || nextCutoff <= 0 || nextCutoff > 1) {
        throw new RangeError("Merge cutoff must be greater than 0 and at most 1.");
      }
      if (nextCutoff === mergeCutoff) return;
      mergeCutoff = nextCutoff;
      dayScale = Math.max(minimumDayScale(), dayScale);
      wheelRemainder = 0;
      const groupSize = mergeGroupSize();
      visibleDays = aggregateDays(days, groupSize);
      onAggregationChange(groupSize);
      rebuildCurve();
    },
    updateVisibility(nextHiddenSeries) {
      activeHiddenSeries.clear();
      nextHiddenSeries.forEach((series) => activeHiddenSeries.add(series));
      rebuildCurve();
    },
    dispose() {
      cancelAnimationFrame(animationFrame);
      if (hoverFrame) cancelAnimationFrame(hoverFrame);
      resizeObserver.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("wheel", onWheel);
      scene.traverse((object) => {
        object.geometry?.dispose();
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material?.dispose();
      });
      renderer.dispose();
      stage.replaceChildren();
    },
  };
}
