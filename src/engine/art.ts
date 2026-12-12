import * as THREE from "three";

function rng(seed: number) {
  let s = seed * 9301 + 49297;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

const PALETTES = [
  ["#f4e9cf", "#e63946", "#1d3557", "#f1c453", "#2a9d8f", "#111111"],
  ["#10172a", "#ff6b6b", "#ffd93d", "#6bcB77", "#4d96ff", "#f8f8f8"],
  ["#efe6d8", "#c1121f", "#003049", "#fdb833", "#669bbc", "#222222"],
  ["#1b1b2f", "#e94560", "#0f3460", "#f9a826", "#53d8fb", "#f5f5f5"],
  ["#f7f3e8", "#7b2cbf", "#ff9e00", "#00b4d8", "#ef476f", "#101010"],
];

/** Kandinsky-inspired abstract painting, deterministic per index */
export function generativePainting(index: number, w = 1024, h = 768): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const r = rng(index + 3);
  const pal = PALETTES[index % PALETTES.length];
  const grd = g.createLinearGradient(0, 0, w, h);
  grd.addColorStop(0, pal[0]);
  grd.addColorStop(1, pal[(1 + index) % 5 === 0 ? 4 : 0]);
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h);
  g.globalAlpha = 0.18;
  for (let i = 0; i < 40; i++) {
    g.fillStyle = pal[1 + Math.floor(r() * 4)];
    g.beginPath();
    g.arc(r() * w, r() * h, 30 + r() * 120, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  // big circles with rings
  for (let i = 0; i < 5; i++) {
    const x = r() * w,
      y = r() * h,
      R = 50 + r() * 140;
    for (let k = 0; k < 5; k++) {
      g.fillStyle = pal[1 + ((i + k) % 4)];
      g.globalAlpha = 0.85;
      g.beginPath();
      g.arc(x, y, R * (1 - k * 0.19), 0, Math.PI * 2);
      g.fill();
    }
  }
  g.globalAlpha = 1;
  // triangles
  for (let i = 0; i < 6; i++) {
    g.fillStyle = pal[1 + Math.floor(r() * 4)];
    g.globalAlpha = 0.9;
    g.beginPath();
    const x = r() * w,
      y = r() * h,
      s = 60 + r() * 150;
    g.moveTo(x, y);
    g.lineTo(x + s, y + (r() - 0.5) * s);
    g.lineTo(x + (r() - 0.5) * s, y + s);
    g.closePath();
    g.fill();
  }
  g.globalAlpha = 1;
  // lines & arcs
  g.strokeStyle = pal[5];
  g.lineCap = "round";
  for (let i = 0; i < 16; i++) {
    g.lineWidth = 1 + r() * 7;
    g.beginPath();
    const x = r() * w,
      y = r() * h;
    if (r() > 0.5) {
      g.moveTo(x, y);
      g.lineTo(x + (r() - 0.5) * 600, y + (r() - 0.5) * 400);
    } else {
      g.arc(x, y, 40 + r() * 200, r() * 6, r() * 6 + 1 + r() * 3);
    }
    g.stroke();
  }
  // checker accent
  const cx = r() * (w - 160),
    cy = r() * (h - 160);
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 6; j++) {
      g.fillStyle = (i + j) % 2 ? pal[5] : pal[0];
      g.fillRect(cx + i * 24, cy + j * 24, 24, 24);
    }
  return c;
}

export function canvasTexture(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

export function wrapText(g: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (g.measureText(t).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Writing-board content (handwritten marker look) */
export function boardCanvas(title: string, lines: string[], w = 1024, h = 640): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fbfbf8";
  g.fillRect(0, 0, w, h);
  const sheen = g.createLinearGradient(0, 0, w, h);
  sheen.addColorStop(0, "rgba(255,255,255,0.0)");
  sheen.addColorStop(0.5, "rgba(190,200,215,0.12)");
  sheen.addColorStop(1, "rgba(255,255,255,0.0)");
  g.fillStyle = sheen;
  g.fillRect(0, 0, w, h);
  g.direction = "rtl";
  g.textAlign = "center";
  g.fillStyle = "#1b3a8a";
  g.font = `bold ${Math.round(h * 0.13)}px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(title, w / 2, h * 0.19);
  g.strokeStyle = "#c1272d";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(w * 0.22, h * 0.26);
  g.bezierCurveTo(w * 0.4, h * 0.22, w * 0.6, h * 0.3, w * 0.78, h * 0.25);
  g.stroke();
  g.fillStyle = "#1c1c1c";
  const size = Math.round(h * 0.085);
  g.font = `${size}px "Segoe UI", Tahoma, Arial, sans-serif`;
  let y = h * 0.4;
  for (const l of lines) {
    for (const sub of wrapText(g, l, w * 0.84)) {
      g.fillText(sub, w / 2, y);
      y += size * 1.45;
    }
  }
  g.fillStyle = "#c1272d";
  g.font = `${size}px sans-serif`;
  g.fillText("♥", w / 2, h * 0.93);
  return c;
}

export function bannerCanvas(l1: string, l2: string, fg: string, bg: string): HTMLCanvasElement {
  const w = 2048,
    h = 360;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, "#6d0a26");
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = fg;
  g.lineWidth = 6;
  g.strokeRect(14, 14, w - 28, h - 28);
  g.fillStyle = fg;
  g.textAlign = "center";
  g.direction = "rtl";
  g.font = `bold 140px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(l1, w / 2, 150);
  g.font = `bold 84px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(l2, w / 2, 280);
  return c;
}

export function labelCanvas(text: string, sub: string, w = 512, h = 160): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#e9e4d6";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#222";
  g.textAlign = "center";
  g.direction = "rtl";
  g.font = `bold ${h * 0.36}px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(text, w / 2, h * 0.5);
  g.fillStyle = "#555";
  g.font = `${h * 0.24}px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(sub, w / 2, h * 0.82);
  return c;
}

export function screenCanvas(title: string, sub: string): HTMLCanvasElement {
  const w = 1280,
    h = 720;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(w / 2, h / 2, 50, w / 2, h / 2, 800);
  grd.addColorStop(0, "#26264a");
  grd.addColorStop(1, "#05050d");
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.direction = "rtl";
  g.font = `bold 96px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(title, w / 2, h * 0.45);
  g.fillStyle = "#f1c453";
  g.font = `48px "Segoe UI", Tahoma, Arial, sans-serif`;
  g.fillText(sub, w / 2, h * 0.62);
  g.beginPath();
  g.fillStyle = "rgba(255,255,255,0.9)";
  g.moveTo(w / 2 - 28, h * 0.74);
  g.lineTo(w / 2 + 34, h * 0.8);
  g.lineTo(w / 2 - 28, h * 0.86);
  g.closePath();
  g.fill();
  return c;
}
