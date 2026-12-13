Read the live Cubism rig for the current step. The tool reads the saved KRA and obtains texture bounds from its content-addressed cache or native layer export. A step without rig documents starts with an empty deformer tree and parameter list.

With no arguments, get counts of layers, deformers, parameters, bindings and form groups. Every query includes the canvas, absolute KRA path and current revision. Pass that revision to an edit tool.

Use `include` to select sections explicitly: `layers`, `deformers`, `parameters` (including bindings), `forms` or `shadows`. Without `include`, the filters determine which sections are returned.

- `pathPrefix` matches a path in the KRA layer tree such as `face/eyes/` and its descendants. `bindingStatus` selects layers by whether they have a parent deformer. Both filter only the layer list.
- `targetIds` selects layer UUIDs or deformer IDs. Results include selected layers and their clipping sources, paint-layer bounds and mesh density, parent deformers, related parameters and bindings, and authored targets per pose.
- `sources` selects form groups and their parameters and bindings, including groups with empty poses. Combined with `targetIds`, these groups are added to the related groups.
