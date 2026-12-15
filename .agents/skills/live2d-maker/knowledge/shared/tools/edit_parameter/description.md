Edit registered parameter definitions and parameter-to-form bindings in the current Cubism rig. Submit the latest model `revision` and a batch of `operations`. Query `inspect_paramaters` with `include: ["parameters", "forms"]` for the current definitions, bindings and named poses.

Use this tool whenever you need to:
- Align `default` with the `"rest"` coordinate of the unmodified artwork. This coordinate can lie between the endpoints.
- Insert intermediate keypoints along any 1D, 2D, or multi-axis parameter grid when linear interpolation between endpoints flattens, kinks, clips, or drifts, then sculpt those intermediate keyforms with `edit_form`.
- Define or refine which poses in a form group map to each coordinate of a parameter binding (`mode: "primary"` for full grids, or `mode: "blend"` with optional `constraints` for additive BlendShapes).

Operations:
- `set_parameter`: create or update a registered standard parameter (`id`, `min`, `max`, `default`, optional `name` and `repeat`). Only registered IDs within the writable scope are accepted.
- `set_binding`: create or update a binding (`id`, `source`, `mode`, `axes`, `keyforms`). Each key in `keyforms` is a comma-separated axis index (such as `"2,1"` for axis 0 index 2 and axis 1 index 1) mapped to a pose name in `source` or `"rest"`. New non-`"rest"` pose names are auto-initialized in local form groups, and removed pose names no longer referenced by any binding are automatically pruned.
- `remove_binding` / `remove_parameter`: remove bindings or unused parameters within the step's writable scope (refuses deleting parameters still referenced by bindings, physics, or `vtube.json`).

The result returns the new `revision` and `applied` operation names, or `{ "error": "..." }` with `success: false` if an ID is unregistered, locked, or violates step boundaries.
