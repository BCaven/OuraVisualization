const TAU = Math.PI * 2;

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

export async function createSpiral(stage, days, axisStartOffset, hiddenSeries, sleepCenterMinutes) {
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
    "activity-2": color("--track-background", "#ffffff"),
    "activity-3": color("--activity-low", "#59456f"),
    "activity-4": color("--activity-medium", "#78648f"),
    "activity-5": color("--activity-high", "#9988ad"),
    neutral: color("--line", "#d7dcdf"),
  };
  const colors = Object.fromEntries(
    Object.entries(palette).map(([key, value]) => [key, new THREE.Color(value)]),
  );
  const activeHiddenSeries = new Set(hiddenSeries);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(color("--background", "#f6f7f8"));
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute(
    "aria-label",
    "Sleep and activity spiral.",
  );
  stage.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(color("--background", "#f6f7f8"));
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
  const radius = 4;
  const pitch = Math.max(0.18, 8 / Math.max(days.length, 1));
  const height = pitch * days.length;
  const halfHeight = height / 2;
  const cameraDistance = Math.max(radius * 3.5, height * 1.55);
  const frontAngle = (axisStartOffset + sleepCenterMinutes) / 1440 * TAU - Math.PI / 2;
  camera.position.set(
    cameraDistance * 0.65 * Math.cos(frontAngle),
    cameraDistance * 0.25,
    cameraDistance * 0.65 * Math.sin(frontAngle),
  );
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.minDistance = radius * 1.2;
  controls.maxDistance = Math.max(70, cameraDistance * 3);

  const meshMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  let surface = null;
  let hitInfo = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const tooltip = document.createElement("div");
  tooltip.className = "spiral-tooltip";
  tooltip.hidden = true;
  stage.append(tooltip);

  const getVisibleColor = (interval) => {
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
    const indices = [];
    hitInfo = [];
    days.forEach((day, dayIndex) => {
      for (const interval of day.intervals) {
        const segmentColor = getVisibleColor(interval);
        const subdivisions = Math.max(1, Math.ceil((interval.end - interval.start) / 12));
        for (let step = 0; step < subdivisions; step += 1) {
          const start = interval.start + (interval.end - interval.start) * step / subdivisions;
          const end = interval.start + (interval.end - interval.start) * (step + 1) / subdivisions;
          const startAngle = (axisStartOffset + start) / 1440 * TAU - Math.PI / 2;
          const endAngle = (axisStartOffset + end) / 1440 * TAU - Math.PI / 2;
          const startY = (dayIndex + start / 1440 + 0.5) * pitch - halfHeight;
          const endY = (dayIndex + end / 1440 + 0.5) * pitch - halfHeight;
          const halfPitch = pitch / 2;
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
          }
          indices.push(
            firstVertex, firstVertex + 1, firstVertex + 2,
            firstVertex, firstVertex + 2, firstVertex + 3,
          );
          hitInfo.push({
            day: day.day,
            label: interval.label,
            start,
            end,
          });
        }
      }
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(vertexColors, 3));
    geometry.setIndex(indices);
    surface = new THREE.Mesh(geometry, meshMaterial);
    scene.add(surface);
  };
  rebuildCurve();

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
    tooltip.textContent = `${info.label || "No data"} · ${dateLabel(info.day)} · ${clockLabel(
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
  });
  resizeObserver.observe(stage);
  let animationFrame = 0;
  const animate = () => {
    animationFrame = requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  };
  animate();

  return {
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
