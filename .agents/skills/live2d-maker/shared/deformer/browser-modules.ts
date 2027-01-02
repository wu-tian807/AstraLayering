// Shared by the isolated rig preview and Studio. Serve only browser ESM,
// keeping snapshot persistence and other Node-only modules off both routes.
export const deformerBrowserModules = [
  'index.js', 'uv-grid.js', 'glue.js', 'validate.js', 'parameter-catalog.js',
  'model-reader.js', 'model-schema.js', 'object-model.js', 'legacy-v1.js',
  'physics.js', 'motion.js', 'expression.js', 'evaluate.js', 'vtube.js',
  'mutate.js', 'paint.js', 'render.js', 'preview-frame.js', 'shadow-visibility.js',
] as const;

export const threeBrowserModules = ['three.module.js', 'three.core.js'] as const;
