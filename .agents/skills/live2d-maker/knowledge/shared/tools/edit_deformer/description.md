Edit deformer hierarchy, layer overrides, glues, and symmetry in the current Cubism rig. Submit the latest model `revision` and a batch of `operations`.

- `create_warp` / `create_rotation` create deformers and optionally attach `targets` by paint layer UUID or deformer ID (`parent: null` places them at root).
- `reparent` moves a target under a new `parent` (`null` for root). `preserveWorld` defaults to `true`; if existing authored forms cannot represent the converted geometry, adjust the forms or explicitly pass `preserveWorld: false`.
- `set_layer_override` configures clipping, structural ArtMesh subdivision (`mesh: [cols, rows]`), and per-layer rendering options; pass `override: null` to clear.
- `set_glue` / `remove_glue` manage seam pairs. `set_axis` and `set_mirror_pair` configure symmetry (`set_mirror_pair` pairs either two distinct deformers of the same kind or two distinct paint layers so left/right pairs—eyes, irises, brows, ears, paired eyelids/eyelashes—mirror cleanly onto each other).

A child inherits the full parent transform. A Warp extrapolates beyond its bounds, so a distant child can move much farther than the nearest control point. Group targets that share motion and give independently moving regions room for local corrections; check descendant reach when choosing parent and bounds.

A caster and its shadow can share a Warp for common motion, keeping the shadow clipped to the receiving surface. A key on a paint layer affects only that layer even when siblings share a parent, and reparenting alone does not transfer local keys.

Returns the new `revision` and the executed operation names in `applied`.
