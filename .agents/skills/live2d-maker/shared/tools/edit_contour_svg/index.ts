import { join } from 'node:path';
import { toolDefinition } from '../../harness/tool-config.ts';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { fromTaskPath } from '../../task-paths.ts';
import { writeAtomic } from '../../write-atomic.ts';
import sharp from 'sharp';
import { canvasPath, editContour } from '../vector-regions.ts';
import { traceAlpha } from '../alpha-trace.ts';
import { contourMetadata, contourSvg, withContourSvg, type ContourPaths } from '../contour-svg.ts';
import { createSvgPreviewTool } from '../preview_svg/index.ts';
import { svgDocument, type Canvas } from '../svg-render.ts';

type Args = { path: string; add?: unknown; erase?: unknown; simplifyPx?: number;
  preview?: 'svg' | 'blend' | 'edge'; reference?: string };

async function contourPaths(file: string, canvas: Canvas) {
  const { bytes, elements, root } = await svgDocument(file, canvas);
  const paths = elements.slice(1).map(({ element }) => element);
  const fillRuleStyle = (attr: { name: string; value: string }) => attr.name === 'style' &&
    /^\s*fill-rule\s*:\s*(?:nonzero|evenodd)\s*;?\s*$/i.test(attr.value);
  const plain = Array.from(root.element.attributes).every(attr => fillRuleStyle(attr) || ['width', 'height', 'viewBox', 'xmlns', 'id', 'transform', 'fill-rule'].includes(attr.name)) &&
    paths.every(path => (path.localName === 'g' || path.localName === 'path' && /[zZ]\s*$/.test(path.getAttribute('d') ?? '')) &&
      Array.from(path.attributes).every(attr => fillRuleStyle(attr) || ['d', 'id', 'fill', 'fill-rule', 'stroke', 'transform'].includes(attr.name)) &&
      (path.getAttribute('stroke') ?? 'none') === 'none' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(path.getAttribute('fill') ?? '#000'));
  if (plain) return paths.filter(p => p.localName === 'path').map(canvasPath);

  // Import legacy SVG with strokes or clipping from its visible coverage once.
  const mask = await sharp(bytes).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  const d = traceAlpha(mask, canvas);
  return d ? [{ d, fillRule: 'evenodd' }] : [];
}

export function createEditContourSvgTool(options: ContourPaths & { canvas: Canvas; reference?: string;
  observationDirectory?: string; previewTool?: FunctionTool }): FunctionTool {
  const { taskRoot, stepDir, canvas, reference } = options;
  const directory = fromTaskPath(taskRoot, stepDir);
  const previewTool = options.previewTool ?? createSvgPreviewTool({ directory, canvas,
    reference: reference === undefined ? undefined : fromTaskPath(taskRoot, reference),
    observationDirectory: options.observationDirectory ?? join(directory, 'observations', 'contours') });
  return {
    ...toolDefinition('edit_contour_svg'),
    async execute(value, signal, context) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected a tool argument object');
      const args = value as Args;
      const { path, add, preview } = args;
      if (preview !== undefined && !['svg', 'blend', 'edge'].includes(preview)) throw Error('Unknown SVG preview mode');
      if (args.reference !== undefined && (!preview || preview === 'svg')) throw Error('reference requires blend or edge preview');
      if (preview && preview !== 'svg' && !args.reference && !reference && !options.previewTool) throw Error('Preview requires a reference PNG');
      signal.throwIfAborted();
      return withContourSvg(options, path, async file => {
        const base = await contourPaths(file, canvas).catch(error => {
          if (error.code !== 'ENOENT' || add === undefined) throw error;
          return [];
        });
        const d = editContour(base, args, canvas);
        const result = { path: file, ...contourMetadata(d) };
        const svg = contourSvg(canvas, d);
        const alpha = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
        if (!alpha.some(value => value >= 128)) throw Error('The contour has no filled pixels');
        signal.throwIfAborted();
        await writeAtomic(file, svg);
        if (!preview) return textResult(result);
        const shown = await previewTool.execute({ path: file, mode: preview,
          ...(args.reference === undefined ? {} : { reference: args.reference }) }, signal,
        context ?? { root: taskRoot, directory, outputDirectory: directory, workspace: options.observationDirectory ?? directory });
        if (!shown.success) return shown;
        const metadata = shown.contentItems.find(item => item.type === 'inputText');
        const response = textResult({ ...result, preview: metadata ? JSON.parse(metadata.text) : { mode: preview } });
        response.contentItems.push(...shown.contentItems.filter(item => item.type === 'inputImage'));
        return response;
      });
    },
  };
}
