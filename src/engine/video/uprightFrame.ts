// Shared by the bakes that read decoded footage on the main thread (B97 silhouette matte, B98 optical-flow slow
// motion): a 2D canvas to draw frames into, and drawing a decoded frame UPRIGHT (container rotation applied).

export type Ctx2D = OffscreenCanvasRenderingContext2D;

export function canvas2d(w: number, h: number): { canvas: OffscreenCanvas; ctx: Ctx2D } {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('a 2D canvas is not available in this browser');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Draw a decoded frame UPRIGHT (container rotation applied, clockwise degrees) into w x h. Frames that
 *  already come upright (their size is the display size) are drawn as they are. */
export function drawUpright(ctx: Ctx2D, frame: VideoFrame, rotation: number, display: { w: number; h: number }, w: number, h: number): void {
  let r = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const fw = frame.displayWidth;
  const fh = frame.displayHeight;
  if ((r === 90 || r === 270) && fw === display.w && fh === display.h && fw !== fh) r = 0;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (r === 90) { ctx.translate(w, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(frame, 0, 0, h, w); }
  else if (r === 180) { ctx.translate(w, h); ctx.rotate(Math.PI); ctx.drawImage(frame, 0, 0, w, h); }
  else if (r === 270) { ctx.translate(0, h); ctx.rotate(-Math.PI / 2); ctx.drawImage(frame, 0, 0, h, w); }
  else ctx.drawImage(frame, 0, 0, w, h);
  ctx.restore();
}
