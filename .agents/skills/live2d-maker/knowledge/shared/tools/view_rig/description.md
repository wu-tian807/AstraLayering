Render one to sixteen parameter frames from the saved Cubism rig using the Studio WebGL renderer. Provide parameter values per frame and optional labels. The result contains the absolute PNG path, rendered parameters and layer IDs, and the crop.

In facial production, the result also contains a compact preview sheet. Use the full saved PNG when a detail needs a closer look.

Use `only` or `hidden` with layer UUIDs, group UUIDs, or KRA path prefixes. Registered cast shadows follow the visibility of their casters and receivers. A shadow may appear alongside the selected parts if both ends remain visible. Include the shadow UUID in `hidden` to hide it independently. Use `color` for the rendered image, `edge` for cyan model contours with optional orange reference edges, or `wireframe` for control grids. `overlayNodes` selects the control lattices or rotation axes to annotate. Wireframe metadata includes world-space control coordinates.

Use `full`, `half` (top half), `head` (named head or face artwork when present), or explicit canvas edges [left, top, right, bottom]. `size` sets the longest side in pixels or both output frame dimensions. A reference PNG covers the original canvas by default. Supply `reference.bounds` for a cropped reference. Output defaults to the step's workspace views directory.
