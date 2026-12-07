# PixelToggle 像素日夜开关

## React 运行

在本目录使用 Node.js 22.12 或更高版本。打开终端运行：

```sh
npm install react react-dom
npm run dev
```

打开终端显示的本地地址。生成静态发布文件运行 `npm run build`，将 `dist` 部署到静态服务器。构建工具与类型依赖已列在 package.json 中。

```tsx
import { PixelToggle } from "./PixelToggle";

export default function App() {
  return <PixelToggle />;
}
```

在已有 React 项目中，复制 PixelToggle.tsx、PixelToggleEngine.js、PixelToggleEngine.d.ts 和 motion-runtime.ts 到同一目录。组件自带样式及图形。引入模块时不会访问 DOM。

## 选项

| 选项 | 用途 |
| --- | --- |
| checked | 初始日间状态。默认 false 为夜间。更新布尔值会同步开关。 |
| onCheckedChange | 用户用键盘、鼠标或触摸改变状态时，回调接收新的布尔值。初始化或更新选项时不触发。 |
| height | 场景首选高度，单位为 CSS 像素，默认 540。容器宽度不足时按 4:3 缩小。 |
| reducedMotion | 省略时跟随系统。true 立即落位，false 启用动效。 |
| sound | 默认 true，仅真实用户切换时尝试播放轻响。传 false 静音。 |

组件的原生按钮使用 switch 角色。Tab 聚焦后，空格和 Enter 都能切换。横向拖动可越过中点或快速甩动切换。纵向触摸交给页面滚动。每个实例独立维护状态、声音和渲染资源。

## 其他入口

在相应框架的项目中复制同一套核心与下表的入口文件。Vue、Svelte 和 Solid 使用各自项目的标准编译器；Preact 使用 Preact 的 JSX 配置。Vue 入口接收 `onCheckedChange` 回调属性。

| 环境 | 入口 | 使用 |
| --- | --- | --- |
| Vue 3 | VuePixelToggle.vue | 默认导入，在模板中使用 `<PixelToggle />` |
| Svelte 5 | SveltePixelToggle.svelte | 默认导入，使用 `<PixelToggle />` |
| Solid | SolidPixelToggle.tsx | 具名导入 PixelToggle |
| Preact | PreactPixelToggle.tsx | 具名导入 PixelToggle |
| 原生 JavaScript | vanilla.js | 导入 mountPixelToggle，返回实例句柄 |

原生入口只需要 vanilla.js 和 PixelToggleEngine.js。完整的浏览器示例在 demo.html、demo.js 中，运行上述开发服务器后访问 `/demo.html`。

```js
import { mountPixelToggle } from "./vanilla.js";

const host = document.querySelector("#host");
const control = mountPixelToggle(host, {
  height: 360,
  onCheckedChange(day) {
    document.documentElement.dataset.theme = day ? "light" : "dark";
  }
});
control.update({ sound: false });
// 宿主页面卸载时
control.destroy();
```

## 渲染与反馈

默认场景为 720 × 540，开关显示尺寸约 432 × 226。WebGL2 负责轨道、折射、发光与磨砂，遮罩由 Canvas 2D 逐帧绘制。WebGL2 不可用或上下文丢失时会自动启用 CSS 和 Canvas 2D，浏览器恢复上下文后切回。可通过实例的 `element.dataset.renderer` 查看当前采用的方式。主题静止后停止动画循环；页面隐藏时立即归位。开发服务器的原生示例提供复制代码按钮，复制受限时会选中可手动复制的源码。
