# <img src="web/swallow.svg" width="36" height="36" align="absmiddle" hspace="6" alt="">AstraLayering

[简体中文](readme.md) · **EN**

Bring a still illustration to life.

![A close-up and a full-body view of Requiem moving in sync in Studio](showcase/requiem/hero.gif)

[**Download the workbench**](https://github.com/wu-tian807/AstraLayering/releases/latest) · [**Try Requiem online**](https://wu-tian807.github.io/requiem-live2d/) · [**Download Requiem**](https://github.com/wu-tian807/requiem-live2d) · [**Make your own character**](web/README.md#制作与续跑) · [**Export and support**](#export-and-support)

AstraLayering uses AI to separate an illustration into layers, paint in the hidden parts, and rig the character. Every GIF below was recorded in Studio with **Requiem** (安魂曲). You can also [try Requiem on your computer](demos/readme.md#试玩安魂曲).

## Layers

![Requiem’s face, hair, and accessories appear one layer group at a time before the full character returns](showcase/requiem/layers.gif)

Open the [Krita project](demos/black-pink-doll/character.kra) to edit individual layers, from a lock of hair to a single pleat in the skirt.

## Physics

| Eyes · Blinks and gaze | Clothes · Skirt movement | Hair · Pigtail sway |
| :---: | :---: | :---: |
| ![Eyelashes and catchlights shift as Requiem blinks](showcase/requiem/physics-eyes.gif) | ![Her coat and skirt follow her sideways step](showcase/requiem/physics-clothes.gif) | ![The ends of her hair keep swinging after her head stops turning](showcase/requiem/physics-hair.gif) |

## Nine-axis head and body rigging

![A face tracking recording drives Requiem’s head, shoulders, waist, and feet](showcase/requiem/tracking.gif)

With just your head movements as input, Requiem can turn her whole body and take a step with you.

[**Watch the full demo · 25.7 seconds**](showcase/requiem/tracking.mp4) · [Motion capture data](showcase/requiem/mocap/README.md)

## Expressions

![Requiem smiles, looks surprised, hurt, then shy, and finally adds a smile to the shy expression](showcase/requiem/expressions.gif)

Go beyond the 12 presets by combining eyebrow shapes, gaze direction, mouth shapes, and other controls.

## Animation

![The animation panel plays Requiem’s full eight-second breathing cycle](showcase/requiem/idle.gif)

It starts with a breath.

## Export and support

Select a completed task in the [workbench](web/README.md#导出模型). Click **Export model**, choose a format, then click **Preflight → Download**.

Only v2 models support new runs, continuation, recovery, and retries. The workbench reads the version from `parameters.json` and opens v1 models in read-only mode for preview and export.

| <img src="docs/icons/zipzi.svg" width="40" alt=""><br>[Zipzi 2D](https://github.com/getzipzi/zipzi-2d/releases/tag/v0.9.0-alpha.2) | <img src="docs/icons/live2d-cubism.png" width="40" alt=""><br>[Live2D Cubism](https://www.live2d.com/en/cubism/) | <img src="docs/icons/vtube-studio.png" width="40" alt=""><br>[VTube Studio](demos/readme.md#导出到-vtube-studio) |
| :---: | :---: | :---: |
| `.zipzi` · v0.9.0-alpha.2 | `.cmo3` · Editor 5.3+ | MOC3 v5 · ZIP |
| Edit deformers, physics, motions, and expressions in a single project. | Refine meshes, deformers, and parameters. | Extract the ZIP into a character folder under `Live2DModels` to start tracking. |

Want to edit the artwork? Click [**Export**](web/README.md#导出成果) and open the layered `.kra` file in Krita.

Starting with v1.0.4, the workbench exports [native Zipzi projects](docs/cubism-export.md#zipzi-2d-工程). [Try it with Requiem](demos/readme.md#从工作台导出安魂曲).

## Roadmap

**Run the full workflow unattended.** From layer separation and rigging to physics and export, we want the workflow to handle different art styles, outfits, and character designs without prompting you at every step or leaving you to fix the results by hand.

**Hand tracking.** Wave, make a heart with your hands, or point to a corner of the screen and have your character follow along.

**Describe your character’s personality in your own words.** Choose their expressions and poses, the little things they do at random, and how they react to specific cues.

> When she zones out, she sometimes rubs her eyes. If she’s confused, a question mark pops up. Tap her and she whacks the screen with a frying pan.

![Requiem holding a frying pan and a ketchup pouch, facepalming, rubbing her eyes, looking puzzled, and trying out dot eyes and spiral eyes](showcase/requiem/pose-references.jpg)

*Requiem · Pose and expression studies*

---

## #DeClaude · A statement from the maintainers

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

**We oppose Anthropic’s double standard for outside researchers and its own teams.**

In its [December 18, 2026 announcement](https://www.anthropic.com/news/expanding-safeguards-ai-research), Anthropic said that starting with the next Opus model, it will block requests to help with LLM pretraining research by default. Its internal research models are exempt.

Large labs can use their best tools to test and improve methods that independent researchers publish. Independent researchers should be able to use those same tools to check the labs’ findings. We call on Anthropic to lift this restriction.

We’ll prioritize Codex and Gemini in AstraLayering’s official demos, tutorials, and support for new features. Creators who want to switch can use [either preset](.agents/skills/live2d-maker/references/model-presets.md#两套订阅预设).

We believe researchers should choose their own tools. We owe creators the same freedom. AstraLayering will keep its Claude Code CLI integration.

## Special thanks

Thank you to the [Zipzi 2D](https://github.com/getzipzi/zipzi-2d) team for open-sourcing their project and model codecs. AstraLayering compiles the encoders to WebAssembly to export `.zipzi`, `.cmo3`, and `.moc3` files.

Thank you to [Live2D](https://www.live2d.com/) and [VTube Studio](https://denchisoft.com/). Studio’s [MOC3 comparison](web/README.md#对照实际导出包) can load Live2D Cubism Core from a local VTube Studio installation to compare the exported model with the preview frame by frame. AstraLayering does not redistribute Cubism Core.

We also thank [Krita](https://krita.org/) for layered artwork and compositing, [Three.js](https://threejs.org/) for real-time rendering, [Upscayl](https://github.com/upscayl/upscayl-ncnn) for image upscaling, and [FFmpeg](https://ffmpeg.org/) and [Playwright](https://playwright.dev/) for recording and checking motion previews.

---

[Sample projects and credits](demos/readme.md#历史案例与署名) · [LGPL-3.0-only](LICENSE) · [Accompanying GPL text](COPYING)

<sub>AstraLayering is licensed under [LGPL-3.0-only](LICENSE). The two in-process Krita Python bridge plugins ([`web/krita/astra_layers.py`](web/krita/astra_layers.py) and [`.agents/skills/live2d-maker/shared/krita/bridge/astra_bridge.py`](.agents/skills/live2d-maker/shared/krita/bridge/astra_bridge.py)) call Krita and PyQt5 APIs and are separately licensed under [GPL-3.0-or-later](COPYING). Krita itself is installed by the user and is not redistributed with AstraLayering.</sub>
