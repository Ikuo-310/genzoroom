import { useEffect, useRef } from 'react';

const SIZE = 257;
const CELL_COUNT = SIZE * SIZE;
const CENTER = 128;
function target(label: string, r: number, g: number, b: number) {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return { label, u: ((b - luma) / 1.8556) / 0.625, v: ((r - luma) / 1.5748) / 0.625 };
}

export const vectorscopeTargetCoordinates = [
  target('R', 0.75, 0, 0), target('G', 0, 0.75, 0), target('B', 0, 0, 0.75),
  target('C', 0, 0.75, 0.75), target('M', 0.75, 0, 0.75), target('Y', 0.75, 0.75, 0),
] as const;

export function buildVectorscopeImageData(vectorscope: Uint32Array | null): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(CELL_COUNT * 4);
  if (!vectorscope || vectorscope.length !== CELL_COUNT) return rgba;

  const positive = Array.from(vectorscope).filter((count) => count > 0).sort((a, b) => a - b);
  const peak = Math.max(1, positive.length ? positive[Math.round(0.98 * (positive.length - 1))] : 1);
  const denominator = Math.log10(1 + peak);
  for (let cell = 0; cell < CELL_COUNT; cell += 1) {
    const count = vectorscope[cell];
    if (!count) continue;
    const density = Math.max(0, Math.min(1, Math.log10(1 + count) / denominator));
    const glow = Math.min(1, 0.05 + 0.85 * density ** 0.8);
    const offset = cell * 4;
    rgba[offset + 1] = 255;
    rgba[offset + 3] = Math.round(glow * 255);
  }
  return rgba;
}

export function vectorscopeTargetPoint(u: number, v: number, centerX: number, centerY: number, radius: number, magnification: number) {
  return { x: centerX + u * radius * magnification, y: centerY - v * radius * magnification };
}

type Props = { vectorscope: Uint32Array | null; magnified: boolean; label: string };

export function VectorscopeGraph({ vectorscope, magnified, label }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sourceRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    const source = canvas?.ownerDocument.createElement('canvas');
    const context = source?.getContext('2d');
    if (!source || !context) {
      sourceRef.current = null;
      drawRef.current();
      return;
    }
    source.width = SIZE;
    source.height = SIZE;
    const image = context.createImageData(SIZE, SIZE);
    image.data.set(buildVectorscopeImageData(vectorscope));
    context.putImageData(image, 0, 0);
    sourceRef.current = vectorscope ? source : null;
    drawRef.current();
  }, [vectorscope]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      const width = Math.max(1, bounds.width);
      const height = Math.max(1, bounds.height);
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = '#000000';
      context.fillRect(0, 0, width, height);

      const centerX = width / 2;
      const centerY = height / 2;
      const radius = Math.max(1, Math.min(width, height) / 2 - 10);
      const mag = magnified ? 5 : 1;
      context.save();
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.clip();
      context.globalCompositeOperation = 'lighter';
      context.imageSmoothingEnabled = true;

      const source = sourceRef.current;
      if (source) {
        // The source and destination edges include half-cells so all 257 cell centers map to -1…+1.
        const imageSize = radius * 2 * mag * SIZE / (SIZE - 1);
        context.drawImage(source, centerX - imageSize / 2, centerY - imageSize / 2, imageSize, imageSize);
      }

      context.strokeStyle = '#77777b';
      context.lineWidth = 0.8;
      for (const fraction of [0.25, 0.5, 0.75]) {
        context.beginPath();
        context.arc(centerX, centerY, radius * fraction * mag, 0, Math.PI * 2);
        context.stroke();
      }
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.stroke();
      context.beginPath();
      context.moveTo(centerX - radius, centerY);
      context.lineTo(centerX + radius, centerY);
      context.moveTo(centerX, centerY - radius);
      context.lineTo(centerX, centerY + radius);
      context.stroke();

      const skinAngle = 123 * Math.PI / 180;
      context.beginPath();
      context.moveTo(centerX, centerY);
      context.lineTo(centerX + Math.cos(skinAngle) * radius, centerY - Math.sin(skinAngle) * radius);
      context.stroke();

      context.font = '10px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      for (const target of vectorscopeTargetCoordinates) {
        const point = vectorscopeTargetPoint(target.u, target.v, centerX, centerY, radius, mag);
        context.beginPath();
        context.moveTo(point.x - 3, point.y - 3);
        context.lineTo(point.x + 3, point.y - 3);
        context.moveTo(point.x - 3, point.y - 3);
        context.lineTo(point.x - 3, point.y + 3);
        context.moveTo(point.x + 3, point.y + 3);
        context.lineTo(point.x - 3, point.y + 3);
        context.stroke();
        context.globalCompositeOperation = 'source-over';
        context.fillStyle = '#b0b0b4';
        context.fillText(target.label, point.x, point.y - 8);
        context.globalCompositeOperation = 'lighter';
      }
      context.restore();
    };
    drawRef.current = draw;
    draw();
  }, [magnified]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    const onResize = () => drawRef.current();
    window.addEventListener('resize', onResize);
    return () => { observer.disconnect(); window.removeEventListener('resize', onResize); };
  }, []);

  useEffect(() => () => { sourceRef.current = null; }, []);

  return <div className="histogram-graph-wrap waveform-graph-wrap">
    <canvas className="vectorscope-graph" ref={canvasRef} role="img" aria-label={label} />
  </div>;
}
