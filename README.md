# 随机化城镇地图步兵与载具作战游戏测试

基于浏览器的步兵与载具作战游戏试玩项目。

## 在线试玩

[打开《掩体实验场》试玩版](https://cover-lab-playtest.earnedgeode1.chatgpt.site/)

## 单 HTML 试玩版

[下载单 HTML 游戏](https://github.com/Mikkami81/randomized-town-combat-test/raw/refs/heads/main/downloads/CoverLab-Single.html)

下载后双击文件，使用支持 WebGL 2 的现代浏览器打开。该文件包含游戏资源和后台 Worker，无需安装 Node.js。直接以本地文件打开时，多人匹配依赖站点后端，不能保证可用；多人试玩请使用上方的在线试玩版。不同浏览器对本地文件和图形功能的限制可能不同。

## Windows 试玩版

[下载 Windows x64 试玩包](https://github.com/Mikkami81/randomized-town-combat-test/raw/refs/heads/main/downloads/CoverLab-Windows-x64.zip)

下载后解压整个压缩包，打开文件夹中的 `CoverLab.exe`。请保留其旁边的 DLL 文件和 `dist` 文件夹。需要 Windows x64 和 Microsoft Edge WebView2 Runtime；该运行时通常已随 Windows 安装。

启动器目前未签名，Windows Smart App Control 等安全功能可能阻止运行。如果遇到拦截，可以使用上方的在线试玩链接。

## 制作与设计说明

[下载制作思路与项目说明](https://github.com/Mikkami81/randomized-town-combat-test/raw/refs/heads/main/downloads/Project-Design-Notes.zip)

压缩包包含游戏设计、BOT 设计、建筑资产规范、PUSH 模式设计、当前项目状态和代码交接说明。

## 从源码构建

安装 Node.js 和 pnpm 后，在项目根目录执行 `pnpm install`，再执行 `pnpm build`。构建产物位于 `dist`；Windows 启动器构建脚本为 `launcher/Build-Windows.ps1`。

执行 `pnpm build:single` 可在 `single-dist/index.html` 生成单 HTML 版本；修改游戏后需要重新构建该文件。

站点源码快照位于 `site-backup`，数据库数据和站点运行时环境变量不包含在仓库中。
