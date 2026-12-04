export interface BlockSamplerOptions {
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
  subBlocks?: number;
}

export interface BlockSample {
  blocks: number[];
  cb: number[];
  cr: number[];
  subMin: number[] | null;
  subMax: number[] | null;
}

export interface BlockSampler {
  sample: () => number[];
  sampleAll: () => BlockSample;
}

export const BLOCK_SAMPLER_SOURCE = `(() => {
  if (window.__eyeguardBlockSampler) return;
  window.__eyeguardBlockSampler = (opts) => {
    const off = document.createElement('canvas');
    off.width = opts.cols;
    off.height = opts.rows;
    const octx = off.getContext('2d', { willReadFrequently: true });
    if (!octx) throw new Error('无法创建采样画布');
    const subScale = Math.max(1, Math.min(4, Math.round(opts.subBlocks || 1)));
    let subCanvas = null;
    let subCtx = null;
    if (subScale > 1) {
      subCanvas = document.createElement('canvas');
      subCanvas.width = opts.cols * subScale;
      subCanvas.height = opts.rows * subScale;
      subCtx = subCanvas.getContext('2d', { willReadFrequently: true });
      if (!subCtx) throw new Error('无法创建子块采样画布');
    }
    function read() {
      const canvas = document.querySelector(opts.selector);
      if (!canvas || !canvas.width || !canvas.height) {
        throw new Error('未找到可见 canvas（selector=' + opts.selector + '）');
      }
      const sx = Math.floor(canvas.width * opts.region.x);
      const sy = Math.floor(canvas.height * opts.region.y);
      const sw = Math.max(1, Math.floor(canvas.width * opts.region.w));
      const sh = Math.max(1, Math.floor(canvas.height * opts.region.h));
      octx.clearRect(0, 0, opts.cols, opts.rows);
      octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, opts.cols, opts.rows);
      const img = octx.getImageData(0, 0, opts.cols, opts.rows);
      const blocks = [];
      const cb = [];
      const cr = [];
      for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i];
        const g = img.data[i + 1];
        const b = img.data[i + 2];
        const y = (r * 299 + g * 587 + b * 114) / 1000;
        blocks.push(Math.round(y * 100) / 100);
        cb.push(Math.round((128 - 0.168736 * r - 0.331264 * g + 0.5 * b) * 100) / 100);
        cr.push(Math.round((128 + 0.5 * r - 0.418688 * g - 0.081312 * b) * 100) / 100);
      }
      let subMin = null;
      let subMax = null;
      if (subCtx) {
        subCtx.clearRect(0, 0, subCanvas.width, subCanvas.height);
        subCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, subCanvas.width, subCanvas.height);
        const subImg = subCtx.getImageData(0, 0, subCanvas.width, subCanvas.height);
        const subW = subCanvas.width;
        subMin = [];
        subMax = [];
        for (let row = 0; row < opts.rows; row += 1) {
          for (let col = 0; col < opts.cols; col += 1) {
            let lo = 255;
            let hi = 0;
            for (let dy = 0; dy < subScale; dy += 1) {
              for (let dx = 0; dx < subScale; dx += 1) {
                const i = (((row * subScale + dy) * subW) + (col * subScale + dx)) * 4;
                const y = (subImg.data[i] * 299 + subImg.data[i + 1] * 587 + subImg.data[i + 2] * 114) / 1000;
                if (y < lo) lo = y;
                if (y > hi) hi = y;
              }
            }
            subMin.push(Math.round(lo * 100) / 100);
            subMax.push(Math.round(hi * 100) / 100);
          }
        }
      }
      return { blocks, cb, cr, subMin, subMax };
    }
    return {
      sample() {
        return read().blocks;
      },
      sampleAll() {
        return read();
      },
    };
  };
})();`;

declare global {
  interface Window {
    __eyeguardBlockSampler: (opts: BlockSamplerOptions) => BlockSampler;
  }
}
