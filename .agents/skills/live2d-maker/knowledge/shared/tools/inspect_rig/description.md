Read the live Cubism rig for the current step. The tool reads the saved KRA and obtains texture bounds from its content-addressed cache or native layer export. A step without rig documents starts with an empty deformer tree and parameter list.

Filter `layers` with a KRA path prefix such as `face/eyes/` or by whether a layer has a parent deformer. Use `include` to request layers, deformers, parameters, forms, or shadow bindings. The result always includes the canvas, absolute KRA path, and current revision. Pass that revision to any edit tool.

Use `targetIds` with layer UUIDs or deformer IDs for a local query. It returns the selected layers, their clipping layers, mesh density and parent chains, plus bindings and authored pose targets related to the selection. Pass `sources` with the form group IDs you are making to include their bindings and empty poses before the first edit. Use the reported paint-layer bounds for its lattice.

Facial production defaults to the current feature's candidates and binding sources. Supply `targetIds` or `pathPrefix` to inspect a different layer set.
