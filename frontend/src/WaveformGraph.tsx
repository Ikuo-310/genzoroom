import { useEffect, useRef } from 'react';

export const WAVEFORM_PLANES = { r: 0, g: 1, b: 2, y: 3 } as const;
const WIDTH = 128;
const HEIGHT = 64;
const PLANE_SIZE = WIDTH * HEIGHT;
const COLORS = {
  r: [1, 0.24, 0.24],
  g: [0.26, 1, 0.30],
  b: [0.30, 0.40, 1],
  y: [1, 1, 1],
} as const;
const CHANNELS = ['r', 'g', 'b'] as const;

type Channels = Record<(typeof CHANNELS)[number], boolean>;

export function waveformPlaneGlow(waveform: Uint16Array, plane: number): Float32Array {
  const offset = plane * PLANE_SIZE;
  const columnTotals = new Float64Array(WIDTH);
  let nonEmptyTotal = 0;
  let nonEmptyColumns = 0;
  for (let column = 0; column < WIDTH; column += 1) {
    let total = 0;
    for (let level = 0; level < HEIGHT; level += 1) total += waveform[offset + column * HEIGHT + level];
    columnTotals[column] = total;
    if (total > 0) { nonEmptyTotal += total; nonEmptyColumns += 1; }
  }
  const meanColumnTotal = nonEmptyColumns ? nonEmptyTotal / nonEmptyColumns : 0;
  const density = new Float64Array(PLANE_SIZE);
  const positive: number[] = [];
  for (let column = 0; column < WIDTH; column += 1) {
    const total = columnTotals[column];
    if (!total) continue;
    for (let level = 0; level < HEIGHT; level += 1) {
      const count = waveform[offset + column * HEIGHT + level];
      if (!count) continue;
      const value = count * meanColumnTotal / total;
      const index = column * HEIGHT + level;
      density[index] = value;
      positive.push(value);
    }
  }
  positive.sort((a, b) => a - b);
  const peak = Math.max(1, positive.length ? positive[Math.round(0.98 * (positive.length - 1))] : 1);
  const glow = new Float32Array(PLANE_SIZE);
  for (let index = 0; index < PLANE_SIZE; index += 1) {
    if (density[index]) {
      const normalized = Math.max(0, Math.min(1, density[index] / peak));
      glow[index] = Math.min(1, 0.05 + 0.85 * normalized ** 0.8);
    }
  }
  return glow;
}

export function buildWaveformImageData(waveform: Uint16Array | null, channels: Channels, yOnly: boolean): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(PLANE_SIZE * 4);
  if (!waveform || waveform.length !== PLANE_SIZE * 4) return rgba;

  const selected = yOnly ? (['y'] as const) : CHANNELS.filter(channel => channels[channel]);
  const sums = [new Float64Array(PLANE_SIZE), new Float64Array(PLANE_SIZE), new Float64Array(PLANE_SIZE)];

  for (const channel of selected) {
    const plane = WAVEFORM_PLANES[channel];
    const glowPlane = waveformPlaneGlow(waveform, plane);
    const color = COLORS[channel];
    for (let column = 0; column < WIDTH; column += 1) {
      for (let level = 0; level < HEIGHT; level += 1) {
        const glow = glowPlane[column * HEIGHT + level];
        if (!glow) continue;
        const pixel = ((HEIGHT - 1 - level) * WIDTH + column) * 4;
        sums[0][pixel / 4] += glow * color[0] * 255;
        sums[1][pixel / 4] += glow * color[1] * 255;
        sums[2][pixel / 4] += glow * color[2] * 255;
      }
    }
  }

  for (let pixel = 0; pixel < PLANE_SIZE; pixel += 1) {
    const index = pixel * 4;
    const r = sums[0][pixel], g = sums[1][pixel], b = sums[2][pixel];
    if (r || g || b) {
      rgba[index] = Math.min(255, r);
      rgba[index + 1] = Math.min(255, g);
      rgba[index + 2] = Math.min(255, b);
      rgba[index + 3] = 255;
    }
  }
  return rgba;
}

type Props = { waveform: Uint16Array | null; channels: Channels; yOnly: boolean; magnified: boolean; label: string;
  mode?: 'waveform' | 'parade' };

export function WaveformGraph({ waveform, channels, yOnly, magnified, label, mode = 'waveform' }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sourcesRef = useRef<HTMLCanvasElement[] | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const sourceChannels = mode === 'parade' ? 'parade'
    : yOnly ? 'y' : `${channels.r}:${channels.g}:${channels.b}`;
  const sourceYOnly = mode === 'waveform' && yOnly;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const createDensityCanvas = (visibleChannels: Channels) => {
      const source = canvas.ownerDocument.createElement('canvas');
      source.width = WIDTH;
      source.height = HEIGHT;
      const sourceContext = source.getContext('2d');
      if (!sourceContext) return undefined;
      const image = sourceContext.createImageData(WIDTH, HEIGHT);
      image.data.set(buildWaveformImageData(waveform, visibleChannels, sourceYOnly));
      sourceContext.putImageData(image, 0, 0);
      return source;
    };
    const sources = mode === 'parade'
      ? CHANNELS.map(channel => createDensityCanvas({ r: channel === 'r', g: channel === 'g', b: channel === 'b' }))
      : [createDensityCanvas(channels)];
    sourcesRef.current = sources.some(source => !source) ? null : sources as HTMLCanvasElement[];
  }, [waveform, mode, sourceChannels, sourceYOnly]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(bounds.width * dpr));
      const pixelHeight = Math.max(1, Math.round(bounds.height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, bounds.width, bounds.height);
      context.fillStyle = '#1c1c1e';
      context.fillRect(0, 0, bounds.width, bounds.height);
      const left = 34, right = Math.max(left + 1, bounds.width - 5), top = 5, bottom = Math.max(top + 1, bounds.height - 15);
      const plotWidth = right - left, plotHeight = bottom - top;
      const ticks = magnified ? [20, 15, 10, 5, 0] : [100, 75, 50, 25, 0];
      context.fillStyle = '#000000';
      context.fillRect(left, top, plotWidth, plotHeight);
      context.font = '9px sans-serif';
      context.textAlign = 'right';
      context.textBaseline = 'middle';
      ticks.forEach((tick, index) => {
        const y = top + plotHeight * index / 4;
        context.strokeStyle = '#414145';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();
        context.fillStyle = '#a6a6aa';
        context.fillText(`${tick}%`, left - 4, y);
      });
      const sources = sourcesRef.current;
      if (mode === 'parade' && sources) {
        const regionWidth = plotWidth / 3;
        sources.forEach((source, index) => {
          const regionLeft = left + index * regionWidth;
          context.save();
          context.beginPath();
          context.rect(regionLeft, top, regionWidth, plotHeight);
          context.clip();
          context.globalCompositeOperation = 'lighter';
          context.imageSmoothingEnabled = true;
          if (magnified) context.drawImage(source!, 0, HEIGHT * 0.8, WIDTH, HEIGHT * 0.2, regionLeft, top, regionWidth, plotHeight);
          else context.drawImage(source!, regionLeft, top, regionWidth, plotHeight);
          context.restore();
        });
        context.strokeStyle = '#414145';
        context.lineWidth = 0.7;
        for (const divider of [1, 2]) {
          const x = left + divider * regionWidth;
          context.beginPath(); context.moveTo(x, top); context.lineTo(x, bottom); context.stroke();
        }
        context.font = '9px sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'bottom';
        CHANNELS.forEach((channel, index) => {
          context.fillStyle = channel === 'r' ? '#ff3d3d' : channel === 'g' ? '#42ff4d' : '#4d66ff';
          context.fillText(channel.toUpperCase(), left + (index + 0.5) * regionWidth, bounds.height - 1);
        });
      } else if (mode === 'waveform' && sources?.[0]) {
        context.save();
        context.beginPath();
        context.rect(left, top, plotWidth, plotHeight);
        context.clip();
        context.globalCompositeOperation = 'lighter';
        context.imageSmoothingEnabled = true;
        if (magnified) context.drawImage(sources[0]!, 0, HEIGHT * 0.8, WIDTH, HEIGHT * 0.2, left, top, plotWidth, plotHeight);
        else context.drawImage(sources[0]!, left, top, plotWidth, plotHeight);
        context.restore();
      }
    };
    drawRef.current = draw;
  }, [magnified, mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => drawRef.current());
    observer.observe(canvas);
    const onResize = () => drawRef.current();
    window.addEventListener('resize', onResize);
    return () => { observer.disconnect(); window.removeEventListener('resize', onResize); };
  }, []);

  useEffect(() => {
    drawRef.current();
  }, [waveform, mode, sourceChannels, sourceYOnly, magnified]);

  useEffect(() => () => { sourcesRef.current = null; }, []);

  return <div className="histogram-graph-wrap waveform-graph-wrap">
    <canvas className="waveform-graph" ref={canvasRef} role="img" aria-label={label} />
  </div>;
}
