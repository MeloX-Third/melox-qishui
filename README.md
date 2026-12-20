# MeloX 汽水音乐

汽水音乐插件开发版支持歌曲搜索、推荐、歌单和歌词。受审核的归档在兼容宿主上可启用匿名车机搜索和 KRC 歌词读取；车机搜索的续页沿用同一批次和接口，车机凭据不会发给插件。启用新能力需宿主开关和完整归档审核，未审核时仍使用兼容路径。

车机扫码、私库、收藏和授权媒体请求使用宿主绑定的车机账号；PC 登录是独立兼容通道。CDN、账号与新包的实际联调仍待验收。

运行 `npm test` 验证模拟响应，运行 `npm run build` 生成 `.melox-plugin`。插件源码使用 GPL-3.0-only。打包脚本的许可见 `BUILD-SCRIPT-LICENSE`。字段映射参照 MeloX Android 的汽水音乐实现及 [qishui-api](https://github.com/guowenye/qishui-api)。
