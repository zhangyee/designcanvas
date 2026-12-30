# DesignCanvas

[English](README.md) · 简体中文

**DesignCanvas 是一款配合编程助手使用的本地 UI 设计画布。** 在项目对话中描述一个界面或一段操作流程，助手会在 Studio 里逐步画出设计稿。你可以在同一张画布上比较多个方案，也可以点选具体元素留言，让助手按反馈修改。

Studio 把设计稿保存在项目的 `.designcanvas/` 目录中。选定方案后，可以请同一个助手把设计实现在项目里。

![Studio 在车窗图鉴的最后一张画板上实时绘制左右窗对照，旁边是已完成的线路图和右窗图鉴。](docs/window-atlas/studio-drawing.webp)

## 安装

需要 macOS 14 或更新版本、Node.js 22.20 或更新版本（含 npm），以及 Codex 或 Pi 等本地编程助手。

```sh
npx skills add https://github.com/zhangyee/designcanvas
```

按提示选择编程助手和安装范围。

## 试做第一个设计

在 Codex 中打开项目，输入下面的提示词。使用 Pi 时，把 `$design` 换成 `/skill:design`。

```text
$design 设计一款伯尔尼纳铁路车窗图鉴。线路页参考瑞士铁路导视，摄影图鉴参考 MoMA 馆藏的网站排版。
让我切换行驶方向、比较左右窗景，并打开一张照片，查看去程和回程各该坐哪一侧。
```

1. 在对话里核对并确认设计简报。助手保存首个区块后，Studio 会自动打开。
2. 在 Studio 按 `C`，点击要修改的元素并留言。回到对话里，让助手根据 Studio 评论修改。
3. 点击 **Play** 试用原型。选定方案后，告诉助手要实现哪个设计任务或版本。

动图采用了这份[车窗图鉴设计系统](docs/window-atlas/DESIGN.md)。

## Studio 能做什么

- 观看助手逐步绘制新画板，预览已有画板上的改动。
- 在同一张画布上排列画板、比较方案，添加文字和便签。
- 在元素或区域上留言，让助手定位要改的位置。
- 全屏预览原型，沿链接或用方向键切换画板，放大检查细节。
- 保存和恢复设计版本。可导出画板 PNG、多页 PDF，或将整张画布导出为单页 PDF。

## 从源码构建

在已安装 Swift 工具链和 macOS SDK 的 Mac 上，从 Git 检出的仓库目录运行以下命令。

```sh
npm ci
npm run build
npm test
```

[CI 工作流](.github/workflows/ci.yml)在 macOS 上验证项目。[发布工作流](.github/workflows/release.yml)由版本标签触发，构建并验证软件包，再通过 npm Trusted Publishing 发布 `designcanvas-cli`。

启用发布前，先在 npm 注册包名，再在 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 中绑定 `zhangyee/designcanvas`、`release.yml` 和 `alpha-release` 环境。发布任务还需要在受保护的 GitHub 环境中配置对应的发布审核凭据。

## 许可证

[GPL-3.0-only](LICENSE)
