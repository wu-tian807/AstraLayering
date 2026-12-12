# Repository development

## Code and prompts

- The workbench lives in `web/`. Workflows, tools, and prompts live in `.agents/skills/live2d-maker/`. Read the relevant skill and pipeline docs before changing their contracts.
- Use each step's user prompt to define the goal, workflow, decision points, deliverables, and acceptance criteria. Respect the current step's editing and preview scopes.
- Use tool descriptions to explain when the tool helps, what inputs it needs, what it returns or records, and how to reuse the result. Make existing capabilities easy to find so agents can avoid rebuilding them in scripts.
- Describe what the agent needs to observe and leave the choice of viewing tools open as the harness evolves. For example, an agent can inspect motion directly in a video and use `view_bitmap` for a magnified crop. Require a specific tool only when the workflow depends on its output or side effects, such as a recorded preview.
- Trace unclear constraints to the original PR or failure case. Review the assembled prompt alongside its tool descriptions, consolidate repeated instructions, and resolve contradictions at their source. Preserve useful artistic guidance and keep case-specific rules local. Prefer clear success criteria over long lists of prohibitions.
- Get the user's approval before adding a prompt template variable or adding a new prompt input to a step, even when reusing an existing variable name.

## Artwork and workflow state

- Saved KRA files are the source of truth. Author models bind native layer UUIDs. PNG exports and texture caches are derived from the artwork. Preserve cumulative geometry and apply upstream deformation once.
- Check the producer and consumer together when changing a step boundary. Follow generated output, reused input, and interrupted delivery through the actual entry points.
- Register native rig stages in the [snapshot chain](.agents/skills/live2d-maker/shared/README.md#累计模型快照). Inherit from the declared predecessor. Keep the full lightweight tables in each step and reference each earlier form at its original owner. Use the same declaration for tool permissions, recovery, preview and export. Cover a multi-step handoff and interrupted resume when adding a stage.
- Apply the same resolution policy to copied and generated subject references before publishing `subject.png`. Reusing a prepared reference carries forward its resolution handling.
- Track step completion, intermediate round progress, and persistent agent sessions independently. Preserve the documented behavior of continue, resume, and retry. Cover dispatch and recovery changes with targeted tests.
- Fix incorrect grouping, ranges, and other upstream assumptions at their source. Preserve valid work and repair only affected dependencies. Resolve recoverable constraint conflicts within the workflow and mark completion only when the required output is valid. Prefer the smallest evidence-backed fix and avoid blanket retries, extra review stages, and speculative fallbacks.

## Checks and commits

- Run the checks relevant to the change. For skill code, run `pnpm check` in the skill directory. For workbench code, run `pnpm check:web` from the repository root. Prefer existing fixtures for dispatch and file contracts.
- Test program behavior. For prompts, check file assembly, injected inputs, tools, and workflow behavior. Keep assertions about authored wording out of tests.
- Keep commits focused, inspect staged files, and preserve unrelated work. Exclude credentials, generated caches, and runtime task outputs.
