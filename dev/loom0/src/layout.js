/* LOOM-0 M3 · 响应式与移动端布局
 * 按视口给出面板编排、触控命中区与字号缩放；纯函数，无 DOM 依赖，可单测。
 */

export const BREAKPOINTS = { mobileMax: 639, tabletMax: 1023 };
export const MIN_TOUCH_PX = 44;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

export function layoutFor(width, height) {
  const w = Math.max(240, Math.floor(width));
  const h = Math.max(320, Math.floor(height));
  const device = w <= BREAKPOINTS.mobileMax ? 'mobile' : w <= BREAKPOINTS.tabletMax ? 'tablet' : 'desktop';

  if (device === 'mobile') {
    const topbar = 48;
    const gatePad = Math.round(clamp(h * 0.2, 112, 168));
    const timelineCollapsed = 40;
    const stageH = Math.max(120, h - topbar - gatePad - timelineCollapsed);
    return {
      device, width: w, height: h,
      grid: { cols: 1, rows: 4 },
      panels: [
        { id: 'topbar', dock: 'top', x: 0, y: 0, w, h: topbar, visible: true },
        { id: 'stage', dock: 'main', x: 0, y: topbar, w, h: stageH, visible: true },
        { id: 'gatePad', dock: 'bottom', x: 0, y: topbar + stageH, w, h: gatePad, visible: true },
        { id: 'timeline', dock: 'bottom', x: 0, y: topbar + stageH + gatePad, w, h: timelineCollapsed, visible: true, collapsible: true },
        { id: 'inspector', dock: 'sheet', x: 0, y: topbar, w, h: stageH, visible: false, collapsible: true }
      ],
      touch: { minHitPx: 48, spacingPx: 10, gateKeyMinPx: 56 },
      fontScale: w < 360 ? 0.95 : 1,
      timelineMode: 'collapsed-bar'
    };
  }

  if (device === 'tablet') {
    const topbar = 52;
    const timeline = Math.round(clamp(h * 0.18, 96, 150));
    const inspectorW = Math.round(clamp(w * 0.34, 240, 320));
    const stageW = w - inspectorW;
    const stageH = Math.max(200, h - topbar - timeline);
    return {
      device, width: w, height: h,
      grid: { cols: 2, rows: 3 },
      panels: [
        { id: 'topbar', dock: 'top', x: 0, y: 0, w, h: topbar, visible: true },
        { id: 'stage', dock: 'main', x: 0, y: topbar, w: stageW, h: stageH, visible: true },
        { id: 'inspector', dock: 'right', x: stageW, y: topbar, w: inspectorW, h: stageH, visible: true },
        { id: 'gatePad', dock: 'stage-overlay', x: 0, y: topbar + stageH - 96, w: stageW, h: 96, visible: true },
        { id: 'timeline', dock: 'bottom', x: 0, y: topbar + stageH, w, h: timeline, visible: true }
      ],
      touch: { minHitPx: 44, spacingPx: 8, gateKeyMinPx: 52 },
      fontScale: 1,
      timelineMode: 'full-bar'
    };
  }

  const topbar = 56, timeline = 132, inspectorW = 320;
  const stageW = w - inspectorW;
  const stageH = Math.max(260, h - topbar - timeline);
  return {
    device, width: w, height: h,
    grid: { cols: 3, rows: 3 },
    panels: [
      { id: 'topbar', dock: 'top', x: 0, y: 0, w, h: topbar, visible: true },
      { id: 'stage', dock: 'main', x: 0, y: topbar, w: stageW, h: stageH, visible: true },
      { id: 'gatePad', dock: 'stage-overlay', x: 16, y: topbar + stageH - 104, w: 480, h: 88, visible: true },
      { id: 'inspector', dock: 'right', x: stageW, y: topbar, w: inspectorW, h: stageH, visible: true },
      { id: 'timeline', dock: 'bottom', x: 0, y: topbar + stageH, w, h: timeline, visible: true }
    ],
    touch: { minHitPx: 36, spacingPx: 8, gateKeyMinPx: 44 },
    fontScale: 1,
    timelineMode: 'full-bar'
  };
}

export function cssVarsFor(layout) {
  const hit = layout.touch.minHitPx;
  const key = layout.touch.gateKeyMinPx;
  return [
    `--app-w:${layout.width}px`,
    `--app-h:${layout.height}px`,
    `--hit-min:${hit}px`,
    `--gate-key:${key}px`,
    `--font-scale:${layout.fontScale}`,
    `--safe-bottom:${layout.device === 'mobile' ? 16 : 8}px`
  ].join(';');
}

/* 触控目标审计：所有可点击面板/按键满足最小命中 */
export function auditTouchTargets(layout) {
  const errs = [];
  if (layout.device === 'mobile' && layout.touch.minHitPx < MIN_TOUCH_PX) errs.push(`移动端最小命中 ${layout.touch.minHitPx} < ${MIN_TOUCH_PX}`);
  if (layout.touch.gateKeyMinPx < layout.touch.minHitPx) errs.push('门键小于最小命中区');
  const stage = layout.panels.find(p => p.id === 'stage');
  if (!stage || stage.w < 200 || stage.h < 120) errs.push('舞台可视区域过小');
  // 面板不重叠（同一坐标层：忽略 stage-overlay 与 sheet）
  const flats = layout.panels.filter(p => p.visible && p.dock !== 'stage-overlay');
  for (let i = 0; i < flats.length; i++) for (let j = i + 1; j < flats.length; j++) {
    const a = flats[i], b = flats[j];
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    if (overlap) errs.push(`面板重叠：${a.id} × ${b.id}`);
  }
  return { ok: errs.length === 0, errors: errs };
}
