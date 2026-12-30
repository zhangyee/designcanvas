# DesignCanvas

English · [简体中文](README.zh-CN.md)

**DesignCanvas is a local UI design canvas for coding agents.** Ask your agent to design a screen or user flow in your project. It draws the screens as artboards in Studio, where you can watch the design take shape, compare variants, and click an element to leave feedback for the next revision.

Studio saves designs in your project's `.designcanvas/` directory. When you're ready to update your application code, ask the same agent to implement the design you picked.

![DesignCanvas Studio draws the left and right window guidance on the final Window Atlas artboard beside the finished route map and gallery.](docs/window-atlas/studio-drawing.webp)

## Install

Requires macOS 14 or later, Node.js 22.20 or later with npm, and a local coding agent such as Codex or Pi.

```sh
npx skills add https://github.com/zhangyee/designcanvas
```

Follow the prompts to choose your agent and installation scope.

## Try your first design

Open the project in Codex and enter the prompt below. In Pi, use `/skill:design` in place of `$design`.

```text
$design Design Window Atlas, a mobile guide to views on the Bernina Line.
Use Swiss railway wayfinding for the route and MoMA's collection layout for
the photo gallery. Let me reverse the route, compare the left and right
windows, and open a photo that shows which side to sit on in each direction.
```

1. Review the design brief in chat and confirm it. Studio opens after the agent saves the first section.
2. In Studio, press `C` and click an element to leave a comment. Return to chat and ask the agent to address the Studio comments.
3. Click **Play** to try the prototype. When you've picked a version, name the design task or version in your implementation request.

See the [Window Atlas design system](docs/window-atlas/DESIGN.md) used in the demo.

## What you can do in Studio

- Watch your agent draw new artboards and preview revisions to existing ones.
- Arrange artboards on one canvas, compare variants, and add text or notes.
- Attach comments to elements or regions so the agent can locate what you want changed.
- Follow prototype links in fullscreen, switch artboards with the arrow keys, and zoom in to inspect details.
- Save and restore design versions. Export artboards as PNGs or PDF pages, or export the entire canvas as one PDF page.

## Build from source

Run these commands in a Git checkout on macOS with the Swift toolchain and macOS SDK installed.

```sh
npm ci
npm run build
npm test
```

The [CI workflow](.github/workflows/ci.yml) verifies the project on macOS. The [release workflow](.github/workflows/release.yml) builds and verifies the package on a version tag, then publishes `designcanvas-cli` to npm through Trusted Publishing.

To enable publishing, register the package name on npm and configure `zhangyee/designcanvas`, `release.yml`, and the `alpha-release` environment in [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). The publish job also requires the audited release receipt in the protected GitHub environment.

## License

[GPL-3.0-only](LICENSE)
