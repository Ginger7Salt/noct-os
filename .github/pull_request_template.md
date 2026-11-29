## 这个 PR 做了什么

<!-- 一两句话。修 bug 就写「修了什么现象」，加功能就写「现在能做什么了」 -->

## 关联 issue

<!-- Closes #123 / Fixes #123，没有就删掉这行 -->

## 怎么验证的

<!-- 别只写「跑过了」。写清楚点了哪里、看到了什么 -->

- [ ] `npm run lint` 无 error
- [ ] `npx tsc -b` 通过
- [ ] `npm test` 全过
- [ ] `npm run build` 通过

## 截图 / 录屏

<!-- 改了界面的话贴一下，前后对比最好 -->

## 检查清单

- [ ] 没有提交 `data/`、`.env`、`.certs/`、`node_modules/`、`dist/`
- [ ] 没有把 API key、真实 IP、个人路径写进代码或文档
- [ ] 新增的 localStorage key 用了 `phone.` 前缀
- [ ] 改了同步相关的块，同时更新了 `server/sync.ts` 的 `SYNC_SECTIONS` 和前端 `SyncableState`
