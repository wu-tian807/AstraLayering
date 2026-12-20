Edit structure in the current Cubism rig. Submit the latest model `revision` and a batch of `operations`.

- Create Warp or Rotation deformers and optionally attach targets by paint layer UUID or deformer ID. A Warp can derive its bounds from the targets at the supplied parameter values, with an eight-pixel margin in parent space.
- Reparent using `parent: null` for the root. World preservation defaults to enabled and uses the supplied parameter values. If the available forms cannot represent the required geometry, adjust the authored forms or explicitly request `preserveWorld: false`.
- Use `set_layer_override` for clipping (including inverted clipping), structural ArtMesh subdivision (`mesh: [cols, rows]`), and per-layer rendering options. Pass `override: null` to clear an override.
- Use `set_glue` or `remove_glue` for seam pairs and `set_axis` plus `set_mirror_pair` for symmetry (`set_mirror_pair` pairs either two distinct deformers of the same kind or two distinct paint layers so left/right pairs—such as eyes, irises, brows, ears, or paired eyelid/eyelash layers that carry local keys—mirror cleanly onto each other). `cascade: true` permits removal of dependent references.

A child inherits the full parent transform. A Warp extrapolates beyond its bounds, so a distant child can move much farther than the nearest control point. Group targets that share motion and give independently moving regions room for local corrections. Check the reach of descendants when choosing the parent and its bounds.

A caster and its shadow can share a Warp for common motion. Keep the shadow clipped to the receiving surface. A key on a paint layer affects only that layer, even when siblings share a parent. Reparenting alone does not transfer local keys.

The result contains the new revision and the operation names in `applied`. Query `inspect_paramaters` with `include: ["deformers"]` for the saved structure or `include: ["layers"]` for layer bindings.
