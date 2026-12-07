# 服务费后台配置与金色金额验收／上传记录

- 时间：2026-12-07（CST）。
- 产品代码提交：`744ced4d902b03585a6b71653aebb24f69462ae0`，由 `3f24f18` 正常 fast-forward 直接推送到 `origin/main`，未 force push。
- 范围：`data/content.js`、`pages/service-flow/service-flow.js`、`pages/service-flow/service-flow.wxss`、`scripts/test-service-flow.cjs`。本记录和附件为开发资料，由现有 `packOptions.ignore` 的 `docs/` 排除，不进入小程序包。

## 最终行为

统一内容加载器适配顶层 `serviceFlow.fees`，仅接受四个正安全整数，保留接口顺序。服务流程页每次展示通过既有内容加载器刷新，首次等待请求时已有包内价格；合法后台值以 `¥` 加金额覆盖默认金额，三语天数标签仍使用 `utils/i18n.js`。缺字段、格式不正确及离线回包均恢复当前语言的包内默认价格，后台值不会修改本地词条。金额颜色恢复为 `#D8C396`。

## 验证

- 修改前 `node scripts/run-tests.cjs`：退出码 1，46/47 通过；唯一失败为已有 `test-service-flow.cjs` 仍期待旧价格 188/288/388/488，与基线词条 388/588/788/1168 不符，见 [baseline-tests.log](./2026-12-07-fee-remote/baseline-tests.log)。
- 修改后 `node scripts/test-service-flow.cjs`：退出码 0。实际加载内容适配器再执行页面生命周期，验证发布价格及不同后台价格 401/602/803/1204 的优先级；空数组、3 项、5 项、字符串、字符串元素、0、负数、小数、NaN、Infinity、稀疏数组、字段缺失与离线均回退四个默认值；三语天数标签与原词条不变。
- 修改后 `node scripts/run-tests.cjs`：退出码 0，47/47 通过，包含既有线上内容 GET 集成检查，见 [final-tests.log](./2026-12-07-fee-remote/final-tests.log)。无本次引入的失败。
- `git diff --check`：退出码 0。
- 实际接口：[GET /api/content?country=greece&includeAttractionDetails=false](https://sy-greece.com/api/content?country=greece&includeAttractionDetails=false)，2026-12-07 11:21:09 CST 为 HTTP 200。真实回包经实际 `data/content.js` 和页面逻辑渲染为 `¥388`、`¥588`、`¥788`、`¥1168`，标签为 1 天、2-5 天、6-9 天、10 天以上，见 [live-content-evidence.json](./2026-12-07-fee-remote/live-content-evidence.json)。
- 微信开发者工具模拟器（2026-12-07 11:26:00 CST）：通过 `miniprogram-automator` 连接本机 CLI 自动化端口，打开真实服务流程页，读取四个 `.fee-amount` 文本均正确；四个 computed color 均为 `rgb(216, 195, 150)`，见 [simulator-evidence.json](./2026-12-07-fee-remote/simulator-evidence.json) 与 [页面截图](./2026-12-07-fee-remote/service-flow-simulator.png)。截图已目视核对，金额区四个金额完整可见。此为开发者工具模拟器验证，未做物理手机验收。

## 上传与发布状态

- 沿用用户既有“上传即体验版”的称呼：**已上传体验版，未提审、未发布；提审／发布需要你在微信后台操作。**
- 实际上传工具：`/Applications/wechatwebdevtools.app/Contents/MacOS/cli upload`，使用本工作区绝对路径。CLI 已登录，命令退出码 0，回执 `✔ upload`。
- 上传版本：`1.0.202612071122-fee-remote`。
- 实际包体：**885,141 字节，CLI 显示 864.4 KB**，见 [upload-info.json](./2026-12-07-fee-remote/upload-info.json) 与 [upload.log](./2026-12-07-fee-remote/upload.log)。
- 证据边界：CLI `upload` 原始回执只能独立证明上传成功；本轮没有登录微信公众平台核对后台体验版标记，也没有提审或发布回执。没有把上传成功宣称为正式上线。
- 人工入口：[微信公众平台](https://mp.weixin.qq.com/) → 管理 → 版本管理。登录可能需要管理员扫码；本轮未执行管理员认证、提交审核或正式发布。

## 总日志交接

按本仓库 `AGENTS.md` 的 Project Log Handoff，父仓库规范日志 `S-SY/update-log.md` 由 `sy-main-1008`／主协调会话维护。本工作区不跨仓编辑，完成回报将提供本记录、上传状态与证据，请主会话同步总日志；此项未在小程序工作区直接执行。
