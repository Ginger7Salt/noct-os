# 手机访问 NOCT OS（局域网 HTTPS）

在局域网内的手机上以 HTTPS 访问开发服务器，并安装为 PWA（全屏、独立图标）。

## 原理简述

- PWA 的「添加到主屏幕」和 Service Worker 要求 **安全上下文**（HTTPS 或 localhost）。手机通过局域网 IP 访问必须是 HTTPS。
- 我们用 [mkcert](https://github.com/FiloSottile/mkcert) 在 Mac 上生成一个**本地根证书（CA）**，再用它签发一张包含局域网 IP 的服务器证书。手机只要信任这个 CA，浏览器就认为 `https://192.168.x.x:5173` 是合法的。

## 一、Mac 端准备（已完成，重装/换网时参考）

1. 安装 mkcert：

   ```bash
   brew install mkcert
   ```

2. 生成根 CA（首次会自动创建）：

   ```bash
   mkcert -install
   ```

   让 Mac 自己信任该 CA。若提示需要 sudo，可改用：

   ```bash
   security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db "$(mkcert -CAROOT)/rootCA.pem"
   ```

3. 在项目中签发服务器证书（**优先包含 mDNS 域名**，这样路由器换了 IP 也不用重签；IP 用 `ipconfig getifaddr en0` 查询）：

   ```bash
   npm run cert
   ```

   等价于手动执行：

   ```bash
   mkdir -p .certs
   LAN_IP=$(ipconfig getifaddr en0)
   mkcert -key-file .certs/key.pem -cert-file .certs/cert.pem \
     $(scutil --get LocalHostName).local "$LAN_IP" localhost 127.0.0.1 ::1
   cp "$(mkcert -CAROOT)/rootCA.pem" public/noct-os-rootCA.cer
   ```

   > `.certs/` 和 `public/noct-os-rootCA.*` 已在 `.gitignore` 里，**不要提交**。
   > 根 CA 公钥不含私钥，但它的 CN 会带上你的用户名和主机名，且公开后别人可以拿它做证书混淆。

   **证书 SAN 必须包含你手机地址栏里的那个地址。** 校验方法：

   ```bash
   openssl x509 -in .certs/cert.pem -noout -ext subjectAltName
   ```

   不匹配时 Chrome 会**硬拦截**（不给「继续前往」按钮），页面显示「已丢失网络连接」，
   很容易被误判成 Wi-Fi 或防火墙问题。IP 变了就重跑 `npm run cert` 并重启 dev server。

5. `vite.config.ts` 已配置为：检测到 `.certs/key.pem` + `.certs/cert.pem` 时自动启用 HTTPS；删除 `.certs/` 目录即回到普通 HTTP。

6. 启动：

   ```bash
   npm run dev
   ```

## 二、手机端信任证书

手机和 Mac 必须在**同一个局域网**。手机浏览器打开：

```
https://$(scutil --get LocalHostName).local:5173/noct-os-rootCA.cer
```

（此时会提示证书不受信任——正常，继续下载即可。iPhone 对 `.local` 域名支持最好；若下载失败可临时改用 IP 地址下载。）

### iPhone (iOS)

1. 下载描述文件后，到 **设置 → 已下载描述文件 → 安装**。
2. **关键一步**：到 **设置 → 通用 → 关于本机 → 证书信任设置**，打开刚安装的 CA 的开关（完全信任）。
3. 重新访问 `https://$(scutil --get LocalHostName).local:5173`，应无警告。

### Android

1. 下载 `.pem` 文件。
2. **设置 → 安全 → 更多安全设置 → 加密与凭据 → 安装证书 → CA 证书**，选择该文件。
3. 重新访问即可。部分浏览器（Chrome）仍可能拦截，可改用 **Firefox**。

## 三、安装为 PWA

- **iPhone**：用 **Safari** 打开页面 → 分享按钮 → **添加到主屏幕**。
- **Android**：Chrome 打开 → 菜单 → **安装应用 / 添加到主屏幕**。

安装后全屏运行，顶部会自动避开刘海（已做 safe-area 适配）。

> **改了 `index.html` 的 viewport / meta 标签后，必须删掉旧图标重新添加。**
> iOS 在「添加到主屏幕」那一刻就把全屏设置（`viewport-fit=cover`、`black-translucent`）固定下来了。
> 如果图标是在这些标签之前加的，网页窗口会比屏幕矮一截、底部露出色块。
> 解决：长按主屏图标 → 删除 App → 重新走一遍「添加到主屏幕」。

## 四、让 dev server 常驻（可选）

手机上「添加到主屏幕」的 app 本质是书签到 `https://xxxx.local:5173` 的网页，
开发模式下的 [public/push-sw.js](../public/push-sw.js) 只处理推送、**没有离线缓存**，
所以电脑上的 dev server 一停，手机打开就是白屏。

如果希望它开机自启、崩溃自动拉起，可以用 macOS 自带的 launchd 把两个进程做成用户级服务。
仓库不提供现成的 plist，需要自己写两个（`~/Library/LaunchAgents/` 下）：

| 服务 | 命令 | 端口 |
| --- | --- | --- |
| 后端 | `npm run dev:server` | 8787 |
| 前端 | `npm run dev:web` | 5173 |

要点：

- `WorkingDirectory` 指向项目根目录，`ProgramArguments` 用 `npm` 的绝对路径。
- `KeepAlive=true`（退出后自动重拉）、`RunAtLoad=true`（登录即启动）。
- 后端若需要走代理才能访问 LLM，在 plist 的 `EnvironmentVariables` 里加 `HTTP_PROXY` / `HTTPS_PROXY`，
  并把 `localhost`、局域网网段加进 `NO_PROXY`。
- 标准输出/错误重定向到 `~/Library/Logs/` 下的文件，方便排查。

加载与查看：

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.noct-os.dev-server.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.noct-os.dev-web.plist
launchctl list | grep noct-os        # 有 PID 且退出码 0 = 正常
```

> 注意：服务常驻后，终端里就**不要**再手动 `npm run dev`，会端口冲突。

## 注意事项

- **`.certs/` 里有私钥**（`key.pem`），切勿提交到公开仓库——已在 `.gitignore` 中。`public/` 下的 rootCA 只是公钥，但同样已 gitignore，不要提交。
- **路由器换了、IP 变了**：只要一直用 `xxxx.local` 域名访问就没事。若之前用的是 IP，重新执行第 3 步签发命令（换成新 IP），重启 dev server 即可；手机 CA 不用重装。
- 证书有效期到 2029-01，过期后重新签发。

## 安全说明：信任这个 CA 有风险吗？

信任根 CA 意味着：**凡是这个 CA 私钥签发的证书，你的手机都会无条件信任。**

- 私钥（`rootCA-key.pem`）只存在于 Mac 的 `mkcert -CAROOT` 目录，**从未发给手机**；手机拿到的只是公钥证书。
- 风险场景：如果这台 Mac 被盗/被入侵且攻击者拿到该私钥，他可以为任意网站签发伪造证书，去骗**信任了这个 CA 的设备**——这是中间人攻击的前提之一。
- 缓解：这是**个人局域网 + 开发用途**的常见做法（mkcert 就是为此设计的），影响面仅限主动信任过它的少数设备。不用了可以随时删除：
  - iPhone：设置 → 通用 → VPN与设备管理 里删除描述文件，并在证书信任设置里关闭。
  - Mac：`mkcert -uninstall`。
- 替代方案：不装 CA 的话，每次访问都要手动点「高级 → 继续」，且 **PWA 安装不可用**；或者把项目部署到有真实域名的公网，用正规 HTTPS，但数据就上了第三方。

对「只在自己家 WiFi 下给两个人用的小项目」来说，mkcert 是安全性和便利性之间最合适的折中。
