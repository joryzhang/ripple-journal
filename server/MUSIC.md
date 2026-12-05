# 音乐接口与公开站隔离

## 公开站发布架构

读文章不需要登录；公开音乐使用独立的会员会话，登录后扫码连接本人的网易云账号。后台写作会话不能代替会员会话，公开会员也不能访问文章编辑功能。本节描述本次发布架构，既有后台接口及历史上线记录见下文。

`ripple-public-music` 运行 `node server/public-music-start.mjs`。Traefik 只将 `reader.example.org` 的 `/api/music/` 与 `/api/member/` 路径转给它；`/api/member-invites` 仍由后台网站鉴权后代理到内部服务，公开域名不提供该管理入口。两组路由使用同一 HTTPS 域名，不为音乐容器发布宿主机端口。

会员数据使用 `MEMBERS_FILE=/var/lib/ripple-members/members.json`，不使用后台账号文件。`MEMBER_ADMIN_KEY_FILE=/run/secrets/member-admin.key` 仅供博客与音乐服务之间的邀请管理鉴权，不进入前端、环境变量值或请求日志。部署脚本首次生成随机 key，文件由 uid 1000 持有、0400；以后发布沿用该文件，不轮换或打印它。

公开音乐容器只挂载只读应用、会员目录与该内部管理 key，不挂载后台账号、文章或后台网易云登录状态。每位访客的网易云状态、二维码和退出操作隔离，不复用后台的单账号 provider。未登录会员访问公开 `/api/music/status` 或 `/api/member/session` 返回 `401 MEMBER_LOGIN_REQUIRED`。注册需要有效邀请；不能通过公开文章或后台认证接口取得编辑权限。

注册使用用户名、12–128字符密码和一次性邀请码。邀请码为256位随机值，仅摘要落盘，7天有效，消费与新建会员原子提交。后台“会员邀请码”可生成、复制和撤销未使用的码；明文只在生成时返回一次。最多500名会员、100个有效邀请码，会员密码使用独立随机盐和scrypt哈希。会员登录Cookie为host-only、HttpOnly、Secure、SameSite=Strict，最长8小时；不保存到localStorage，也不能替代后台Cookie。

仅打开播放器才查询会员状态，登录会员后点击连接才生成网易云二维码。网易云凭据仅保留在服务器内存，闲置30分钟或绝对8小时后清除，退出/服务重启也清除。每会话独立provider和最多8个短期列表缓存；共享SDK Worker最多4个在途操作，固定30秒空闲保温，终止完成前不创建后继Worker。正常扫码固定3秒轮询，服务端检查最短2.8秒；没有随机时间抖动。

初始保护值：每IP注册5次/10分钟、登录10次/15分钟，密码操作最多2并发；音乐每会话90次/分钟、每网站账号120次/分钟、每IP180次/分钟；播放取址每会话12次/分钟且每账号20次/分钟；新二维码每IP/账号5次/10分钟、全站30次/10分钟，最多8个同时扫码、100个音乐会话。匿名登录注册预算与已登录会员预算分离，拒绝的单IP流量不会继续消耗全局额度；低成本匿名session查询不消耗认证全局预算。各状态表有TTL和容量上限，超限返回429，不排无限队列。

容器限制为 1 CPU、512 MiB 内存、64 PIDs，使用 uid 1000、只读文件系统与 32 MiB `/tmp`。应用分别限制注册、登录、扫码、轮询和并发；入口限流不能替代逐会话配额。公开音乐异常或达到限额时，独立博客容器继续提供阅读服务。宿主机共享网络与总资源仍需监控，容器隔离不等于无限容量。

两站的播放器均通过 POST `/api/music/playback` 提交歌曲 ID 和音质，默认请求 `lossless`。公开站在服务器上使用该访客自己的网易云会话取址，返回经过验证的官方 CDN 地址，浏览器直接从 CDN 播放。私人后台返回与当前登录会话绑定的站内音频票据。

完整发布包新增 `public-music.mjs`、`public-music-start.mjs`、`members.mjs`、`member-invites-proxy.mjs`。候选预检仅使用临时内存账号、随机内部 key 和独立临时会员文件，不读取生产会员、key、后台账号或 Cookie。公开会员注册、登录、退出和音乐隔离通过假上游验证，不创建真实扫码请求。Compose 重建和回滚使用 `--remove-orphans`，只处理 `ripple-blog` 项目，回滚旧单容器版本时移除新增 sidecar；会员数据与内部 key 保留，不打包进发布文件。

## 后台音乐接口

功能入口是全局 `MusicPlayer`，在路由外只挂载一次。默认仅显示半透明圆形音乐图标，首次打开才查询网易云状态。音频单实例跨站内路由保持，面板关闭不会暂停；真实暂停、退出或刷新页面会停止。网站登录页不加载私人播放器。

## 服务边界

这是 `@neteasecloudmusicapienhanced/api@4.41.1` 的私有适配层，不是网易云官方网页 SDK。所有路由都先验证网站会话，写操作另验证明确配置的 Origin。错误格式沿用 `{error:{code,message}}`，响应 `Cache-Control: no-store`。网站会话失效为 `401 UNAUTHENTICATED`，网易云登录过期为 `401 MUSIC_LOGIN_REQUIRED`，两者在界面分别处理。

| 方法与路径                            | 请求                      | 成功结果                                                                      |
| ------------------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| GET `/api/music/status`               | —                         | `connected`、可选 `profile`                                                   |
| POST `/api/music/login/start`         | —                         | `loginId`、PNG `qrImage`、毫秒 `expiresAt`                                    |
| POST `/api/music/login/check`         | `{loginId}`               | `state`: `waiting` / `scanned` / `expired` / `connected`，可选 `profile`      |
| POST `/api/music/logout`              | —                         | `{connected:false}`                                                           |
| GET `/api/music/playlists`            | `offset=0&limit=30`       | `items`、`hasMore`、`nextOffset`                                              |
| GET `/api/music/playlists/:id/tracks` | `offset=0&limit=50`       | 同上                                                                          |
| POST `/api/music/playback` | `{id, quality}` | 播放地址、实得音质及试听状态 |
| GET / HEAD `/api/music/audio/:ticket` | 可选单段 Range | 私人后台音频及分段响应 |

歌曲与歌单 ID 为十进制字符串；列表每页 1–100 项。JSON 请求不超过 2 KiB。404 表示不存在的适配层路由，405 带 Allow，400 表示参数错误，403 表示来源不允许，502 / 503 / 504 表示上游或组件失败。接口不接受上游 URL、代理、换源或任意第三方方法。

二维码轮询间隔固定 3 秒，没有随机延迟。`loginId` 绑定发起扫码的站内会话，浏览器不持有二维码内部 key 或网易云 Cookie。Cookie 使用临时文件加 rename 原子保存；权限请求为目录 0700、文件 0600，Windows 仍需由目录 ACL 约束。同一网站账号的已登录设备共享这一个网易云账号。退出使用代际计数，防止在途登录重新落盘。

选择音质时，服务器按该档位向网易云请求播放地址。面板展示上游返回的实际音质、编码、码率和试听状态。私人后台的音频票据支持播放进度拖动，公开站使用官方 HTTPS 音频地址。

## 运行与部署

本地仍使用 `npm run dev`，也可 `npm run build` 后 `npm start`。可设置 `ACCOUNT_FILE` 使用隔离的本地测试账号；不要覆盖已有用户账号。生产依赖通过 `npm ci --omit=dev --ignore-scripts` 安装，Node.js >=22。音乐相关服务端模块须与 `app.mjs`、`start.mjs` 一同部署，不能只发布 dist：

- `music.mjs`、`music-provider.mjs`、`music-api.mjs`、`music-worker.mjs`。
- 项目 `package.json`、`package-lock.json` 与相应生产 `node_modules`。
- 完整 `dist/`、`deploy/compose.server.yml`、`deploy/preflight.mjs` 一并放入完整发布包；生产依赖在服务器新版本目录内安装，不上传本机 `node_modules`。
- `MUSIC_SESSION_FILE=/var/lib/ripple-music/session.json` 指向独立的私有持久化卷；目录为 1000:1000、0700，状态文件为 0600，不能挂到静态资源目录。
- 保留静态目录、站内账号、域名、Origin、HTTPS、反向代理与现有登录保护配置。

生产容器从 `/opt/ripple-blog/app-current` 只读挂载完整应用到 `/app`，以 `node server/start.mjs` 启动；版本保存在 `/opt/ripple-blog/app-releases/`。静态资源仍从 `/var/www/ripple/current` 提供。容器继续使用非 root 用户、只读文件系统、512 MB / 64 进程限制，只有音乐状态卷与受限 `/tmp` 可写。第三方包使用系统临时目录存放匿名状态，`/tmp` 已配置 32 MiB、`noexec,nosuid,nodev` 的 tmpfs。

`deploy/deploy-server.sh` 校验完整包摘要及归档成员，在未启用的新版本目录安装生产依赖，再用同一固定 Node 镜像及生产资源限制运行 `deploy/preflight.mjs`。预检只在 127.0.0.1 随机端口启动临时实例，账号密码只在内存中随机生成，音乐状态位于独立临时目录；不读取现有账号、Cookie，也不输出二维码、凭据或播放签名。预检成功后才备份旧 Compose 和应用、静态链接，原子切换版本，等待健康并检查公网鉴权。详细路径和打包流程见 [部署说明](../deploy/DEPLOYMENT.md)。

切换后的命令失败或收到 HUP / INT / TERM 时恢复旧 Compose、`app-current`、静态 `current` 和 `previous`，再重建旧容器，累计报告恢复步骤的失败状态。手动回滚同样要恢复服务与静态版本；旧版本和首次迁移前的服务目录保留。音乐状态位于版本目录之外，回滚时保留，不能将它放入发布包。本机与线上分别扫码登录，不上传本机状态。

不要记录 Cookie、请求体、二维码 key 或播放签名地址。上游包在错误分支可能打印原始响应，因此真实调用在独立 Worker 中运行，stdout / stderr 被消费并丢弃；父进程仅接收脱敏后的错误。`ENABLE_GENERAL_UNBLOCK`、`ENABLE_PROXY`、`ENABLE_RANDOM_CN_IP` 均关闭，模块调用固定官方域名、加密方式和 `unblock:false`。

Worker 在首次真实接口请求时创建，仅提供固定的八个内部方法；参数经内存消息传递，不进入命令行或环境变量。并发请求用独立编号关联，任一请求超时会终止该 Worker 并安全拒绝其全部在途请求，后续请求可重新创建。请求期间调用 `ref()`；全部请求完成后先 `unref()` 再立即终止空闲 Worker，因为消费 stdout / stderr 会使 Node 的内部标准输出端口继续引用事件循环，单独 `unref()` 不足以让命令行退出。账号 Cookie 和二维码状态始终由 provider 持有，Worker 重建不会清空登录；代价是串行请求需要重新加载上游包。

依赖审计：已将间接 `basic-ftp` 锁定到修复版本 6.2.3。`node-forge@1.4.0` 仍有尚无发行版修复的签名校验公告 GHSA-86w9-cpqp-85rv；本适配层使用的是固定网易云公钥的 RSA 加密，不调用该签名校验功能。不能据此称依赖审计完全无告警，后续应继续更新上游包。

## 验证

`npm run test:auth` 验证原网站登录；`npm run test:music` 验证 Cookie 不外泄、扫码状态、分页、退出竞态、服务器分档取址和后台音频代理以及开发隐藏路径。浏览器 `tests/music.spec.ts` 使用本地 mock 验证界面与路由持久性，不能将其结果当成真实账号完整播放验证。
