# 桌面液态玻璃的设计依据

核查日期为 2026-12-06。范围仅限 Javdex 的 Electron 桌面界面。下表区分资料原意与项目设计判断，具体组件尺寸和交互沿用[桌面 UI 规范](../UI_DESIGN_GUIDELINES.md)与[组件契约](../UI_COMPONENT_CONTRACTS.md)。

## 材质与层次

| 一手资料 | 对 Javdex 的设计建议 |
| --- | --- |
| Apple 将玻璃用于导航和操作层，内容层使用标准材质，并提醒避免玻璃相互叠加。[HIG · Materials](https://developer.apple.com/design/human-interface-guidelines/materials#Liquid-Glass)、[WWDC25 · Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/) | 侧栏、工具栏、菜单和弹窗外壳表现景深。海报网格、表格、日志和设置正文靠底色、分隔线与留白组织。嵌套按钮用边缘高光和状态色，避免每个单元格都做背景模糊。 |
| 常规玻璃（Regular）会调节背景亮度，适合侧栏和文字较多的浮层。高透明玻璃（Clear）主要用于照片和视频，亮背景可能需要压暗。[HIG · Materials](https://developer.apple.com/design/human-interface-guidelines/materials#Liquid-Glass) | 白天与夜晚都给长文本提供稳定衬底。播放和预览的白色控件保留局部暗衬，在亮帧和暗帧上分别核对。 |
| 着色可用来突出主要操作。自定义颜色要在浅色、深色、增强对比度和不同图片背景上检查。[HIG · Color](https://developer.apple.com/design/human-interface-guidelines/color)、[WWDC25 · Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/) | 使用中性底色，强调色集中在主要动作、当前选择和焦点。白天与夜晚分别选择文本、强调色和强调底上的前景色，避免整套反相。 |

## 窗口与侧栏

- Apple 在 [WWDC25 的 AppKit 设计讲解](https://developer.apple.com/videos/play/wwdc2025/310/)中展示了浮动侧栏、相关操作共用玻璃衬底以及无底色的信息标题。Javdex 采用这套层次，把后退和前进放在一起，让当前页面标题直接落在窗口画布上。侧栏开关在两种布局中始终可见。
- [Electron 的自定义标题栏](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar)可以保留系统窗口控件，并向渲染层提供可用的标题栏区域。[拖动区域说明](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions)指出拖动区会忽略指针事件。Javdex 对按钮组显式声明 `app-region: no-drag`，打开模态时停用背后的拖动区域，按系统实际报告的左右边界布置控件。

## 可读性与操作

以下用 WCAG 2.2 作为桌面设计的可测基准。它们不代表已完成整机无障碍验收。

| 依据 | 对 Javdex 的检查建议 |
| --- | --- |
| 普通文本对比度至少 4.5∶1，大号文本至少 3∶1，存在非活动控件等例外。渐变和图像需考虑文字紧邻的实际背景。[1.4.3 AA](https://www.w3.org/TR/WCAG22/#contrast-minimum)、[W3C 技术 G18](https://www.w3.org/WAI/WCAG22/Techniques/general/G18) | 按合成后的最不利背景检查正文、占位符、次要说明、按钮文字和浮层。分别测纯黑、纯白和明暗交错的图片，再检查内容滚过控件下方时的读数。 |
| 识别控件与状态所需的视觉信息相对邻色至少 3∶1，非活动控件等有例外。信息不能仅靠颜色传递。[1.4.11 AA](https://www.w3.org/TR/WCAG22/#non-text-contrast)、[1.4.1 A](https://www.w3.org/TR/WCAG22/#use-of-color) | 单独检查必要图标、勾选标记和输入边界。选中配合形状或勾号，错误配合文字。装饰高光不承担状态识别。 |
| 键盘焦点须可见，获焦控件不能被作者创建的内容完全遮住。指针目标一般至少 24 × 24 CSS px，标准允许间距等例外。[2.4.7 AA](https://www.w3.org/TR/WCAG22/#focus-visible)、[2.4.11 AA](https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum)、[2.5.8 AA](https://www.w3.org/TR/WCAG22/#target-size-minimum) | 用键盘经过侧栏、固定工具栏、滚动区和嵌套菜单，留出完整焦点环。小图标的点击区按外层控件测量。 |
| 交互触发的非必要运动动画应能关闭，属于 AAA 要求。[2.3.3 AAA](https://www.w3.org/TR/WCAG22/#animation-from-interactions) | 减少动效时取消位移、缩放和流动高光，以静态边框、填充与文字反馈状态。 |

## Electron 渲染边界

- [W3C Filter Effects 2 工作草案](https://www.w3.org/TR/filter-effects-2/#BackdropFilterProperty)规定，背景滤镜需要透出部分背景才能看出效果。非根元素的 `backdrop-filter` 计算值只要不是 `none`，就会建立层叠上下文，并成为绝对定位和固定定位后代的包含块。[背景采样范围](https://www.w3.org/TR/filter-effects-2/#backdrop-root)也受祖先透明度、滤镜和遮罩限制。建议只在独立表面使用 `backdrop-filter`，保留全局浮层的定位边界，给背景色设置透明度，保持文字和图标完全不透明。
- [CSS 条件规则](https://www.w3.org/TR/css-conditional-3/#at-supports)允许用 `@supports` 检测属性和值。[减少透明度](https://www.w3.org/TR/mediaqueries-5/#prefers-reduced-transparency)与[减少动态效果](https://www.w3.org/TR/mediaqueries-5/#prefers-reduced-motion)分别表达两种偏好。建议先提供实色表面，再按支持情况增强。收到减少透明度偏好时撤去模糊并提高底色不透明度，保持选择状态和布局不变。
- [Chrome 官方说明](https://developer.chrome.com/blog/css-prefers-reduced-transparency)给出了在 DevTools 的 Rendering 面板模拟减少透明度的方法。模拟可验证样式分支，系统偏好能否传入、连续滚动与播放时的合成开销仍需在目标平台实测。
