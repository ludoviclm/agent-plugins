// Renders context-profile-video.html frame by frame with headless Edge (DevTools protocol, no
// npm package: Node's built-in WebSocket), then assembles an MP4 with ffmpeg.
// Usage: node render-video.mjs <frames-dir> <out.mp4> [fps] [wide]   (Windows: Edge path below)
// "wide": the 1200x720 README layout instead of the 1080x1350 LinkedIn one.
// README GIF from the MP4: ffmpeg -i out.mp4 -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];
//   [a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" ../context-profile-switch.gif
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const [framesDir, outFile, fpsArg, layout] = process.argv.slice(2);
const WIDE = layout === "wide";
const FPS = +(fpsArg || 30), W = WIDE ? 1200 : 1080, H = WIDE ? 720 : 1350, PORT = 9333;
const here = path.dirname(fileURLToPath(import.meta.url));
const page = pathToFileURL(path.join(here, "context-profile-video.html")).href + (WIDE ? "?wide=1" : "");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
mkdirSync(framesDir, { recursive: true });

const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(framesDir, "..", "edge-profile")}`, `--window-size=${W},${H}`, "about:blank"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let targets;
for (let i = 0; i < 50 && !targets; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(200); }
}
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });

await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.enable");
await send("Page.navigate", { url: page });
await sleep(1500); // fonts and first layout

const duration = (await send("Runtime.evaluate", { expression: "window.DURATION", returnByValue: true })).result.result.value;
const n = Math.round(duration * FPS);
if (!n) { console.error("no frames: page not loaded? DURATION =", duration); }
for (let i = 0; i < n; i++) {
  await send("Runtime.evaluate", { expression: `render(${i / FPS})` });
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path.join(framesDir, `f${String(i).padStart(4, "0")}.png`), Buffer.from(shot.result.data, "base64"));
}
ws.close(); browser.kill();

// H.264, yuv420p for LinkedIn and every player; faststart so the video plays while it loads
const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(framesDir, "f%04d.png"),
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart", outFile], { stdio: "inherit" });
ff.on("exit", (code) => { console.log(code === 0 ? `ok: ${n} frames -> ${outFile}` : `ffmpeg failed: ${code}`); process.exit(code); });
