# 启动与复验

本目录可独立运行。实测 Windows 与 Node.js 24.18.0，使用内置 node:sqlite，无第三方运行依赖。双击「一键启动.cmd」进入角色选择页，或单独双击「顾客端.cmd」「店主端.cmd」。解压根目录也有同名入口。

## 启动参数

```powershell
node server.js --open
node server.js --target customer --open
node server.js --target owner --open
```

默认选择页为 [本机双端入口](http://127.0.0.1:8221/entry)，顾客端为 [8121](http://127.0.0.1:8121/)，店主端为 [8221](http://127.0.0.1:8221/)。首次启动一个 Node 进程，同时监听两个本地端口。保持首个窗口开启，按 Ctrl+C 退出。重复启动时只打开所选目标页面。

启动隔离副本可用 `node server.js --port 9121 --owner-port 9221 --data "./演示 副本" --open`。端口不可相同。任一端口被占时，程序只直连两个指定的 127.0.0.1 端口读取 /api/health，分别限时 1.4 秒，无代理或重定向。两端的项目标识、角色、端口和实例编号必须成对匹配，才复用现有账本。若不匹配会退出，不强行关闭其他程序，也不会创建新账本。需要另一份账本时同时更换两个端口和数据目录。

Windows 上使用系统的 start 命令唤起默认浏览器，等待命令返回。失败时窗口提示手工网址。使用 TAO21_NO_OPEN=1 可禁止自动打开。命令行不带 --open 时仅启动服务。端口和目录的环境配置见「配置示例.txt」。

## 独立角色与共用数据

- 顾客端可新建虚构顾客、自愿入会、查本人权益流水与授权记录、单独订阅或退订。虚构身份切换需要输入已知编号，不提供顾客总表。只展示所选身份，不接入实际登录。
- 店主端从已入会的小雨 M005 开始演示收银。可按虚构昵称或编号查询，核销、退款、取消订单、按授权模拟提醒、复核队列、查复购、导出 CSV 和重置演示样例。无代客入会、订阅和退订接口权限。
- 两端每 850 毫秒检查当前账本的变更标记，重新回到窗口时也会检查。仅在变化时取回新状态。两端请各自选同名账本及同一会员。一般操作同步时保留收银输入节点、查询弹窗和未提交的报表日期。
- 以 SQLite 事务结果为准。两份账本分别保存在 `.local/demo.sqlite` 与 `.local/practice.sqlite`，可在启动时指定其他数据目录。「重置」只恢复演示账本。要保留的虚构输入请在练习账本操作。需要备份时请正常退出后复制整个数据目录。旧版数据库可通过 --data 指向原目录继续使用。
- 这是本机演示，角色由监听端口和服务端操作白名单区分，不能替代真实用户认证。能使用本机的人仍可自行打开两个端口。请勿录入真实个人资料或转发到公网。
- 比赛日 2026 年 12 月 18 日和 19 日，18:00 前启动的服务会于当日北京时间 18:00 关闭。恢复时在下一开放时段运行原启动入口并沿用原数据目录。没有定时发送或自动触达顾客的后台任务。

## 测试

```powershell
node --test --test-reporter=spec test/business.test.js test/launch.test.js
```

以上只使用内存与临时目录、动态本机端口，不会操作正式账本。测试预期与运行代码独立。

可选浏览器复测需要 Playwright、Chrome、Edge。在已有 Playwright 或已配置 NODE_PATH 的环境执行 `node test/ui.cjs`。它用隔离的临时账本及浏览器运行双端流程，结果写入上级目录「_复测输出」。不指定 --collect 时不修改正式材料。自动化工具不影响网页本身和内置业务测试。

## 接口与口径

`business.js` 执行 SQLite 事务、积分、生日券、消息授权和复购规则。`server.js` 依据真实监听器校验 Host、Origin 与操作权限，通过各自白名单提供 `public` 内的页面和脚本。每端只加载自己的入口与角色代码。项目未使用真实顾客、支付、消息或模型 SDK。

| 端口角色 | 路径 | 意义 |
| --- | --- | --- |
| 双端 | GET /api/health | 返回 service=tao21、role、version、customerPort、ownerPort 与同一进程的 instance |
| 双端 | GET /api/version?space=demo | 仅返回是否成功和刷新标记 |
| 双端 | GET /api/state?space=demo&memberId=G001 | 顾客仅获得所选身份的权益、订单、流水及授权。店主另得会员目录、提醒与全店统计，可加起止日 from、to |
| 顾客 | POST /api/guest、/api/join | 虚构 name 和 1 至 12 的 birthday。新建身份不自动入会 |
| 顾客 | POST /api/subscribe、/api/unsubscribe | channel 为 wechat 或 sms，订阅需 consent=true。退订即失效并作废旧队列 |
| 店主 | POST /api/purchase、/api/refund、/api/cancel | orderId、金额 amount（元）与可选 coupon。全额退款或取消关联原订单 |
| 店主 | POST /api/queue、/api/send、/api/dispatch | channel 指定模拟渠道，job 指定队列。blocked 为拦截，sent 仅为本地模拟记录 |
| 店主 | POST /api/reset | 仅演示账本，确认后使用 confirm=true |

POST 使用 JSON，附 space（demo 或 own）、memberId 及网页传入的 generation。过期页面重放会被拒绝。响应的货币字段以分计。订单号大小写归一，重复单号或重复核销返回 409。复购以北京时间起止日内当前有效订单按会员号去重计算，退款及取消订单追溯排除，空分母为 null。比例最多保留两位小数。
