# ship

在自己电脑上检查、推送、部署，不消耗 GitHub Actions 额度。所有项目共用这一份工具，每个项目只放一个 `ship.config.mjs`。不依赖任何第三方包，只需要 Node 20+、git、Docker（检查要用数据库时）和 ssh / gcloud。

## 日常使用

在项目目录里：

```
ship                     检查 → 确认后推送 → 部署 → 冒烟检查（默认 HEAD）
ship check               只跑检查
ship status              线上是哪个版本，还有哪些提交没上线
ship follow              断网后重新接上最近一次部署的日志
ship rollback --dry-run  预览回滚；去掉 --dry-run 就真的回滚
```

- 只发布**已提交**的内容，检查在该提交的干净副本里跑，工作目录里没提交的改动不会混进去。
- 提交必须包含最新的 `origin/main`，否则拒绝发布，不会覆盖别人的提交。
- 检查分通道并行。失败后重跑只补没通过的通道；换了提交会全部重跑。`--fresh` 强制全跑。
- 部署在服务器上以 systemd 任务运行，本地断网、合上电脑都不影响。
- 紧急情况：`ship --skip-checks "原因"`。

## 接入新项目

1. `ship init` 生成 `ship.config.mjs`，填检查命令、服务器和部署脚本，提交。
2. 部署脚本在服务器上以 root 运行，会拿到 `deploy.env` 里的变量；全部成功后必须打印 `deploy.success` 那一行。
3. 先跑 `ship check`、`ship status`，再第一次 `ship`。

服务器需要 systemd，目标可以是普通 SSH（`type: 'ssh'`）或 GCP IAP（`type: 'gcloud'`）。密钥不要写进配置，留在服务器的 `.env`。

服务器日志：`/var/lib/ship/<项目>/`；本地检查日志：`~/.cache/ship/<项目>/<提交>/`。

## 开发

`npm test`
