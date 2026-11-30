# 后台音频与断点续播

实施范围仅 S-SY-MpApp；未访问 Website 仓库、生产 API、生产音频或微信管理后台，未上传体验版或发布。

## 实现

- `app.json` 声明 `requiredBackgroundModes: ["audio"]`；`utils/audio-player.js` 懒创建全局唯一 BackgroundAudioManager，首页试听与音频详情页共同使用。应用只在实际播放时创建音频引擎。
- 页面隐藏、返回及卸载只保存检查点并解除界面订阅，不停止或销毁全局引擎。回前台读取引擎真实 currentTime；内容列表刷新不会重置音源。应用回前台以及返回音频详情会回查完整播放权限，失权或回查失败即停止旧 full 流。
- 同音轨、同账号、同模式、同版本、同有效音源的暂停恢复直接 play；换曲或签名地址更新时保存当前位置，更换音源，并在可播放后 seek。资源错误丢弃内存里的旧授权，下一次点击先鉴权再恢复。
- 进度按账号 ID / 音轨 ID / preview 或 full / 内容版本隔离，保存 position、duration、completed、updatedAt；每次前台进度更新按 5 秒节流保存，暂停、切曲、隐藏时保存，回前台补读引擎位置。只保留最近 100 条有效记录，拒绝缺字段、负数、越界、非有限数值及损坏存储。
- 本地记录不保存签名 URL、访问 token 或权限凭据；无法确定身份的已登录会话不写入 guest 历史。所有 full 播放仍须通过原有 access 接口与有效年会员双门槛，并检查有限的有效期限；本地 full 历史仅是播放位置。
- 完全退出后不自动播放；打开原音轨显示「继续听」，点击后鉴权续播。自然结束标记完成，显示「已听完 · 重新播放」，只有明确点击才重播。试听与完整进度互不借用；权益降为试听后只能从试听自己的记录恢复，拖动不能超过试听范围。
- 优先使用 metadata 的 audioVersion / version / updatedAt / updated_at；旧数据退化为时长及无查询参数的媒体路径指纹。后端若原路径、时长均不变地替换音频，必须提供并更新版本字段，否则客户端无法识别内容更新。
- 首页试听与详情播放互斥，共用一个引擎；原生视频 `bindplay` 暂停音频，保留位置，视频结束不自动恢复音频。
- 简中、繁中、英文同步新增「继续听」「已听完 · 重新播放」「试听资源暂不可用」文案。

## 试听资源边界与后端交接

后台播放不能依靠页面 setTimeout 或 onTimeUpdate 截断：微信文档明确 BackgroundAudioManager.onTimeUpdate 仅在前台回调。客户端可播放后检查资源实际 duration：超出试听上限（最多 60 秒，允许 0.25 秒封装误差）拒绝继续播放；尚未确认时长的试听在应用进入后台时请求暂停，不能据此宣称未知资源可安全后台试听。真实后台试听必须使用服务端裁剪资源，后端不能把完整文件重命名为 preview 或仅在前端限制进度。

本仓存在一个既有缓存样本 `.preview-tmp/acropolis-human-video-preview.m4a`，ffprobe 实测 duration=60.000000 秒、size=859107 字节；这仅证明该本地样本有 60 秒内容，不能证明它对应当前首页配置，也不能替代所有线上 previewUrl 的核验。HTTP fixture 只含元数据与地址，不含实际音频；未访问生产，无法确认全部景点/专辑/首页试听均已裁剪，不能把这一项判为通过。

请 Website 会话独立核验并回传去敏证据：每个入口实际 preview 与 full 的可解码时长、试听上限、资源是否真裁剪、签名有效期、失权控制与 Range/网络重连行为。长时间锁屏时 JS 可能被挂起，后台不能靠客户端定时刷新签名；若服务器的 URL 寿命不足以支持正常长音频收听或 Range 重连，须由 Website 侧处理，MpApp 不扩大签名权限或保存临时地址。

## 本地验证

执行 `node scripts/run-tests.cjs`，逐个运行全部 `scripts/test-*.cjs`；每项在独立 Node 进程内执行，并仅为本仓 `.js` 安装 CommonJS 测试加载器，避免开发者上级目录的 `type: module` 干扰原生小程序模块。此加载器和所有测试文件均位于上传排除的 scripts 目录，不改变运行时配置。

- `test-background-audio.cjs`：全局单例、同源暂停恢复不重设 src、换签名续播、延迟 seek、断点持久化、账号/音轨/版本/模式隔离、完成与显式重播、拒绝过期/缺失授权、损坏存储、未知/超长试听保护、启动超时与 stop 错误重入保护。
- `test-audio-lifecycle.cjs`：真实详情页与首页代码的隐藏/返回/卸载、回前台权限回查、失权停止 full、签名过期与错误后重新鉴权并恢复位置、单引擎仲裁、视频暂停音频，以及三语文案。
- 原有音频测试已从「页面销毁引擎」「试听靠页面计时器」更新为后台单引擎与实际试听音源边界；其余内容、支付、鉴权与页面测试继续执行。
- 静态检查 JSON 合法、app/pages/utils 仅一处 getBackgroundAudioManager、生产页面没有 InnerAudioContext 或音频 destroy 残留；Node 语法检查与 git diff --check。

本轮全量结果：47/47 检查通过；app.json / project.config.json 均为合法 JSON，25 个变更脚本通过 Node 语法检查，git diff --check 通过。

以上是隔离客户端测试，不是真机锁屏验收。

## 必须人工完成的 iOS / Android 真机清单

分别记录机型、系统版本、微信版本、基础库版本、测试音轨与会员状态；使用开发/体验版测试能力，不把模拟器结果当真机锁屏结果。

1. 有效会员完整音频播至 1 分钟以上，锁屏 2–5 分钟；确认持续出声、解锁后进度正确，系统播放/暂停控制与界面一致。
2. 切其他微信会话，再切其他 App，各停留 2–5 分钟；返回后不重新从头播放，暂停状态不会被页面打开自动改成播放。
3. 返回列表、进入首页、重进同音轨、切换另一曲目；确认只有一路声音、各音轨进度独立；播放视频后音频暂停且位置保留。
4. 完全退出小程序后重开：不自动播放；点击「继续听」后鉴权并从最近检查点恢复。杀进程前最后一个检查点之后的后台进度可能无法持久化，不承诺杀进程后继续播放或零误差恢复。
5. 完整音频听完后重进：保持完成状态、不自动从头；明确点击「重新播放」才从零开始。
6. 未登录/非会员试听：验证真正裁剪文件、实际结束、锁屏期间也不会超过资源时长，拖动/倍速/反复返回不进入 full；试听与会员 full 记录互不串用。
7. 试听后开通会员、会员到期/退出账号/换账号、签名过期、403、断网与 Range 重连：回查权益，失权停止旧 full，成功取得新授权后恢复相应模式的位置，不重用失败 URL。
8. iOS 静音开关、蓝牙/耳机、系统音频打断及 Android 系统 stop 错误作为平台兼容项记录；检查系统面板的标题、封面、暂停恢复与完成状态。

## 官方依据与发布边界

- [wx.getBackgroundAudioManager](https://developers.weixin.qq.com/miniprogram/dev/api/media/background-audio/wx.getBackgroundAudioManager.html)：全局唯一背景音频管理器；切后台可继续播放；后台不可通过 API 操纵播放状态；正式版后台能力需审核。
- [app.json 全局配置](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html)：requiredBackgroundModes 的 audio 声明，开发/体验版与正式版审核差异。
- [BackgroundAudioManager](https://developers.weixin.qq.com/miniprogram/dev/api/media/background-audio/BackgroundAudioManager.html)：设置新的 src 自动播放、startTime/seek、系统控制事件与仅前台触发的进度更新。

本次只提交推送源码，不上传、不发布、不更改微信后台能力配置；正式版是否允许后台播放仍须经微信审核并完成真机验收。
