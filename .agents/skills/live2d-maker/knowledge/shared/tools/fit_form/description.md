Fit a Warp or paint layer lattice using corresponding rest points and posed target points. Each feature names the source descendant with `part` and supplies `samples` containing `from` and `to`. Mark inferred contours as `occluded` so contradictory samples can be downweighted.

Canvas coordinates use original KRA pixels. In `view` space both points use the reference PNG's pixel coordinates. Use `reference.bounds` for its footprint in canvas pixels as [left, top, right, bottom], or supply the same footprint as `crop`.

- `inspect` draws the current posed traces and requested target traces over both the model and reference PNG. It returns an absolute PNG path and the rig revision.
- `fit` requires that revision and saves the selected source, pose, and target. Choose matching parameter values when the pose is bound. An inactive draft is fitted as a standalone pose. Errors are in canvas pixels and are reported for each feature and the complete fit.
