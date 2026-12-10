Read the live Cubism rig for the current step. The tool reads the saved KRA and obtains texture bounds from its content-addressed cache or native layer export. A step without rig documents starts with an empty deformer tree and parameter list.

Filter `layers` with a KRA path prefix such as `face/eyes/` or by whether a layer has a parent deformer. Use `include` to request layers, deformers, parameters, forms, or shadow bindings. The result always includes the canvas, absolute KRA path, and current revision. Pass that revision to any edit tool.
