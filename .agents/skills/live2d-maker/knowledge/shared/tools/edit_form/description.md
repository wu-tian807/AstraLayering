Edit one named pose in a form source. Use the revision from the last rig edit or inspection. Source IDs and relative form paths select a form group. A local draft can be edited before it is bound to parameters.

- `set_points` replaces the full lattice in row-major order or applies zero-based row and column updates. `cols` and `rows` count cells, so a 2 by 2 lattice has nine control points.
- `drag` applies Gaussian falloff. Radius is measured in pixels in the selected space. A zero radius moves only the addressed control. `transform` applies scale, rotation in degrees, then translation. Local coordinates are in the target's parent space. World coordinates use the parent geometry at `params`.
- `set_rotation` edits a Rotation deformer. `set_appearance` edits the supplied appearance channels. `resample` changes lattice density and can require exact reproduction.
- `mirror` reads the paired target's form at `sourcePose`, mirrors across the authored axis in world space, and converts back through the destination parent. Use `sourceParams` when the source parent uses a different pose.
- `remove_pose` removes the addressed node's form from the named pose. `rest` is implicit. Folded or degenerate lattices and edits outside the step's writable scope are rejected.
