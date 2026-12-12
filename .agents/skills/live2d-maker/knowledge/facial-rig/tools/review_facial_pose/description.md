Render the current round's preset poses at a common crop and measure visible or geometric defects. Takes no arguments. Returns the rig `revision` and `diagnostics`, plus the default-frame difference when compared with the upstream rig.

The labeled PNG and JSON report are saved under the step's `observations` directory. The result includes an inline preview and the full PNG's `savedPath`. The same round reuses the result while the revision is unchanged. Empty poses or a missing crop yield no sheet.
