Edit deformer hierarchy, layer overrides, glues, and symmetry in the current Cubism rig. Submit the latest model `revision` and a batch of `operations`.

A parent carries all descendants with it. Put shared translation, roll or scale on the common ancestor when the artwork moves together. A local Warp can then hold the coupled turn and pitch at a shoulder without multiplying those keys by every independent parent axis.

- `create_warp` / `create_rotation` create deformers and optionally attach `targets` by paint layer UUID or deformer ID (`parent: null` places them at root). `create_warp` sets `divisions: [columns, rows]` once for the Warp, in cells. The default `[2, 2]` gives nine control points. All ordinary poses, BlendShape keys and drafts on that Warp share these divisions. Choose enough cells to follow the curvature of the artwork and its parent.
- `reparent` moves a target under a new `parent` (`null` for root). `preserveWorld` defaults to `true`; if existing authored forms cannot represent the converted geometry, adjust the forms or explicitly pass `preserveWorld: false`.
- `set_layer_override` configures clipping, structural ArtMesh subdivision (`mesh: [cols, rows]`), and per-layer rendering options. The mesh setting is independent of parent Warp divisions. Pass `override: null` to clear.
- `set_glue` / `remove_glue` manage seam pairs. `set_axis` and `set_mirror_pair` configure symmetry (`set_mirror_pair` pairs either two distinct deformers of the same kind or two distinct paint layers so left/right pairs—eyes, irises, brows, ears, paired eyelids/eyelashes—mirror cleanly onto each other).

In Cubism a parent Warp moves the control points of a child Warp. Curvature between those controls can be lost on a coarse child. A Rotation follows the parent's motion at its pivot and inherits orientation, keeping a rigid limb from bending with the torso. A Warp extrapolates beyond its bounds, so distant children can move farther than the nearest control point.

A caster and its shadow can share a Warp for common motion, keeping the shadow clipped to the receiving surface. A key on a paint layer affects only that layer even when siblings share a parent, and reparenting alone does not transfer local keys.

Returns the new `revision` and the executed operation names in `applied`.
