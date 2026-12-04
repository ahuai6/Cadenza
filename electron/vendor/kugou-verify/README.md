# 酷狗验证页的行为采集脚本

`verifycode.js` 与 `verifycode_bg.wasm` 是酷狗自己的验证脚本，原样取自开源项目 KuGouMusicApi v1.6.0（MakcRe，MIT 许可）的 `public/verify-pkg/`，没有改动。

用途：酷狗要求验证身份时，`electron/kugou-verify.cjs` 打开一个小窗口，由用户本人完成腾讯滑块或短信验证码。这个脚本在窗口里记录用户的真实鼠标与按键操作，生成酷狗验证接口要的 `sid` 与 `edt`，和酷狗官方网页里的做法相同。Cadenza 不编造这些数据；上游另有一个按随机轨迹生成数据的 `util/generate_simulate.js`，没有采用。

更新时从同一路径取新版本，核对文件来源后替换，并重跑 `tests/online-qq-kugou.cjs` 里验证窗口的测试。
