import { join } from 'node:path';
import { toolDefinition } from '../../harness/tool-config.ts';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { fromTaskPath } from '../../task-paths.ts';
import { writeAtomic } from '../../write-atomic.ts';
import { editBinaryMask, emptyMask, simplifyClosedPath, traceAlpha } from '../alpha-trace.ts';
import { contourMetadata, contourSvg, simplifyTolerance, withContourSvg, type ContourPaths } from '../contour-svg.ts';
import { createSvgPreviewTool } from '../preview_svg/index.ts';
import { renderSvgAlpha, type Canvas } from '../svg-render.ts';

type Args = { path: string; add?: unknown; erase?: unknown; simplifyPx?: number;
  preview?: 'svg' | 'blend' | 'edge'; reference?: string };

export function createEditContourSvgTool(options: ContourPaths & { canvas: Canvas; reference?: string;
  observationDirectory?: string; previewTool?: FunctionTool }): FunctionTool {
  const { taskRoot, stepDir, canvas, reference } = options;
  const directory = fromTaskPath(taskRoot, stepDir);
  const previewTool = options.previewTool ?? createSvgPreviewTool({ directory, canvas,
    reference: reference === undefined ? '' : fromTaskPath(taskRoot, reference), referenceAlignment: 'canvas',
    observationDirectory: options.observationDirectory ?? join(directory, 'observations', 'contours') });
  return {
    ...toolDefinition('edit_contour_svg'),
    async execute(value, signal, context) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected a tool argument object');
      const args = value as Args, tolerance = simplifyTolerance(args.simplifyPx);
      const { path, add, erase, preview } = args;
      if (preview !== undefined && !['svg', 'blend', 'edge'].includes(preview)) throw Error('Unknown SVG preview mode');
      if (args.reference !== undefined && (!preview || preview === 'svg')) throw Error('reference requires blend or edge preview');
      if (preview && preview !== 'svg' && !args.reference && !reference && !options.previewTool) throw Error('Preview requires a reference PNG');
      signal.throwIfAborted();
      return withContourSvg(options, path, async file => {
        const base = await renderSvgAlpha(file, canvas).catch(error => {
          if (error.code !== 'ENOENT' || add === undefined) throw error;
          return emptyMask(canvas);
        });
        const mask = await editBinaryMask(base, { add, erase }, canvas);
        const d = simplifyClosedPath(traceAlpha(mask, canvas), tolerance);
        const result = { path: file, ...contourMetadata(d) };
        signal.throwIfAborted();
        await writeAtomic(file, contourSvg(canvas, d));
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
