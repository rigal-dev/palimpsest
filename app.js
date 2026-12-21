/**
 * Palimpsest — Dynamic Object-Themed 24-Print Rijksmuseum Compositions
 *
 * Cycles through 8 clear-object print themes (Oval Portraits, Busts, Vases,
 * Ships, Statues, Coats of Arms, Horses, Birds). Each generation deals 24
 * fresh, non-repeating 1000px IIIF prints from that theme's pool and
 * continuously pulls new pages live from the Rijksmuseum Keyless Open Data
 * API (`nextPageUrl` -> `?_profile=dc`) in the background so every generation
 * brings in new prints and new combinations.
 */

const SET_SIZE = 16;
const LAYER_OPACITY = 0.17;
const INSTITUTION_CREDIT = "Rijksmuseum, Amsterdam";

let themeSets = [];
let themeIndex = 0;
let activeTheme = null;
let activeItems = [];

const el = {
  surface: document.getElementById("canvas-surface"),
  layerStack: document.getElementById("layer-stack"),
  canvas: document.getElementById("palimpsest-canvas"),
  setIndicator: document.getElementById("set-indicator"),
  btnZoomIn: document.getElementById("btn-zoom-in"),
  btnZoomOut: document.getElementById("btn-zoom-out"),
  btnZoomReset: document.getElementById("btn-zoom-reset"),
  btnSources: document.getElementById("btn-sources"),
  btnCloseDrawer: document.getElementById("btn-close-drawer"),
  drawer: document.getElementById("attribution-drawer"),
  drawerBackdrop: document.getElementById("drawer-backdrop"),
  drawerTitle: document.querySelector(".drawer-title"),
  drawerSubtitle: document.getElementById("drawer-subtitle"),
  attributionList: document.getElementById("attribution-list"),
};

function shuffleCopy(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* --------------------------------------------------------------------------
   Live Keyless Linked Open Data Pagination (Pulls New Prints Continuously)
   -------------------------------------------------------------------------- */

function extractText(value, preferLang = "en") {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    const lang = value.find((v) => v && typeof v === "object" && v["@language"] === preferLang);
    if (lang) {
      const t = extractText(lang, preferLang);
      if (t) return t;
    }
    return [...new Set(value.map((v) => extractText(v, preferLang)).filter(Boolean))].join(", ");
  }
  if (typeof value === "object") {
    for (const k of ["title", "@value", "value", "label", "name"]) {
      if (k in value) {
        const t = extractText(value[k], preferLang);
        if (t) return t;
      }
    }
  }
  return "";
}

function extractImageUrl(payload) {
  const img = payload?.image;
  if (typeof img === "string" && img.trim()) return img.trim();
  if (img && typeof img === "object" && !Array.isArray(img)) {
    const u = (img.id || img["@id"] || "").trim();
    if (u) return u;
  }
  const rel = payload?.relation;
  const list = Array.isArray(rel) ? rel : rel ? [rel] : [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = (entry["@id"] || entry.id || "").trim();
    const typeId = typeof entry.type === "object" ? entry.type?.["@id"] || "" : String(entry.type || "");
    if (id && (typeId.includes("Image") || id.toLowerCase().includes("iiif"))) return id;
  }
  return "";
}

function resizeIiif(url, size) {
  return /\/full\/[^/]+\//.test(url) ? url.replace(/\/full\/[^/]+\//, `/full/${size}/`) : url;
}

async function resolveDcPrint(lodUri, theme) {
  try {
    const u = new URL(lodUri);
    u.searchParams.set("_profile", "dc");
    const res = await fetch(u.toString(), { headers: { Accept: "application/ld+json, application/json" } });
    if (!res.ok) return null;
    const payload = await res.json();
    const imageUrl = extractImageUrl(payload);
    if (!imageUrl) return null;
    const identifier = extractText(payload?.identifier) || lodUri.replace(/\/+$/, "").split("/").pop();
    return {
      objectNumber: identifier,
      title: extractText(payload?.title) || "Untitled",
      artist: extractText(payload?.creator) || "Unknown Artist",
      date: extractText(payload?.date) || "",
      institution: INSTITUTION_CREDIT,
      sourceUrl: `https://www.rijksmuseum.nl/en/collection/${encodeURIComponent(identifier)}`,
      type: "print",
      theme: theme.slug,
      themeLabel: theme.label,
      images: {
        thumbnail: resizeIiif(imageUrl, "300,"),
        display: resizeIiif(imageUrl, "1000,"),
        master: resizeIiif(imageUrl, "max"),
      },
    };
  } catch {
    return null;
  }
}

async function prefetchMoreForTheme(theme, batchTarget = 24) {
  if (!theme.nextPageUrl || theme.isFetching) return;
  theme.isFetching = true;
  try {
    const res = await fetch(theme.nextPageUrl, {
      headers: { Accept: "application/ld+json, application/json" },
    });
    if (!res.ok) return;
    const data = await res.json();
    const entries = data.member || data.orderedItems || [];
    const uris = entries
      .map((e) => (e?.id || e?.["@id"] || "").trim())
      .filter(Boolean)
      .slice(0, batchTarget);

    theme.nextPageUrl = typeof data.next === "string" ? data.next : data.next?.id || null;

    const resolved = await Promise.all(uris.map((uri) => resolveDcPrint(uri, theme)));
    const fresh = [];
    for (const rec of resolved) {
      if (rec && !theme.seenIds.has(rec.objectNumber)) {
        theme.seenIds.add(rec.objectNumber);
        theme.items.push(rec);
        fresh.push(rec);
      }
    }
    if (fresh.length > 0) {
      // Append newly pulled prints into the theme's active queue so the next visit uses them
      theme.queue.push(...shuffleCopy(fresh));
    }
  } catch {
    // Gracefully stay on existing pool if offline
  } finally {
    theme.isFetching = false;
  }
}

/* --------------------------------------------------------------------------
   Non-Repeating 24-Print Dealing Per Theme
   -------------------------------------------------------------------------- */

function dealTwentyFourFromTheme(theme) {
  if (theme.queue.length < SET_SIZE) {
    // Keep any remaining undealt prints first, then top up with a newly shuffled cycle
    const remainder = theme.queue.splice(0);
    const remainderIds = new Set(remainder.map((it) => it.objectNumber));
    const freshCycle = shuffleCopy(theme.items).filter((it) => !remainderIds.has(it.objectNumber));
    theme.queue = [...remainder, ...freshCycle];
  }
  const dealt = theme.queue.splice(0, SET_SIZE);

  // Continuously pull fresh prints from the Rijksmuseum Open Data API in the background
  if (theme.queue.length < SET_SIZE * 2 && theme.nextPageUrl) {
    prefetchMoreForTheme(theme, 24);
  }
  return dealt;
}

const CANVAS_W = 2400;
const CANVAS_H = 2000;
const TARGET_PRINT_H = 1800;
const MAX_PRINT_W = 2200;
const COMPOSITE_IIIF_SIZE = "1600,";
const STAMP_INTERVAL_MS = 38;

const ctx = el.canvas.getContext("2d", { alpha: false });
const scratchCanvas = document.createElement("canvas");
const scratchCtx = scratchCanvas.getContext("2d");

let renderToken = 0;
let stampTimer = null;
let stampedCount = 0;
let pendingNextSet = null;
const imageCache = new Map();

function getCompositeUrl(item) {
  const base = item.images.display || item.images.thumbnail;
  return resizeIiif(base, COMPOSITE_IIIF_SIZE);
}

function loadCorsImage(url) {
  if (imageCache.has(url)) {
    return imageCache.get(url);
  }
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.addEventListener("load", () => resolve(img), { once: true });
    img.addEventListener("error", () => resolve(null), { once: true });
    img.src = url;
  });
  imageCache.set(url, promise);
  // Keep cache bounded (~64 images = 4 sets)
  if (imageCache.size > 64) {
    const oldestKey = imageCache.keys().next().value;
    imageCache.delete(oldestKey);
  }
  return promise;
}

function clearCanvas() {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.restore();
}

function stampPrintOntoCanvas(img) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return;

  const aspect = img.naturalWidth / img.naturalHeight;
  let drawH = TARGET_PRINT_H;
  let drawW = Math.round(drawH * aspect);
  if (drawW > MAX_PRINT_W) {
    drawW = MAX_PRINT_W;
    drawH = Math.round(drawW / aspect);
  }

  scratchCanvas.width = drawW;
  scratchCanvas.height = drawH;
  scratchCtx.clearRect(0, 0, drawW, drawH);

  // Push archival paper tones toward pure white while keeping engraved ink crisp
  scratchCtx.save();
  scratchCtx.globalCompositeOperation = "source-over";
  scratchCtx.filter = "contrast(1.48) brightness(1.18) saturate(0.45)";
  scratchCtx.drawImage(img, 0, 0, drawW, drawH);
  scratchCtx.restore();

  // Soft 4-edge feathered mask: tighter corner radius (no oval vignette) with wide smooth gradation
  scratchCtx.save();
  scratchCtx.globalCompositeOperation = "destination-in";

  const hGrad = scratchCtx.createLinearGradient(0, 0, drawW, 0);
  hGrad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
  hGrad.addColorStop(0.06, "rgba(0, 0, 0, 0.15)");
  hGrad.addColorStop(0.13, "rgba(0, 0, 0, 0.5)");
  hGrad.addColorStop(0.21, "rgba(0, 0, 0, 0.85)");
  hGrad.addColorStop(0.28, "rgba(0, 0, 0, 1)");
  hGrad.addColorStop(0.72, "rgba(0, 0, 0, 1)");
  hGrad.addColorStop(0.79, "rgba(0, 0, 0, 0.85)");
  hGrad.addColorStop(0.87, "rgba(0, 0, 0, 0.5)");
  hGrad.addColorStop(0.94, "rgba(0, 0, 0, 0.15)");
  hGrad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  scratchCtx.fillStyle = hGrad;
  scratchCtx.fillRect(0, 0, drawW, drawH);

  const vGrad = scratchCtx.createLinearGradient(0, 0, 0, drawH);
  vGrad.addColorStop(0.0, "rgba(0, 0, 0, 0)");
  vGrad.addColorStop(0.06, "rgba(0, 0, 0, 0.15)");
  vGrad.addColorStop(0.13, "rgba(0, 0, 0, 0.5)");
  vGrad.addColorStop(0.21, "rgba(0, 0, 0, 0.85)");
  vGrad.addColorStop(0.28, "rgba(0, 0, 0, 1)");
  vGrad.addColorStop(0.72, "rgba(0, 0, 0, 1)");
  vGrad.addColorStop(0.79, "rgba(0, 0, 0, 0.85)");
  vGrad.addColorStop(0.87, "rgba(0, 0, 0, 0.5)");
  vGrad.addColorStop(0.94, "rgba(0, 0, 0, 0.15)");
  vGrad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  scratchCtx.fillStyle = vGrad;
  scratchCtx.fillRect(0, 0, drawW, drawH);

  scratchCtx.restore();

  // Stamp onto the single high-res canvas with multiply blending and subtle alignment jitter
  const jitterX = Math.round((Math.random() * 2 - 1) * 9);
  const jitterY = Math.round((Math.random() * 2 - 1) * 6);
  const dx = Math.round((CANVAS_W - drawW) / 2 + jitterX);
  const dy = Math.round((CANVAS_H - drawH) / 2 + jitterY);

  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = LAYER_OPACITY;
  ctx.drawImage(scratchCanvas, dx, dy);
  ctx.restore();
}

function prewarmNextSet() {
  if (themeSets.length === 0) return;
  const nextTheme = themeSets[themeIndex % themeSets.length];
  const nextItems = dealTwentyFourFromTheme(nextTheme);
  pendingNextSet = { theme: nextTheme, items: nextItems };
  nextItems.forEach((item) => loadCorsImage(getCompositeUrl(item)));
}

function showNextSet() {
  if (themeSets.length === 0) return;

  renderToken += 1;
  const token = renderToken;
  window.clearTimeout(stampTimer);

  // Instant clean clear in one click
  clearCanvas();
  stampedCount = 0;
  el.canvas.dataset.stampedCount = "0";

  let theme;
  let items;
  if (pendingNextSet) {
    theme = pendingNextSet.theme;
    items = pendingNextSet.items;
    pendingNextSet = null;
    themeIndex += 1;
  } else {
    theme = themeSets[themeIndex % themeSets.length];
    themeIndex += 1;
    items = dealTwentyFourFromTheme(theme);
  }

  activeTheme = theme;
  activeItems = items;

  el.setIndicator.textContent = `Rijksmuseum, Amsterdam · CC0 · ${theme.label}`;
  if (el.btnSources) {
    el.btnSources.textContent = `Sources (${activeItems.length})`;
  }

  if (el.drawer.classList.contains("is-open")) {
    renderAttributionList();
  }

  // Load all 16 high-res images in parallel and stamp them one-by-one over ~1s
  const readyQueue = [];
  let finishedLoads = 0;
  let isPumping = false;

  const pumpNextStamp = () => {
    if (token !== renderToken) return;
    if (readyQueue.length === 0) {
      isPumping = false;
      if (finishedLoads >= activeItems.length) {
        prewarmNextSet();
      }
      return;
    }

    isPumping = true;
    const img = readyQueue.shift();
    if (img) {
      stampPrintOntoCanvas(img);
      stampedCount += 1;
      el.canvas.dataset.stampedCount = String(stampedCount);
    }

    // Hold isPumping during the cooldown so cached images always stamp one-by-one
    stampTimer = window.setTimeout(pumpNextStamp, STAMP_INTERVAL_MS);
  };

  activeItems.forEach((item) => {
    loadCorsImage(getCompositeUrl(item)).then((img) => {
      if (token !== renderToken) return;
      finishedLoads += 1;
      if (img) readyQueue.push(img);
      if (!isPumping) {
        pumpNextStamp();
      }
    });
  });
}

function renderAttributionList() {
  if (!activeTheme) return;
  el.attributionList.innerHTML = "";
  if (el.drawerTitle) {
    el.drawerTitle.textContent = `${activeTheme.label} — ${activeItems.length} Prints`;
  }
  el.drawerSubtitle.textContent = "Rijksmuseum, Amsterdam · CC0 1.0";

  const fragment = document.createDocumentFragment();
  activeItems.forEach((item) => {
    const card = document.createElement("article");
    card.className = "source-card";

    const thumb = document.createElement("img");
    thumb.className = "source-thumb";
    thumb.src = item.images.thumbnail;
    thumb.alt = item.title;
    thumb.loading = "lazy";

    const meta = document.createElement("div");
    meta.className = "source-meta";

    const title = document.createElement("h4");
    title.className = "source-title";
    title.textContent = item.title;

    const artist = document.createElement("p");
    artist.className = "source-artist";
    artist.textContent = item.date ? `${item.artist} (${item.date})` : item.artist;

    const links = document.createElement("div");
    links.className = "source-links";

    const idSpan = document.createElement("span");
    idSpan.className = "source-id";
    idSpan.textContent = item.objectNumber;

    const webLink = document.createElement("a");
    webLink.className = "source-link";
    webLink.href = item.sourceUrl;
    webLink.target = "_blank";
    webLink.rel = "noopener noreferrer";
    webLink.textContent = "Rijksmuseum ↗";

    links.append(idSpan, webLink);
    meta.append(title, artist, links);
    card.append(thumb, meta);
    fragment.appendChild(card);
  });

  el.attributionList.appendChild(fragment);
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4.5;
const ZOOM_STEP = 1.25;

let zoom = 1;
let panX = 0;
let panY = 0;
let wheelResetTimer = null;
let suppressNextClick = false;
const activePointers = new Map();
let dragState = null;
let pinchState = null;

function clampZoom(z) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

function clampPan(x, y, z) {
  if (z <= 1) return { x: 0, y: 0 };
  const maxX = window.innerWidth * 0.45 * (z - 1);
  const maxY = window.innerHeight * 0.45 * (z - 1);
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

function applyTransform() {
  const clamped = clampPan(panX, panY, zoom);
  panX = clamped.x;
  panY = clamped.y;
  el.layerStack.style.setProperty("--zoom", zoom.toFixed(4));
  el.layerStack.style.setProperty("--pan-x", `${panX.toFixed(1)}px`);
  el.layerStack.style.setProperty("--pan-y", `${panY.toFixed(1)}px`);
  el.surface.classList.toggle("is-zoomed", zoom > 1.01);
  if (el.btnZoomReset) {
    el.btnZoomReset.textContent = `${Math.round(zoom * 100)}%`;
  }
}

function zoomAt(nextZoom, clientX = null, clientY = null) {
  const clamped = clampZoom(nextZoom);
  if (clamped === zoom) return;

  if (clientX !== null && clientY !== null) {
    const rect = el.surface.getBoundingClientRect();
    const mx = clientX - (rect.left + rect.width / 2);
    const my = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / zoom;
    panX = mx - (mx - panX) * ratio;
    panY = my - (my - panY) * ratio;
  } else {
    const ratio = clamped / zoom;
    panX *= ratio;
    panY *= ratio;
  }

  zoom = clamped;
  applyTransform();
}

function resetZoom() {
  zoom = 1;
  panX = 0;
  panY = 0;
  applyTransform();
}

function setDrawerOpen(open) {
  if (open) renderAttributionList();
  el.drawer.classList.toggle("is-open", open);
  el.drawer.setAttribute("aria-hidden", String(!open));
  el.drawerBackdrop.hidden = !open;
  el.btnSources?.setAttribute("aria-expanded", String(open));
}

el.surface.addEventListener(
  "wheel",
  (e) => {
    if (el.drawer.classList.contains("is-open")) return;
    e.preventDefault();
    el.surface.classList.add("is-wheeling");
    window.clearTimeout(wheelResetTimer);
    wheelResetTimer = window.setTimeout(() => {
      el.surface.classList.remove("is-wheeling");
    }, 140);

    const sensitivity = e.ctrlKey ? 0.01 : 0.0022;
    const factor = Math.exp(-e.deltaY * sensitivity);
    zoomAt(zoom * factor, e.clientX, e.clientY);
  },
  { passive: false }
);

el.surface.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 && e.pointerType === "mouse") return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    pinchState = {
      startDist: Math.hypot(dx, dy) || 1,
      startZoom: zoom,
      midX: (pts[0].x + pts[1].x) / 2,
      midY: (pts[0].y + pts[1].y) / 2,
    };
    dragState = null;
    suppressNextClick = true;
    el.surface.classList.add("is-panning");
    return;
  }

  if (zoom > 1.01) {
    dragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: panX,
      startPanY: panY,
      moved: false,
    };
  }
});

el.surface.addEventListener("pointermove", (e) => {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pinchState && activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
    const midX = (pts[0].x + pts[1].x) / 2;
    const midY = (pts[0].y + pts[1].y) / 2;
    zoomAt(pinchState.startZoom * (dist / pinchState.startDist), midX, midY);
    return;
  }

  if (dragState && dragState.pointerId === e.pointerId) {
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) > 5) {
      dragState.moved = true;
      suppressNextClick = true;
      el.surface.classList.add("is-panning");
      try {
        el.surface.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures
      }
    }
    if (dragState.moved) {
      panX = dragState.startPanX + dx;
      panY = dragState.startPanY + dy;
      applyTransform();
    }
  }
});

function endPointer(e) {
  activePointers.delete(e.pointerId);
  if (activePointers.size < 2) pinchState = null;
  if (dragState && dragState.pointerId === e.pointerId) {
    dragState = null;
  }
  if (activePointers.size === 0) {
    el.surface.classList.remove("is-panning");
  }
}

el.surface.addEventListener("pointerup", endPointer);
el.surface.addEventListener("pointercancel", endPointer);

el.surface.addEventListener("click", () => {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  showNextSet();
});

el.surface.addEventListener("keydown", (e) => {
  if (e.code === "Space" || e.code === "Enter") {
    e.preventDefault();
    showNextSet();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.code === "Escape") {
    if (el.drawer.classList.contains("is-open")) {
      setDrawerOpen(false);
    } else if (zoom !== 1 || panX !== 0 || panY !== 0) {
      resetZoom();
    }
  } else if (e.code === "Space" && !el.drawer.classList.contains("is-open")) {
    e.preventDefault();
    showNextSet();
  } else if (!el.drawer.classList.contains("is-open")) {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomAt(zoom * ZOOM_STEP);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomAt(zoom / ZOOM_STEP);
    } else if (e.key === "0") {
      e.preventDefault();
      resetZoom();
    }
  }
});

el.btnZoomIn?.addEventListener("click", (e) => {
  e.stopPropagation();
  zoomAt(zoom * ZOOM_STEP);
});

el.btnZoomOut?.addEventListener("click", (e) => {
  e.stopPropagation();
  zoomAt(zoom / ZOOM_STEP);
});

el.btnZoomReset?.addEventListener("click", (e) => {
  e.stopPropagation();
  resetZoom();
});

el.btnSources?.addEventListener("click", (e) => {
  e.stopPropagation();
  setDrawerOpen(!el.drawer.classList.contains("is-open"));
});
el.btnCloseDrawer.addEventListener("click", () => setDrawerOpen(false));
el.drawerBackdrop.addEventListener("click", () => setDrawerOpen(false));

async function init() {
  const res = await fetch("./data/drawings.json");
  const db = await res.json();
  const items = (db.items || []).filter((item) => item.type === "print");
  const themeDefs = db.themes || [];

  themeSets = themeDefs
    .map((t) => {
      const themeItems = items.filter((it) => it.theme === t.slug);
      return {
        slug: t.slug,
        label: t.label,
        nextPageUrl: t.nextPageUrl || null,
        isFetching: false,
        items: themeItems,
        seenIds: new Set(themeItems.map((it) => it.objectNumber)),
        queue: shuffleCopy(themeItems),
      };
    })
    .filter((t) => t.items.length > 0);

  showNextSet();
}

init();
