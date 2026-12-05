# 部署 Ripple

应用包含独立的编辑域名和阅读域名。下列名称是文档示例，部署前需要换成自己的域名和地址。

| 配置 | 用途 |
| --- | --- |
| `APP_ORIGIN` | 编辑入口，例如 `https://editor.example.org` |
| `PUBLIC_ORIGIN` | 匿名阅读入口，例如 `https://reader.example.org` |
| `ACCOUNT_FILE` | 由 `server/provision.mjs` 生成的账号记录 |
| `POSTS_FILE`、`IMAGE_DIRECTORY`、`VIEWS_FILE` | 文章、上传图片和阅读统计的持久化路径 |
| `MUSIC_SESSION_FILE` | 私人后台的音乐登录文件 |
| `MEMBERS_FILE`、`MEMBER_ADMIN_KEY_FILE` | 公开会员数据与内部邀请管理密钥 |

## 本地验证双域名

运行 `npm run build` 后，设置 `APP_ORIGIN=http://localhost:3000` 和 `PUBLIC_ORIGIN=http://127.0.0.1:3000`，再运行 `npm start`。通过前一个地址登录写作，通过后一个地址匿名阅读已发布文章。会员音乐需要另行运行独立的公开音乐服务。

## 生产模板

当前应用可由 Node.js 22 运行。构建生成的 `dist/` 包含受保护的编辑资源，生产流量应交给 `server/start.mjs` 做鉴权及文件服务。示例使用 Docker Compose 和 Traefik，两站启用 HTTPS，并为账号、文章、图片、统计和音乐状态提供版本目录之外的持久化存储。

- [Compose 模板](compose.server.yml) 给出博客容器、公开会员音乐容器、只读挂载、资源限制和反向代理规则。
- [发布脚本](deploy-server.sh) 面向已有主机布局，要求原有 release 链接、账号文件、证书、Docker 网络及无交互 sudo。按实际环境调整 `/srv/ripple/upload`、服务目录和路由配置，再从上传目录执行。其他已有安装的迁移脚本也应按目标环境审阅。
- 在 Compose 和发布检查里替换 `editor.example.org`、`reader.example.org`。脚本中的 `192.0.2.80` 是保留的文档地址；按需配置独立 IP 入口及证书。
- 发布包只包含 `dist/`、依赖清单、脚本明确列出的服务端源文件，以及 Compose 和预检文件。脚本校验压缩包 SHA-256、成员名单，安装生产依赖，在临时数据上完成预检，再切换版本。
- 密码哈希、Cookie、邀请密钥、数据库和用户上传文件由部署者在目标机器上管理。只信任明确配置的代理，并给编辑站和阅读站分别配置允许的 Host 和 Origin。

文章存储和可见范围见 [文章接口](../server/POSTS.md)。音乐会话和服务隔离见 [音乐说明](../server/MUSIC.md)。
