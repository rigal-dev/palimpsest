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
  btnMode: document.getElementById("btn-mode"),
  btnTheme: document.getElementById("btn-theme"),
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

const IIIF_REGION_SIZE_RE = /\/(full|pct:[^/]+)\/[^/]+\//;

function resizeIiif(url, size) {
  return IIIF_REGION_SIZE_RE.test(url) ? url.replace(IIIF_REGION_SIZE_RE, `/$1/${size}/`) : url;
}

const BAD_TITLE_RE =
  /\b(twee|drie|vier|vijf|zes|zeven|acht|twaalf|meerdere|verschillende|diverse|groep|menigte|kudde|paar|koppel|echtpaar|familie|gezelschap|landschap|riviergezicht|stadsgezicht|zeegezicht|dorpsgezicht|gezicht op|zicht op|slag bij|veldslag|zeeslag|belegering|stoet|optocht|intocht|markt|feest|kermis|allegorie|tafereel|scène|interieur|blad met|vel met|serie van|titelpagina|titelblad|kaart van|plattegrond|ontwerpen voor|studies van|studieblad|schetsblad|two|three|four|five|six|several|various|group|crowd|herd|pair|couple|family|landscape|seascape|cityscape|view of|battle|siege|procession|market|feast|allegory|scene|interior|sheet with|title page|map of|plan of|studies of)\b/i;

async function resolveDcPrint(lodUri, theme) {
  try {
    const u = new URL(lodUri);
    u.searchParams.set("_profile", "dc");
    const res = await fetch(u.toString(), { headers: { Accept: "application/ld+json, application/json" } });
    if (!res.ok) return null;
    const payload = await res.json();
    const title = extractText(payload?.title) || "Untitled";
    if (BAD_TITLE_RE.test(title)) return null;
    const imageUrl = extractImageUrl(payload);
    if (!imageUrl) return null;
    const identifier = extractText(payload?.identifier) || lodUri.replace(/\/+$/, "").split("/").pop();
    return {
      objectNumber: identifier,
      title,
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

const IS_MOBILE =
  window.matchMedia("(max-width: 768px)").matches ||
  window.matchMedia("(pointer: coarse)").matches;

const DESKTOP_FAST_PROFILE = {
  canvasW: 1400,
  canvasH: 1166,
  printH: 1050,
  maxPrintW: 1280,
  iiifSize: "1000,",
};

const DESKTOP_HD_PROFILE = {
  canvasW: 2200,
  canvasH: 1834,
  printH: 1650,
  maxPrintW: 2010,
  iiifSize: "1600,",
};

const MOBILE_FAST_PROFILE = {
  canvasW: 1200,
  canvasH: 1000,
  printH: 900,
  maxPrintW: 1100,
  iiifSize: "600,",
};

const MOBILE_HD_PROFILE = {
  canvasW: 1800,
  canvasH: 1500,
  printH: 1350,
  maxPrintW: 1650,
  iiifSize: "1200,",
};

const BASE_PROFILE = IS_MOBILE ? MOBILE_FAST_PROFILE : DESKTOP_FAST_PROFILE;
const HD_PROFILE = IS_MOBILE ? MOBILE_HD_PROFILE : DESKTOP_HD_PROFILE;
const STAMP_INTERVAL_MS = 38;

let activeProfile = BASE_PROFILE;
el.canvas.width = activeProfile.canvasW;
el.canvas.height = activeProfile.canvasH;

const ctx = el.canvas.getContext("2d", { alpha: false });
const scratchCanvas = document.createElement("canvas");
scratchCanvas.width = HD_PROFILE.canvasW;
scratchCanvas.height = HD_PROFILE.canvasH;
const scratchCtx = scratchCanvas.getContext("2d");
const analysisCanvas = document.createElement("canvas");
analysisCanvas.width = 32;
analysisCanvas.height = 32;
const analysisCtx = analysisCanvas.getContext("2d", { willReadFrequently: true });

const MIN_INK_DENSITY = 0.025;
const MAX_INK_DENSITY = 0.62;
const CENTROID_NUDGE = 0.55;
const MAX_CENTROID_SHIFT = 0.12;

function analyzePrintMetrics(img, theme = null) {
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    return { reject: true, offsetX: 0, offsetY: 0, meanInk: 0 };
  }

  const aspect = img.naturalWidth / img.naturalHeight;
  if (theme && theme.aspectMin && theme.aspectMax) {
    if (aspect < theme.aspectMin || aspect > theme.aspectMax) {
      return { reject: true, offsetX: 0, offsetY: 0, meanInk: 0 };
    }
  }

  if (img.__palimpsestMetrics) {
    return img.__palimpsestMetrics;
  }

  try {
    analysisCtx.clearRect(0, 0, 32, 32);
    analysisCtx.save();
    analysisCtx.filter = "contrast(1.48) brightness(1.18) saturate(0.45)";
    analysisCtx.drawImage(img, 0, 0, 32, 32);
    analysisCtx.restore();

    const data = analysisCtx.getImageData(0, 0, 32, 32).data;
    let totalInk = 0;
    let weightSum = 0;
    let wx = 0;
    let wy = 0;

    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const idx = (y * 32 + x) * 4;
        const lum = (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]) / 255;
        const ink = Math.max(0, 1 - lum);
        totalInk += ink;
        // Weight by ink^2 so focal dark subject matter guides the centroid
        const w = ink * ink;
        if (w > 0.01) {
          weightSum += w;
          wx += ((x + 0.5) / 32 - 0.5) * w;
          wy += ((y + 0.5) / 32 - 0.5) * w;
        }
      }
    }

    const meanInk = totalInk / (32 * 32);
    const reject = meanInk < MIN_INK_DENSITY || meanInk > MAX_INK_DENSITY;
    let offsetX = 0;
    let offsetY = 0;
    if (weightSum > 0) {
      const cx = wx / weightSum;
      const cy = wy / weightSum;
      offsetX = Math.max(-MAX_CENTROID_SHIFT, Math.min(MAX_CENTROID_SHIFT, -cx * CENTROID_NUDGE));
      offsetY = Math.max(-MAX_CENTROID_SHIFT, Math.min(MAX_CENTROID_SHIFT, -cy * CENTROID_NUDGE));
    }

    const metrics = { reject, offsetX, offsetY, meanInk };
    img.__palimpsestMetrics = metrics;
    return metrics;
  } catch {
    return { reject: false, offsetX: 0, offsetY: 0, meanInk: 0.2 };
  }
}

let renderToken = 0;
let stampTimer = null;
let prewarmTimer = null;
let hdUpgradeTimer = null;
let stampedCount = 0;
let pendingNextSet = null;
let activeLayouts = [];
let activeSetUpgraded = false;
const imageCache = new Map();

function getCompositeUrl(item, iiifSize = activeProfile.iiifSize) {
  const base = item.images.display || item.images.thumbnail;
  if (IIIF_REGION_SIZE_RE.test(base)) {
    return resizeIiif(base, iiifSize);
  }
  const numericSize = parseInt(iiifSize, 10) || 1000;
  if (numericSize >= 1200 && item.images.master) {
    return item.images.master;
  }
  return base;
}

function loadCorsImage(url, priority = "auto") {
  if (imageCache.has(url)) {
    return imageCache.get(url);
  }
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    if ("fetchPriority" in img) {
      img.fetchPriority = priority;
    }
    let triedFallback = false;
    img.addEventListener("load", () => resolve(img), { once: true });
    img.addEventListener("error", () => {
      if (!triedFallback && /\/(?:full|pct:[^/]+)\/\d+,\//.test(img.src)) {
        triedFallback = true;
        img.src = resizeIiif(img.src, "max");
      } else {
        resolve(null);
      }
    });
    img.src = url;
  });
  imageCache.set(url, promise);
  // Keep cache bounded (~48 images on mobile, ~80 on desktop)
  const maxCache = IS_MOBILE ? 48 : 80;
  if (imageCache.size > maxCache) {
    const oldestKey = imageCache.keys().next().value;
    imageCache.delete(oldestKey);
  }
  return promise;
}

function clearCanvas(targetCtx = ctx, profile = activeProfile) {
  targetCtx.save();
  targetCtx.globalCompositeOperation = "source-over";
  targetCtx.globalAlpha = 1;
  targetCtx.fillStyle = "#ffffff";
  targetCtx.fillRect(0, 0, profile.canvasW, profile.canvasH);
  targetCtx.restore();
}

const SUBJECT_ALIGN_STRENGTH = 0.86;
const MAX_ALIGN_SHIFT = 0.18;

function computeAlignedPlacement(img, profile, jitterXNorm, jitterYNorm, theme = null, item = null) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;

  const aspect = img.naturalWidth / img.naturalHeight;
  let sc = 1;
  let shiftX = 0;
  let shiftY = 0;

  if (Array.isArray(item?.calib) && item.calib.length >= 3) {
    const [cx, cy, rawSc] = item.calib;
    sc = rawSc || 1;
    const targetCy = theme?.targetCy ?? 0.49;
    shiftX = Math.max(-MAX_ALIGN_SHIFT, Math.min(MAX_ALIGN_SHIFT, (0.5 - cx) * SUBJECT_ALIGN_STRENGTH));
    shiftY = Math.max(-MAX_ALIGN_SHIFT, Math.min(MAX_ALIGN_SHIFT, (targetCy - cy) * SUBJECT_ALIGN_STRENGTH));
  } else {
    const metrics = analyzePrintMetrics(img, theme);
    if (metrics.reject) return null;
    shiftX = metrics.offsetX;
    shiftY = metrics.offsetY;
  }

  let drawW;
  let drawH;
  if (aspect > 1.05) {
    drawW = Math.min(Math.round(profile.canvasW * 0.94), Math.round(profile.maxPrintW * 0.86 * sc));
    drawH = Math.max(40, Math.round(drawW / aspect));
    const capH = Math.round(profile.canvasH * 0.94);
    if (drawH > capH) {
      drawH = capH;
      drawW = Math.round(drawH * aspect);
    }
  } else {
    drawH = Math.min(Math.round(profile.canvasH * 0.95), Math.round(profile.printH * 0.88 * sc));
    drawW = Math.max(40, Math.round(drawH * aspect));
    if (drawW > profile.maxPrintW) {
      drawW = profile.maxPrintW;
      drawH = Math.round(drawW / aspect);
    }
  }

  const scaleRatio = profile.canvasW / DESKTOP_HD_PROFILE.canvasW;
  const centroidDx = Math.round(shiftX * drawW);
  const centroidDy = Math.round(shiftY * drawH);
  const jitterX = Math.round(jitterXNorm * 5 * scaleRatio);
  const jitterY = Math.round(jitterYNorm * 3.5 * scaleRatio);
  const dx = Math.round((profile.canvasW - drawW) / 2 + centroidDx + jitterX);
  const dy = Math.round((profile.canvasH - drawH) / 2 + centroidDy + jitterY);

  return { drawW, drawH, dx, dy };
}

function stampPrintOntoContext(img, targetCtx, profile, jitterXNorm, jitterYNorm, theme = null, item = null) {
  const placement = computeAlignedPlacement(img, profile, jitterXNorm, jitterYNorm, theme, item);
  if (!placement) return false;
  const { drawW, drawH, dx, dy } = placement;

  // Reuse fixed-size scratchCanvas without reallocating GPU backing memory per stamp
  scratchCtx.clearRect(0, 0, drawW + 2, drawH + 2);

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

  targetCtx.save();
  targetCtx.globalCompositeOperation = "multiply";
  targetCtx.globalAlpha = LAYER_OPACITY;
  targetCtx.drawImage(scratchCanvas, 0, 0, drawW, drawH, dx, dy, drawW, drawH);
  targetCtx.restore();
  return true;
}

function prewarmNextSet() {
  if (themeSets.length === 0) return;
  const run = async () => {
    const nextTheme = themeSets[themeIndex % themeSets.length];
    const ok = await ensureThemeLoaded(nextTheme);
    if (!ok || nextTheme.items.length === 0) return;
    const nextItems = dealTwentyFourFromTheme(nextTheme);
    pendingNextSet = { theme: nextTheme, items: nextItems };
    nextItems.forEach((item) => loadCorsImage(getCompositeUrl(item, BASE_PROFILE.iiifSize), "low"));
  };
  window.clearTimeout(prewarmTimer);
  prewarmTimer = window.setTimeout(run, IS_MOBILE ? 450 : 300);
}

async function upgradeStaticCanvasToHd() {
  if (appMode !== "static" || activeSetUpgraded || activeLayouts.length === 0) return;
  activeSetUpgraded = true;
  const token = renderToken;
  const layouts = activeLayouts.slice(0, SET_SIZE);
  const theme = activeTheme;

  const imgs = await Promise.all(
    layouts.map((l) => loadCorsImage(getCompositeUrl(l.item, HD_PROFILE.iiifSize), "high"))
  );
  if (token !== renderToken || appMode !== "static") return;

  // Composite all 16 HD prints offscreen and swap onto the visible canvas in one flicker-free frame
  const hdCanvas = document.createElement("canvas");
  hdCanvas.width = HD_PROFILE.canvasW;
  hdCanvas.height = HD_PROFILE.canvasH;
  const hdCtx = hdCanvas.getContext("2d", { alpha: false });
  clearCanvas(hdCtx, HD_PROFILE);

  imgs.forEach((img, i) => {
    if (img) {
      stampPrintOntoContext(
        img,
        hdCtx,
        HD_PROFILE,
        layouts[i].jitterXNorm,
        layouts[i].jitterYNorm,
        theme,
        layouts[i].item
      );
    }
  });

  if (token !== renderToken || appMode !== "static") return;
  activeProfile = HD_PROFILE;
  el.canvas.width = HD_PROFILE.canvasW;
  el.canvas.height = HD_PROFILE.canvasH;
  el.canvas.dataset.resTier = IS_MOBILE ? "mobile-hd" : "desktop-hd";
  ctx.drawImage(hdCanvas, 0, 0);
}

function scheduleHdUpgradeIfNeeded() {
  if (appMode !== "static" || activeSetUpgraded || zoom < 1.6) return;
  window.clearTimeout(hdUpgradeTimer);
  hdUpgradeTimer = window.setTimeout(upgradeStaticCanvasToHd, 180);
}

const CONTINUAL_DESKTOP_PROFILE = {
  canvasW: 1400,
  canvasH: 1166,
  printH: 1050,
  maxPrintW: 1280,
  iiifSize: "1000,",
};

const CONTINUAL_MOBILE_PROFILE = {
  canvasW: 1000,
  canvasH: 834,
  printH: 750,
  maxPrintW: 916,
  iiifSize: "600,",
};

const CONTINUAL_PROFILE = IS_MOBILE ? CONTINUAL_MOBILE_PROFILE : CONTINUAL_DESKTOP_PROFILE;
const CONTINUAL_COUNT = 12;
const CONTINUAL_OPACITY = 0.21;
const CONTINUAL_SWAP_MS = 340;
const CONTINUAL_FADE_MS = 720;
const CONTINUAL_INITIAL_STAGGER_MS = 55;
const CONTINUAL_INITIAL_FADE_MS = 320;
const CONTINUAL_BUFFER_TARGET = 6;

let appMode = "continual"; // "static" | "continual"
let continualRafId = null;
let continualSlots = [];
let continualReadyBuffer = [];
let continualInFlight = 0;
let continualLastSwapAt = 0;
let continualLastInitialAt = 0;
let continualSwapCount = 0;

function pullOneFromTheme(theme) {
  if (!theme || theme.items.length === 0) return null;
  if (theme.queue.length === 0) {
    theme.queue = shuffleCopy(theme.items);
  }
  const item = theme.queue.shift();
  if (theme.queue.length < 16 && theme.nextPageUrl) {
    prefetchMoreForTheme(theme, 24);
  }
  return item;
}

function prepareFeatheredPrint(img, profile, jitterXNorm, jitterYNorm, theme = null, item = null) {
  const placement = computeAlignedPlacement(img, profile, jitterXNorm, jitterYNorm, theme, item);
  if (!placement) return null;
  const { drawW, drawH, dx, dy } = placement;

  const off = document.createElement("canvas");
  off.width = drawW;
  off.height = drawH;
  const octx = off.getContext("2d");

  octx.save();
  octx.globalCompositeOperation = "source-over";
  octx.filter = "contrast(1.48) brightness(1.18) saturate(0.45)";
  octx.drawImage(img, 0, 0, drawW, drawH);
  octx.restore();

  octx.save();
  octx.globalCompositeOperation = "destination-in";

  const hGrad = octx.createLinearGradient(0, 0, drawW, 0);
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
  octx.fillStyle = hGrad;
  octx.fillRect(0, 0, drawW, drawH);

  const vGrad = octx.createLinearGradient(0, 0, 0, drawH);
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
  octx.fillStyle = vGrad;
  octx.fillRect(0, 0, drawW, drawH);

  octx.restore();

  return { canvas: off, dx, dy };
}

function stopContinualLoop() {
  if (continualRafId !== null) {
    cancelAnimationFrame(continualRafId);
    continualRafId = null;
  }
}

function refillContinualBuffer(theme, token) {
  if (appMode !== "continual" || token !== renderToken || !theme) return;
  const activeCount = continualSlots.filter((s) => s.state !== "exiting").length;
  const neededForFill = Math.max(0, CONTINUAL_COUNT - activeCount);
  const targetBuffered = neededForFill + CONTINUAL_BUFFER_TARGET;

  while (continualReadyBuffer.length + continualInFlight < targetBuffered) {
    const item = pullOneFromTheme(theme);
    if (!item) break;
    continualInFlight += 1;
    loadCorsImage(getCompositeUrl(item, CONTINUAL_PROFILE.iiifSize), "high").then((img) => {
      continualInFlight = Math.max(0, continualInFlight - 1);
      if (appMode !== "continual" || token !== renderToken) return;
      const prepared = prepareFeatheredPrint(
        img,
        CONTINUAL_PROFILE,
        Math.random() * 2 - 1,
        Math.random() * 2 - 1,
        theme,
        item
      );
      if (prepared) {
        continualReadyBuffer.push({ item, prepared });
      }
      refillContinualBuffer(theme, token);
    });
  }
}

function startContinualOnTheme(theme) {
  if (!theme) return;

  renderToken += 1;
  const token = renderToken;
  window.clearTimeout(stampTimer);
  window.clearTimeout(prewarmTimer);
  window.clearTimeout(hdUpgradeTimer);
  stopContinualLoop();

  activeTheme = theme;
  activeProfile = CONTINUAL_PROFILE;
  activeSetUpgraded = true;
  if (el.canvas.width !== activeProfile.canvasW || el.canvas.height !== activeProfile.canvasH) {
    el.canvas.width = activeProfile.canvasW;
    el.canvas.height = activeProfile.canvasH;
  }
  el.canvas.dataset.mode = "continual";
  el.canvas.dataset.resTier = IS_MOBILE ? "continual-mobile" : "continual-desktop";

  clearCanvas(ctx, activeProfile);

  continualSlots = [];
  continualReadyBuffer = [];
  continualInFlight = 0;
  continualSwapCount = 0;
  continualLastSwapAt = performance.now();
  continualLastInitialAt = 0;
  el.canvas.dataset.continualActive = "0";
  el.canvas.dataset.continualSwaps = "0";

  el.setIndicator.textContent = theme.label;
  refillContinualBuffer(theme, token);

  const tick = (now) => {
    if (appMode !== "continual" || token !== renderToken) return;

    const liveSlots = continualSlots.filter((s) => s.state !== "exiting");

    // Initial rapid fill up to 12 prints
    if (liveSlots.length < CONTINUAL_COUNT) {
      if (continualReadyBuffer.length > 0 && now - continualLastInitialAt >= CONTINUAL_INITIAL_STAGGER_MS) {
        const next = continualReadyBuffer.shift();
        continualSlots.push({
          item: next.item,
          prepared: next.prepared,
          state: "entering",
          alpha: 0,
          fadeStart: now,
          fadeDuration: CONTINUAL_INITIAL_FADE_MS,
          createdAt: now,
        });
        continualLastInitialAt = now;
        continualLastSwapAt = now;
        refillContinualBuffer(theme, token);
      }
    } else if (now - continualLastSwapAt >= CONTINUAL_SWAP_MS && continualReadyBuffer.length > 0) {
      // Constant morphing: fade out the oldest active print while fading in a fresh one
      const oldest = liveSlots.find((s) => s.state === "steady") || liveSlots[0];
      if (oldest) {
        oldest.state = "exiting";
        oldest.fadeStart = now;
        oldest.fadeStartAlpha = oldest.alpha;
        oldest.fadeDuration = CONTINUAL_FADE_MS;

        const next = continualReadyBuffer.shift();
        continualSlots.push({
          item: next.item,
          prepared: next.prepared,
          state: "entering",
          alpha: 0,
          fadeStart: now,
          fadeDuration: CONTINUAL_FADE_MS,
          createdAt: now,
        });

        continualLastSwapAt = now;
        continualSwapCount += 1;
        el.canvas.dataset.continualSwaps = String(continualSwapCount);
        refillContinualBuffer(theme, token);
      }
    }

    // Update alphas and prune fully exited prints
    for (let i = continualSlots.length - 1; i >= 0; i--) {
      const slot = continualSlots[i];
      if (slot.state === "entering") {
        const t = Math.min(1, (now - slot.fadeStart) / slot.fadeDuration);
        slot.alpha = t * (2 - t); // ease-out quad
        if (t >= 1) {
          slot.alpha = 1;
          slot.state = "steady";
        }
      } else if (slot.state === "exiting") {
        const t = Math.min(1, (now - slot.fadeStart) / slot.fadeDuration);
        const startA = slot.fadeStartAlpha ?? 1;
        slot.alpha = startA * (1 - t);
        if (t >= 1 || slot.alpha <= 0.002) {
          continualSlots.splice(i, 1);
        }
      }
    }

    const activeNow = continualSlots.filter((s) => s.state !== "exiting").length;
    el.canvas.dataset.continualActive = String(activeNow);

    // Composite all active pre-baked prints cleanly at 60fps
    clearCanvas(ctx, activeProfile);
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    for (let i = 0; i < continualSlots.length; i++) {
      const slot = continualSlots[i];
      if (slot.alpha <= 0.002) continue;
      ctx.globalAlpha = CONTINUAL_OPACITY * slot.alpha;
      ctx.drawImage(slot.prepared.canvas, slot.prepared.dx, slot.prepared.dy);
    }
    ctx.restore();

    continualRafId = requestAnimationFrame(tick);
  };

  continualRafId = requestAnimationFrame(tick);
}

function expandCompactItem(raw, theme) {
  return {
    objectNumber: raw.id,
    title: raw.t || "Untitled",
    artist: raw.a || "Unknown Artist",
    date: raw.d || "",
    institution: raw.m || INSTITUTION_CREDIT,
    sourceUrl: raw.u || "",
    type: "print",
    theme: theme.slug,
    themeLabel: theme.label,
    aspect: raw.r || null,
    calib: Array.isArray(raw.c) ? raw.c : null,
    images: {
      thumbnail: raw.s,
      display: raw.i,
      master: raw.x || raw.i,
    },
  };
}

async function ensureThemeLoaded(theme) {
  if (!theme) return false;
  if (theme.loaded) return true;
  if (theme.loadPromise) return theme.loadPromise;

  theme.loadPromise = fetch(theme.file)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((rawItems) => {
      const expanded = rawItems.map((raw) => expandCompactItem(raw, theme));
      theme.items = expanded;
      theme.seenIds = new Set(expanded.map((it) => it.objectNumber));
      theme.queue = shuffleCopy(expanded);
      theme.loaded = true;
      return true;
    })
    .catch(() => {
      theme.loadPromise = null;
      return false;
    });

  return theme.loadPromise;
}

function prefetchNextThemeChunk() {
  if (themeSets.length === 0) return;
  const upcoming = themeSets[themeIndex % themeSets.length];
  if (upcoming && !upcoming.loaded && !upcoming.loadPromise) {
    ensureThemeLoaded(upcoming);
  }
}

async function advanceContinualTheme() {
  if (themeSets.length === 0) return;
  const theme = themeSets[themeIndex % themeSets.length];
  themeIndex += 1;
  el.setIndicator.textContent = theme.label;
  await ensureThemeLoaded(theme);
  startContinualOnTheme(theme);
  prefetchNextThemeChunk();
}

function updateModeToggleUi() {
  if (!el.btnMode) return;
  const isContinual = appMode === "continual";
  el.btnMode.classList.toggle("is-continual", isContinual);
  el.btnMode.setAttribute("aria-pressed", String(isContinual));
  el.btnMode.setAttribute(
    "aria-label",
    isContinual
      ? "Continual mode. Switch to static mode."
      : "Static mode. Switch to continual morphing mode."
  );
  el.btnMode.title = isContinual
    ? "Continual mode — click for static"
    : "Static mode — click for continual";
}

function toggleMode() {
  if (appMode === "static") {
    appMode = "continual";
    updateModeToggleUi();
    const target = activeTheme || themeSets[0];
    ensureThemeLoaded(target).then(() => startContinualOnTheme(target));
  } else {
    appMode = "static";
    stopContinualLoop();
    el.canvas.dataset.mode = "static";
    updateModeToggleUi();
  }
}

function handleCanvasAdvance() {
  if (appMode === "continual") {
    advanceContinualTheme();
  } else {
    showNextSet();
  }
}

async function showNextSet() {
  if (themeSets.length === 0) return;

  renderToken += 1;
  const token = renderToken;
  window.clearTimeout(stampTimer);
  window.clearTimeout(prewarmTimer);
  window.clearTimeout(hdUpgradeTimer);
  stopContinualLoop();

  activeProfile = BASE_PROFILE;
  activeSetUpgraded = false;
  if (el.canvas.width !== activeProfile.canvasW || el.canvas.height !== activeProfile.canvasH) {
    el.canvas.width = activeProfile.canvasW;
    el.canvas.height = activeProfile.canvasH;
  }
  el.canvas.dataset.mode = "static";
  el.canvas.dataset.resTier = IS_MOBILE ? "mobile-fast" : "desktop-fast";

  // Instant clean clear in one click
  clearCanvas(ctx, activeProfile);
  stampedCount = 0;
  el.canvas.dataset.stampedCount = "0";

  let theme;
  let items;
  if (pendingNextSet && pendingNextSet.theme.loaded) {
    theme = pendingNextSet.theme;
    items = pendingNextSet.items;
    pendingNextSet = null;
    themeIndex += 1;
  } else {
    pendingNextSet = null;
    theme = themeSets[themeIndex % themeSets.length];
    themeIndex += 1;
    el.setIndicator.textContent = theme.label;
    await ensureThemeLoaded(theme);
    if (token !== renderToken) return;
    items = dealTwentyFourFromTheme(theme);
  }

  activeTheme = theme;
  activeItems = items;
  prefetchNextThemeChunk();
  activeLayouts = activeItems.map((item) => ({
    item,
    jitterXNorm: Math.random() * 2 - 1,
    jitterYNorm: Math.random() * 2 - 1,
  }));

  el.setIndicator.textContent = theme.label;
  if (el.btnSources) {
    el.btnSources.textContent = `Sources (${activeItems.length})`;
  }

  if (el.drawer.classList.contains("is-open")) {
    renderAttributionList();
  }

  // Load 16 images in parallel, automatically replacing tonal/aspect outliers
  const readyQueue = [];
  let pendingRequests = 0;
  let replacementBudget = 8;
  let isPumping = false;

  const enqueueItem = (layout) => {
    pendingRequests += 1;
    loadCorsImage(getCompositeUrl(layout.item, activeProfile.iiifSize), "high").then((img) => {
      pendingRequests = Math.max(0, pendingRequests - 1);
      if (token !== renderToken) return;
      const hasCalib = Array.isArray(layout.item?.calib) && layout.item.calib.length >= 3;
      const rejected = !img || (!hasCalib && analyzePrintMetrics(img, theme).reject);
      if (rejected) {
        if (replacementBudget > 0) {
          replacementBudget -= 1;
          const spare = pullOneFromTheme(theme);
          if (spare) {
            const spareLayout = {
              item: spare,
              jitterXNorm: Math.random() * 2 - 1,
              jitterYNorm: Math.random() * 2 - 1,
            };
            activeLayouts.push(spareLayout);
            enqueueItem(spareLayout);
          }
        }
        if (pendingRequests === 0 && readyQueue.length === 0) {
          prewarmNextSet();
          scheduleHdUpgradeIfNeeded();
        }
        return;
      }
      readyQueue.push({ img, layout });
      if (!isPumping) {
        pumpNextStamp();
      }
    });
  };

  const pumpNextStamp = () => {
    if (token !== renderToken) return;
    if (readyQueue.length === 0) {
      isPumping = false;
      if (pendingRequests === 0) {
        prewarmNextSet();
        scheduleHdUpgradeIfNeeded();
      }
      return;
    }

    isPumping = true;
    const entry = readyQueue.shift();
    requestAnimationFrame(() => {
      if (token !== renderToken) return;
      if (entry?.img && stampedCount < SET_SIZE) {
        const ok = stampPrintOntoContext(
          entry.img,
          ctx,
          activeProfile,
          entry.layout.jitterXNorm,
          entry.layout.jitterYNorm,
          theme,
          entry.layout.item
        );
        if (ok) {
          stampedCount += 1;
          el.canvas.dataset.stampedCount = String(stampedCount);
        }
      }
      // Hold isPumping during the cooldown so cached images always stamp one-by-one
      stampTimer = window.setTimeout(pumpNextStamp, STAMP_INTERVAL_MS);
    });
  };

  activeLayouts.forEach(enqueueItem);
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
  scheduleHdUpgradeIfNeeded();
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
  handleCanvasAdvance();
});

el.surface.addEventListener("keydown", (e) => {
  if (e.code === "Space" || e.code === "Enter") {
    e.preventDefault();
    handleCanvasAdvance();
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
    handleCanvasAdvance();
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

let isDarkMode = false;
try {
  isDarkMode = localStorage.getItem("palimpsest-theme") === "dark";
} catch {
  isDarkMode = false;
}

function applyDarkMode() {
  document.body.classList.toggle("is-dark", isDarkMode);
  if (!el.btnTheme) return;
  el.btnTheme.classList.toggle("is-dark", isDarkMode);
  el.btnTheme.setAttribute("aria-pressed", String(isDarkMode));
  el.btnTheme.setAttribute(
    "aria-label",
    isDarkMode ? "Dark mode. Switch to light mode." : "Light mode. Switch to dark mode."
  );
  el.btnTheme.title = isDarkMode
    ? "Dark mode — click for light"
    : "Light mode — click for dark";
}

function toggleDarkMode() {
  isDarkMode = !isDarkMode;
  try {
    localStorage.setItem("palimpsest-theme", isDarkMode ? "dark" : "light");
  } catch {
    // Ignore storage failures
  }
  applyDarkMode();
}

applyDarkMode();

el.btnMode?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleMode();
});

el.btnTheme?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleDarkMode();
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

function trickleLoadRemainingThemes(startIdx = 1) {
  let idx = startIdx;
  const loadNext = () => {
    if (idx >= themeSets.length) return;
    const theme = themeSets[idx];
    idx += 1;
    const scheduleNext = () => {
      if (idx < themeSets.length) {
        if ("requestIdleCallback" in window) {
          window.requestIdleCallback(() => window.setTimeout(loadNext, 900), { timeout: 3000 });
        } else {
          window.setTimeout(loadNext, 1200);
        }
      }
    };
    if (theme.loaded || theme.loadPromise) {
      scheduleNext();
    } else {
      ensureThemeLoaded(theme).finally(scheduleNext);
    }
  };
  window.setTimeout(loadNext, 1200);
}

async function init() {
  const res = await fetch("./data/index.json");
  const idx = await res.json();
  const themeDefs = idx.themes || [];

  themeSets = themeDefs.map((t) => ({
    slug: t.slug,
    label: t.label,
    file: t.file,
    nextPageUrl: t.nextPageUrl || null,
    aspectMin: t.aspectMin || null,
    aspectMax: t.aspectMax || null,
    targetCy: t.targetCy || 0.49,
    isFetching: false,
    loaded: false,
    loadPromise: null,
    items: [],
    seenIds: new Set(),
    queue: [],
  }));

  updateModeToggleUi();
  if (themeSets.length > 0) {
    await ensureThemeLoaded(themeSets[0]);
    handleCanvasAdvance();
    trickleLoadRemainingThemes(1);
  }
}

init();
