# 涟漪 · Ripple

涟漪是一个可以自己部署的中文博客。鼠标从首页划过，深绿色的湖面会泛起一圈圈水纹；往下读，水色慢慢过渡到浅蓝。打开写作页，光影还在纸面四周流动，中央留给文字。

![涟漪首页的水面交互实录](docs/media/ripple-home.webp)

## 读者能拨动的水面

鼠标移动和手指触碰都会在落点激起涟漪。即使停下，水面的光纹也会继续缓缓变化。深色模式有自己的水色；开启系统的「减少动态效果」后，页面会减弱动画。浏览器不支持 WebGL 时仍可阅读。

## 把一篇 Markdown 直接贴进来

在「即时排版」里按下 `Ctrl+V` 或 `⌘V`，标题、引用、表格和代码块就落在光标所在的位置。独占一行的 `[TOC]` 会生成随标题更新的目录。随时可以切到源码、预览，或按一次撤销整段粘贴。

![使用示例草稿展示即时排版和文章目录](docs/media/writing.webp)

- **配图和封面。** 截图可以直接粘贴，图片也可以拖进正文。正文图片可调整对齐，读者点击即可放大；上传封面后可以拖动、缩放，自己决定卡片显示哪一部分。
- **草稿和发布。** 写到一半可以关掉页面，下次从本机草稿继续。显式保存后同步到服务器，每篇文章都可以设为公开或仅自己可见。
- **独立的阅读入口。** 读者无需登录就能阅读公开文章。后台在独立域名上运行，私密文章和仅由私密文章引用的上传图片受服务端鉴权保护。
- **阅读时的声音。** 点开角落的音符可以开启水声。会员也可以连接自己的网易云账号、浏览歌单；歌曲可用性和音质取决于上游服务。

## 在本机运行

需要 Node.js 22 和 npm。在 PowerShell 7 中执行下面的命令，自行设置本机编辑账号的密码。

```powershell
npm ci
Read-Host '设置编辑密码' -MaskInput | node server/provision.mjs editor
npm run dev
```

打开 <http://localhost:5173>，使用用户名 `editor` 和刚设置的密码登录。首次启动会加载六篇示例文章。账号文件和后续保存的数据默认写到本机的 `.local/`。

macOS 和 Linux 的 Bash 用户可以用下面的命令代替 PowerShell 的设置密码步骤。

```bash
read -rs -p '设置编辑密码：' ripple_password
echo
printf '%s' "$ripple_password" | node server/provision.mjs editor
unset ripple_password
```

## 构建与验证

```sh
npm run build
npm start
```

默认预览地址是 <http://localhost:3000>。运行 `node --test server/*.test.mjs` 可验证服务端；浏览器测试使用 Playwright，登录密码由 `RIPPLE_TEST_PASSWORD` 提供。生产需要 Node 服务处理登录、文章可见范围与上传。[部署示例](deploy/DEPLOYMENT.md)

React · TypeScript · Tiptap · WebGL · Node.js。随项目提供的字体许可位于 [public/fonts](public/fonts)。
