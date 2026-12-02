export interface BlockSamplerOptions {
  cols: number;
  rows: number;
  region: { x: number; y: number; w: number; h: number };
  selector: string;
}

export interface BlockSampler {
  sample: () => number[];
}

export const BLOCK_SAMPLER_SOURCE = `(() => {
  if (window.__eyeguardBlockSampler) return;
  window.__eyeguardBlockSampler = (opts) => {
    const off = document.createElement('canvas');
    off.width = opts.cols;
    off.height = opts.rows;
    const octx = off.getContext('2d', { willReadFrequently: true });
    if (!octx) throw new Error('无法创建采样画布');
    return {
      sample() {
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
        for (let i = 0; i < img.data.length; i += 4) {
          const y = (img.data[i] * 299 + img.data[i + 1] * 587 + img.data[i + 2] * 114) / 1000;
          blocks.push(Math.round(y * 100) / 100);
        }
        return blocks;
      },
    };
  };
})();`;

declare global {
  interface Window {
    __eyeguardBlockSampler: (opts: BlockSamplerOptions) => BlockSampler;
  }
}
