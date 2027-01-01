import {
  ASSET_MANIFEST,
  type ChromaKeyMode,
  type Phase1AssetSheetDef,
} from '../data/AssetManifest';
import { PlatformBridge } from '../platform/PlatformBridge';

export interface SpriteBounds {
  /** Sheet-relative source X */
  sx: number;
  /** Sheet-relative source Y */
  sy: number;
  /** Tight opaque width */
  sw: number;
  /** Tight opaque height */
  sh: number;
  /** Cell-relative offset X from cell left */
  cellOx: number;
  /** Cell-relative offset Y from cell top */
  cellOy: number;
  /** Trimmed-relative X center of grounded pixels in the bottom 20% of sprite height */
  footCenterX: number;
  /** True when the cell contained at least one valid cluster pixel */
  valid: boolean;
}

export interface LanternGeometry {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  footOffsetX: number;
  splitX: number;
  bulbCenterX: number;
  hookX: number;
  hookY: number;
}

export interface ProcessedSheet {
  def: Phase1AssetSheetDef;
  canvas: HTMLCanvasElement;
  cellW: number;
  cellH: number;
  isFallback: boolean;
  /** Indexed by row * cols + col */
  bounds: SpriteBounds[];
}

type ReadyListener = () => void;

const CONCURRENCY = 6;
const MAX_RETRIES = 2;
const MIN_CLUSTER_PIXELS = 24;

function applyChromaKey(
  data: Uint8ClampedArray,
  mode: ChromaKeyMode,
  sheetKey?: string
): void {
  if (mode === 'alpha') return;

  if (mode === '#00FF00') {
    const isWaterVfx =
      sheetKey === 'ocean_surface_anim' || sheetKey === 'ocean_water_vfx';
    const tightDespill = sheetKey === 'props_campfire_lights';
    const hardG = tightDespill ? 130 : 135;
    const hardDom = tightDespill ? 40 : 52;
    const softG = tightDespill ? 100 : 105;
    const softDom = tightDespill ? 15 : 22;
    const softRange = hardDom - softDom;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const maxRB = r > b ? r : b;
      const dom = g - maxRB;
      if (g > hardG && dom > hardDom) {
        data[i + 3] = 0;
      } else if (g > softG && dom > softDom) {
        const alpha = Math.round(255 * (1 - (dom - softDom) / softRange));
        data[i + 3] = alpha < 0 ? 0 : alpha > 255 ? 255 : alpha;
        if (isWaterVfx) {
          // Shift green spill cleanly into ice-blue so cyan webs & white sparkles stay crisp
          const nextB = b > g ? b : g;
          const nextG = g < (r > nextB ? r : nextB) ? g : (r > nextB ? r : nextB);
          data[i + 1] = nextG;
          data[i + 2] = nextB;
        } else {
          data[i + 1] = maxRB;
        }
      }
    }
    return;
  }

  // '#FF00FF'
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const minRB = r < b ? r : b;
    const dom = minRB - g;
    if (dom > 52) {
      data[i + 3] = 0;
    } else if (dom > 22) {
      const alpha = Math.round(255 * (1 - (dom - 22) / 30));
      data[i + 3] = alpha < 0 ? 0 : alpha > 255 ? 255 : alpha;
      const cap = Math.min(255, g + 16);
      if (r > cap) data[i] = cap;
      if (b > cap) data[i + 2] = cap;
    }
  }
}

/**
 * Computes tight opaque bounding box for a single cell using pixels with alpha >= 128,
 * ignoring detached connected components smaller than MIN_CLUSTER_PIXELS so stray
 * corner stars or specks never shift frame anchors.
 */
function computeCellBounds(
  data: Uint8ClampedArray,
  sheetWidth: number,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  skipClusterFilter: boolean
): SpriteBounds {
  if (skipClusterFilter) {
    return {
      sx: cellX,
      sy: cellY,
      sw: cellW,
      sh: cellH,
      cellOx: 0,
      cellOy: 0,
      footCenterX: cellW * 0.5,
      valid: true,
    };
  }

  const total = cellW * cellH;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  let minX = cellW;
  let minY = cellH;
  let maxX = -1;
  let maxY = -1;

  // Also track fallback bounds in case every component is tiny
  let rawMinX = cellW;
  let rawMinY = cellH;
  let rawMaxX = -1;
  let rawMaxY = -1;

  for (let ly = 0; ly < cellH; ly++) {
    const sy = cellY + ly;
    for (let lx = 0; lx < cellW; lx++) {
      const idx = ly * cellW + lx;
      if (visited[idx]) continue;
      const alpha = data[(sy * sheetWidth + (cellX + lx)) * 4 + 3];
      if (alpha < 128) continue;

      // BFS 4-connected component
      let head = 0;
      let tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;

      let cMinX = lx;
      let cMinY = ly;
      let cMaxX = lx;
      let cMaxY = ly;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % cellW;
        const cy = (cur - cx) / cellW;

        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;

        if (cx > 0) {
          const n = cur - 1;
          if (!visited[n] && data[((cellY + cy) * sheetWidth + (cellX + cx - 1)) * 4 + 3] >= 128) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cx + 1 < cellW) {
          const n = cur + 1;
          if (!visited[n] && data[((cellY + cy) * sheetWidth + (cellX + cx + 1)) * 4 + 3] >= 128) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy > 0) {
          const n = cur - cellW;
          if (!visited[n] && data[((cellY + cy - 1) * sheetWidth + (cellX + cx)) * 4 + 3] >= 128) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy + 1 < cellH) {
          const n = cur + cellW;
          if (!visited[n] && data[((cellY + cy + 1) * sheetWidth + (cellX + cx)) * 4 + 3] >= 128) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      if (cMinX < rawMinX) rawMinX = cMinX;
      if (cMinY < rawMinY) rawMinY = cMinY;
      if (cMaxX > rawMaxX) rawMaxX = cMaxX;
      if (cMaxY > rawMaxY) rawMaxY = cMaxY;

      if (tail >= MIN_CLUSTER_PIXELS) {
        if (cMinX < minX) minX = cMinX;
        if (cMinY < minY) minY = cMinY;
        if (cMaxX > maxX) maxX = cMaxX;
        if (cMaxY > maxY) maxY = cMaxY;
      }
    }
  }

  if (maxX < 0) {
    if (rawMaxX >= 0) {
      const sw = rawMaxX - rawMinX + 1;
      const sh = rawMaxY - rawMinY + 1;
      return {
        sx: cellX + rawMinX,
        sy: cellY + rawMinY,
        sw,
        sh,
        cellOx: rawMinX,
        cellOy: rawMinY,
        footCenterX: sw * 0.5,
        valid: true,
      };
    }
    return {
      sx: cellX,
      sy: cellY,
      sw: 1,
      sh: 1,
      cellOx: 0,
      cellOy: 0,
      footCenterX: 0.5,
      valid: false,
    };
  }

  const sw = maxX - minX + 1;
  const sh = maxY - minY + 1;

  // Compute footCenterX using ONLY opaque pixels (alpha >= 128) in the bottom 20% of sprite height
  const footStartY = maxY - Math.floor(sh * 0.2);
  let footMinX = maxX;
  let footMaxX = minX;
  let foundFoot = false;
  for (let ly = footStartY; ly <= maxY; ly++) {
    const sy = cellY + ly;
    for (let lx = minX; lx <= maxX; lx++) {
      if (data[(sy * sheetWidth + (cellX + lx)) * 4 + 3] >= 128) {
        if (lx < footMinX) footMinX = lx;
        if (lx > footMaxX) footMaxX = lx;
        foundFoot = true;
      }
    }
  }
  const footCenterX = foundFoot ? (footMinX + footMaxX + 1) * 0.5 - minX : sw * 0.5;

  return {
    sx: cellX + minX,
    sy: cellY + minY,
    sw,
    sh,
    cellOx: minX,
    cellOy: minY,
    footCenterX,
    valid: true,
  };
}

function createFallbackSheet(def: Phase1AssetSheetDef): ProcessedSheet {
  const w = def.cols * def.cellW;
  const h = def.rows * def.cellH;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const bounds: SpriteBounds[] = [];

  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    for (let r = 0; r < def.rows; r++) {
      for (let c = 0; c < def.cols; c++) {
        const cx = c * def.cellW;
        const cy = r * def.cellH;
        if (def.chromaKey === 'alpha') {
          ctx.fillStyle = def.fallbackColor;
          ctx.fillRect(cx, cy, def.cellW, def.cellH);
          ctx.fillStyle = 'rgba(255,255,255,0.08)';
          ctx.fillRect(cx + 2, cy + 2, def.cellW - 4, 2);
          ctx.fillRect(cx + 2, cy + 2, 2, def.cellH - 4);
        } else {
          ctx.fillStyle = def.fallbackColor;
          const padX = Math.floor(def.cellW * 0.25);
          const padY = Math.floor(def.cellH * 0.2);
          ctx.fillRect(cx + padX, cy + padY, def.cellW - padX * 2, def.cellH - padY * 2);
          ctx.strokeStyle = 'rgba(0,0,0,0.35)';
          ctx.strokeRect(
            cx + padX + 0.5,
            cy + padY + 0.5,
            def.cellW - padX * 2 - 1,
            def.cellH - padY * 2 - 1
          );
        }
        bounds.push({
          sx: cx,
          sy: cy,
          sw: def.cellW,
          sh: def.cellH,
          cellOx: 0,
          cellOy: 0,
          footCenterX: def.cellW * 0.5,
          valid: true,
        });
      }
    }
  }

  return {
    def,
    canvas,
    cellW: def.cellW,
    cellH: def.cellH,
    isFallback: true,
    bounds,
  };
}

function loadImageWithRetry(src: string, retries: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const attempt = (remaining: number) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => {
        if (remaining > 0) {
          setTimeout(() => attempt(remaining - 1), 150 * (MAX_RETRIES - remaining + 1));
        } else {
          reject(new Error(`Failed to load sprite sheet: ${src}`));
        }
      };
      img.src = src;
    };
    attempt(retries);
  });
}

function processLoadedImage(def: Phase1AssetSheetDef, img: HTMLImageElement): ProcessedSheet {
  const width = img.naturalWidth || def.cols * def.cellW;
  const height = img.naturalHeight || def.rows * def.cellH;
  const cellW = Math.floor(width / def.cols);
  const cellH = Math.floor(height / def.rows);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return createFallbackSheet(def);
  }

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0);

  const imgData = ctx.getImageData(0, 0, width, height);
  applyChromaKey(imgData.data, def.chromaKey, def.key);
  if (def.chromaKey !== 'alpha') {
    ctx.putImageData(imgData, 0, 0);
  }

  const bounds: SpriteBounds[] = [];
  const skipClusterFilter =
    def.chromaKey === 'alpha' ||
    def.key === 'ocean_surface_anim' ||
    def.key === 'ocean_water_vfx';
  for (let r = 0; r < def.rows; r++) {
    for (let c = 0; c < def.cols; c++) {
      bounds.push(
        computeCellBounds(
          imgData.data,
          width,
          c * cellW,
          r * cellH,
          cellW,
          cellH,
          skipClusterFilter
        )
      );
    }
  }

  return {
    def,
    canvas,
    cellW,
    cellH,
    isFallback: false,
    bounds,
  };
}

class SpriteProcessorImpl {
  private readonly sheets = new Map<string, ProcessedSheet>();
  private readonly dataUrlCache = new Map<string, string>();
  private readonly readyListeners = new Set<ReadyListener>();
  private lanternGeometry: LanternGeometry | null = null;
  private ready = false;
  private loadingPromise: Promise<void> | null = null;
  private loadedCount = 0;
  private totalCount = ASSET_MANIFEST.length;

  constructor() {
    // Seed procedural fallback sheets immediately so rendering works from frame 1
    for (const def of ASSET_MANIFEST) {
      this.sheets.set(def.key, createFallbackSheet(def));
    }
  }

  public startLoading(): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = this.runQueue();
    return this.loadingPromise;
  }

  private async runQueue(): Promise<void> {
    const queue = [...ASSET_MANIFEST];
    this.totalCount = queue.length;
    this.loadedCount = 0;

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const index = cursor++;
        const def = queue[index];
        try {
          const img = await loadImageWithRetry(def.src, MAX_RETRIES);
          const processed = processLoadedImage(def, img);
          this.sheets.set(def.key, processed);
          if (def.key === 'props_campfire_lights') {
            this.lanternGeometry = this.computeLanternGeometry(processed);
          }
          // Clear any cached fallback data-URLs for this sheet
          for (const k of Array.from(this.dataUrlCache.keys())) {
            if (k.startsWith(`${def.key}:`)) {
              this.dataUrlCache.delete(k);
            }
          }
        } catch (err) {
          console.warn('[SpriteProcessor]', err);
          // Fallback already seeded in map
        } finally {
          this.loadedCount += 1;
          PlatformBridge.setLoadingProgress(this.loadedCount / Math.max(1, this.totalCount));
        }
      }
    };

    const workers: Promise<void>[] = [];
    const count = Math.min(CONCURRENCY, queue.length);
    for (let i = 0; i < count; i++) {
      workers.push(worker());
    }

    await Promise.all(workers);
    this.ready = true;
    for (const listener of this.readyListeners) {
      listener();
    }
  }

  public isReady(): boolean {
    return this.ready;
  }

  public getLoadProgress(): number {
    return this.totalCount > 0 ? this.loadedCount / this.totalCount : 1;
  }

  public onReady(listener: ReadyListener): () => void {
    this.readyListeners.add(listener);
    if (this.ready) {
      listener();
    }
    return () => {
      this.readyListeners.delete(listener);
    };
  }

  public getSheet(key: string): ProcessedSheet | undefined {
    return this.sheets.get(key);
  }

  public getBounds(key: string, col: number, row: number): SpriteBounds {
    const sheet = this.sheets.get(key);
    if (!sheet) {
      return {
        sx: 0,
        sy: 0,
        sw: 1,
        sh: 1,
        cellOx: 0,
        cellOy: 0,
        footCenterX: 0.5,
        valid: false,
      };
    }
    const c = Math.max(0, Math.min(sheet.def.cols - 1, Math.floor(col)));
    const r = Math.max(0, Math.min(sheet.def.rows - 1, Math.floor(row)));
    return sheet.bounds[r * sheet.def.cols + c];
  }

  /**
   * Draws a cluster-trimmed sprite cell scaled uniformly around an anchor point.
   * alignX: 0 = left, 0.5 = center, 1 = right
   * alignY: 0 = top, 0.5 = center, 1 = bottom
   * When sheet.def.alignMode === 'foot-bottom' and alignX === 0.5 && alignY === 1,
   * aligns the sprite's grounded footCenterX directly onto anchorX so poles/trunks never slide.
   */
  public drawTrimmedUniform(
    ctx: CanvasRenderingContext2D,
    key: string,
    col: number,
    row: number,
    anchorX: number,
    anchorY: number,
    scale: number,
    alignX = 0.5,
    alignY = 1,
    flipX = false
  ): { dw: number; dh: number; dx: number; dy: number } {
    const sheet = this.sheets.get(key);
    if (!sheet) return { dw: 0, dh: 0, dx: anchorX, dy: anchorY };

    const b = this.getBounds(key, col, row);
    if (!b.valid) return { dw: 0, dh: 0, dx: anchorX, dy: anchorY };

    const dw = Math.max(1, Math.round(b.sw * scale));
    const dh = Math.max(1, Math.round(b.sh * scale));
    const useFootCenter =
      sheet.def.alignMode === 'foot-bottom' && alignX === 0.5 && alignY === 1;
    const pivotOffsetX = useFootCenter ? b.footCenterX * scale : dw * alignX;
    const dx = Math.round(anchorX - pivotOffsetX);
    const dy = Math.round(anchorY - dh * alignY);

    if (flipX) {
      ctx.save();
      ctx.translate(Math.round(anchorX), dy);
      ctx.scale(-1, 1);
      ctx.drawImage(sheet.canvas, b.sx, b.sy, b.sw, b.sh, -Math.round(pivotOffsetX), 0, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(sheet.canvas, b.sx, b.sy, b.sw, b.sh, dx, dy, dw, dh);
    }

    return { dw, dh, dx, dy };
  }

  /**
   * Draws a full un-trimmed sprite cell to a destination rectangle.
   */
  public drawCell(
    ctx: CanvasRenderingContext2D,
    key: string,
    col: number,
    row: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    flipX = false
  ): void {
    const sheet = this.sheets.get(key);
    if (!sheet) return;
    const c = Math.max(0, Math.min(sheet.def.cols - 1, Math.floor(col)));
    const r = Math.max(0, Math.min(sheet.def.rows - 1, Math.floor(row)));
    const rx = Math.round(dx);
    const ry = Math.round(dy);
    const rw = Math.round(dw);
    const rh = Math.round(dh);
    if (flipX) {
      ctx.save();
      ctx.translate(rx + rw, ry);
      ctx.scale(-1, 1);
      ctx.drawImage(sheet.canvas, c * sheet.cellW, r * sheet.cellH, sheet.cellW, sheet.cellH, 0, 0, rw, rh);
      ctx.restore();
    } else {
      ctx.drawImage(sheet.canvas, c * sheet.cellW, r * sheet.cellH, sheet.cellW, sheet.cellH, rx, ry, rw, rh);
    }
  }

  /**
   * Returns raw ImageData for a single un-trimmed sprite cell (or null if unavailable).
   */
  public getCellImageData(key: string, col: number, row: number): ImageData | null {
    const sheet = this.sheets.get(key);
    if (!sheet) return null;
    const c = Math.max(0, Math.min(sheet.def.cols - 1, Math.floor(col)));
    const r = Math.max(0, Math.min(sheet.def.rows - 1, Math.floor(row)));
    const ctx = sheet.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    return ctx.getImageData(c * sheet.cellW, r * sheet.cellH, sheet.cellW, sheet.cellH);
  }

  /**
   * Exports a crisp chroma-keyed PNG data URL for a sprite cell (optionally trimmed
   * to cluster-filtered opaque bounds and centered inside a square canvas).
   */
  public getCellDataUrl(key: string, col: number, row: number, trim = true): string | null {
    const cacheKey = `${key}:${col}:${row}:${trim ? 1 : 0}`;
    const cached = this.dataUrlCache.get(cacheKey);
    if (cached) return cached;

    const sheet = this.sheets.get(key);
    if (!sheet) return null;
    const c = Math.max(0, Math.min(sheet.def.cols - 1, Math.floor(col)));
    const r = Math.max(0, Math.min(sheet.def.rows - 1, Math.floor(row)));

    const out = document.createElement('canvas');
    if (trim) {
      const b = this.getBounds(key, c, r);
      if (!b.valid) return null;
      const side = Math.max(b.sw, b.sh);
      out.width = side;
      out.height = side;
      const octx = out.getContext('2d');
      if (!octx) return null;
      octx.imageSmoothingEnabled = false;
      const ox = Math.floor((side - b.sw) / 2);
      const oy = Math.floor((side - b.sh) / 2);
      octx.drawImage(sheet.canvas, b.sx, b.sy, b.sw, b.sh, ox, oy, b.sw, b.sh);
    } else {
      out.width = sheet.cellW;
      out.height = sheet.cellH;
      const octx = out.getContext('2d');
      if (!octx) return null;
      octx.imageSmoothingEnabled = false;
      octx.drawImage(
        sheet.canvas,
        c * sheet.cellW,
        r * sheet.cellH,
        sheet.cellW,
        sheet.cellH,
        0,
        0,
        sheet.cellW,
        sheet.cellH
      );
    }

    const url = out.toDataURL('image/png');
    if (!sheet.isFallback) {
      this.dataUrlCache.set(cacheKey, url);
    }
    return url;
  }

  private computeLanternGeometry(sheet: ProcessedSheet): LanternGeometry | null {
    const b = sheet.bounds[1 * sheet.def.cols + 0]; // row=1, col=0
    if (!b || !b.valid) return null;

    const ctx = sheet.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const { sx, sy, sw, sh } = b;
    const data = ctx.getImageData(sx, sy, sw, sh).data;
    const isOpaque = (lx: number, ly: number): boolean =>
      data[(ly * sw + lx) * 4 + 3] >= 128;

    // 1. Find splitX (air gap between vertical pole and hanging bulb)
    const scanXStart = Math.floor(sw * 0.28);
    const scanXEnd = Math.floor(sw * 0.65);
    const scanYStart = Math.floor(sh * 0.45);
    const scanYEnd = Math.floor(sh * 0.95);
    let splitX = Math.round(sw * 0.44);
    let minColOpaque = Infinity;
    for (let x = scanXStart; x <= scanXEnd; x++) {
      let count = 0;
      for (let y = scanYStart; y <= scanYEnd; y++) {
        if (isOpaque(x, y)) count++;
      }
      if (count < minColOpaque) {
        minColOpaque = count;
        splitX = x;
      }
    }

    // 2. Find bulbCenterX (horizontal midpoint of opaque pixels in x >= splitX, y >= 0.45*sh)
    let bMinX = sw;
    let bMaxX = -1;
    for (let y = scanYStart; y < sh; y++) {
      for (let x = splitX; x < sw; x++) {
        if (isOpaque(x, y)) {
          if (x < bMinX) bMinX = x;
          if (x > bMaxX) bMaxX = x;
        }
      }
    }
    const bulbCenterX =
      bMaxX >= bMinX ? Math.round((bMinX + bMaxX) * 0.5) : Math.round((splitX + sw) * 0.5);

    // 3. Find hookY & hookX (ignoring diagonal wooden brace by restricting x around bulbCenterX)
    const hx0 = Math.max(splitX, bulbCenterX - 6);
    const hx1 = Math.min(sw - 1, bulbCenterX + 6);
    const hy0 = Math.floor(sh * 0.15);
    const hy1 = Math.floor(sh * 0.55);
    let hookY = Math.round(sh * 0.34);
    let minRowWidth = Infinity;
    for (let y = hy0; y <= hy1; y++) {
      let count = 0;
      for (let x = hx0; x <= hx1; x++) {
        if (isOpaque(x, y)) count++;
      }
      if (count > 0 && count < minRowWidth) {
        minRowWidth = count;
        hookY = y;
      }
    }

    return {
      sx,
      sy,
      sw,
      sh,
      footOffsetX: b.footCenterX,
      splitX,
      bulbCenterX,
      hookX: bulbCenterX,
      hookY,
    };
  }

  public getLanternGeometry(): LanternGeometry | null {
    if (this.lanternGeometry) return this.lanternGeometry;
    const sheet = this.sheets.get('props_campfire_lights');
    if (!sheet || sheet.isFallback) return null;
    this.lanternGeometry = this.computeLanternGeometry(sheet);
    return this.lanternGeometry;
  }
}

export const SpriteProcessor = new SpriteProcessorImpl();
