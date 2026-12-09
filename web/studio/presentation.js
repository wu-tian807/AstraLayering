// Auto follows the current pose. Explicit lighting and map channels use the
// document (or the surface snapshot) while pointer input continues independently.
export function presentationPlan({ view = 'auto', lighting = false, normal = false, depth = false, surface, motion, workspace }) {
  const lightAvailable = normal && lighting;
  const channels = { color: true, normal, depth, lit: lightAvailable, split: lightAvailable, shading: lightAvailable };
  const autoChannel = lightAvailable && (surface || !motion) ? 'lit' : 'color';
  const channel = view === 'auto' ? autoChannel : channels[view] ? view : 'color';
  let backend = 'static';
  if (surface) backend = 'surface';
  else if (channel === 'color' && motion) backend = motion;

  const mesh = backend === 'head' || backend === 'body';
  const lit = ['lit', 'shading', 'split'].includes(channel);
  const colorLayers = ['color', 'lit', 'split'].includes(channel);
  return { backend, channel, channels, mesh, lit, colorLayers, lightTool: workspace === 'lighting' && lightAvailable };
}
