# 随机化城镇地图步兵与载具作战游戏测试

基于浏览器的步兵与载具作战游戏试玩项目。

## 在线试玩

[打开《掩体实验场》试玩版](https://cover-lab-playtest.earnedgeode1.chatgpt.site/)

## Windows 试玩版

[下载 Windows x64 试玩包](https://github.com/Mikkami81/randomized-town-combat-test/raw/refs/heads/main/downloads/CoverLab-Windows-x64.zip)

下载后解压整个压缩包，打开文件夹中的 `CoverLab.exe`。请保留其旁边的 DLL 文件和 `dist` 文件夹。需要 Windows x64 和 Microsoft Edge WebView2 Runtime；该运行时通常已随 Windows 安装。

启动器目前未签名，Windows Smart App Control 等安全功能可能阻止运行。如果遇到拦截，可以使用上方的在线试玩链接。

## 从源码构建

安装 Node.js 和 pnpm 后，在项目根目录执行 `pnpm install`，再执行 `pnpm build`。构建产物位于 `dist`；Windows 启动器构建脚本为 `launcher/Build-Windows.ps1`。

站点源码快照位于 `site-backup`，数据库数据和站点运行时环境变量不包含在仓库中。
