Read the live Cubism rig for the current step. The tool reads the saved KRA and obtains texture bounds from its content-addressed cache or native layer export. A step without rig documents starts with an empty deformer tree and parameter list.

Use `include` to request layers, deformers, parameters and bindings, forms, or shadows. The canvas, absolute KRA path and current `revision` for subsequent edits are always returned.

For a local query, `targetIds` selects layer UUIDs or deformer IDs. Results include selected layers and their clipping sources, paint-layer bounds and mesh density, parent deformers, related bindings and authored targets per pose. `sources` includes named form groups and their bindings even when the poses are empty.

A step can supply default targets and sources. Explicit `targetIds` and `sources` override their respective defaults. A KRA `pathPrefix` bypasses both defaults and filters only the layer list. `bindingStatus` filters layers by whether they have a parent deformer.
