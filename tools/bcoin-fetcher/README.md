# 币coin 实盘数据抓取包

用于把「币coin App（com.temperaturecoin）」里已订阅高手的实盘数据（账户概况 / 持仓 / 全量操作流水）拉出来，落成 JSON + CSV，喂给复盘项目。

不依赖 App 界面，直接走 App 的私有 HTTP API，签名与解密复用 App 自带原生库 `libns.so`。

> **本仓库内的用法**：这个包已被复盘项目收编（数据落 `data/bcoin/`）。日常刷新不用手动跑脚本——在「个人交割单复盘」左侧的「订阅实盘（币coin）」栏里登录一次，之后点「同步订阅数据」即可：服务端会在 Windows 上经 WSL+qemu 自动执行本包（首次会自行安装 arm64 运行层，见 `src/server/bcoin-sync.ts`）。本 README 记录的命令适用于手动/其他环境操作。`session.json`（登录 token）已被 git-ignore。

---

## 目录

```
bcoin-fetcher/
├── README.md            本文件
├── API.md               接口/字段/错误码笔记
├── bcoin_client.py      客户端（登录、签名、解密、业务接口）
├── fetch_all.py         一键全量抓取 → data/
├── cli.py               单条命令调试
├── login.py             刷新登录态
├── session.json         当前登录 token（敏感，勿外发）
├── bin/
│   ├── shim             自造 JNI 宿主（arm64 Linux ELF），用来调用 libns.so
│   ├── libns_patched.so 处理过的 libns.so（DT_NEEDED 改名 + 去符号版本）
│   └── libs/            4 个空壳 .so，满足改名后的 DT_NEEDED
├── src/                 重建 bin/ 所需的源码
└── data/                抓取结果（示例）
```

## 环境要求

- **arm64 Linux**（本包在手机上的 proot Ubuntu 里跑的）。`bin/shim` 与 `bin/libns_patched.so` 都是 aarch64 ELF，x86 机器上跑不了，需要自行重建或换实现。
- `python3`（标准库即可，无需第三方包）
- 重建才需要 `gcc`、`python3-pyelftools`

> 如果包放在 `/sdcard/...` 这类 noexec 挂载上，客户端会自动把 `bin/` 复制到 `/tmp/bcoin-fetcher-bin` 再执行；源码里不用改。

## 快速开始

```bash
# 1) 全量抓（输出到 ./data）
python3 fetch_all.py

# 2) 或单条调试
python3 cli.py subs                              # 我订阅了哪些账户
python3 cli.py account 2187682 Bitget-4          # 某账户概况+持仓
python3 cli.py ops 2187682 Bitget-4              # 某账户全部操作流水
python3 cli.py info 2187682                      # 高手主页 metadata
```

`session.json` 里的 token 过期或失效时：

```bash
python3 login.py 13800000000 '你的密码'
# 或：BCOIN_PHONE=... BCOIN_PASSWORD=... python3 login.py
```

> 注意：走接口登录可能把 App 端挤下线，需要重新在 App 里登录。

## 数据接口都做了什么

| 环节 | 说明 |
|---|---|
| Host | `https://i.bicoin.com.cn` |
| 鉴权 | HTTP header `token` + query 参数 `token`（登录接口返回） |
| 签名 | `sign = libns.s(time + salt + 接口路径最后一段)`；`time`=毫秒时间戳，`salt`=0~9 随机整数 |
| 签名位置 | query 参数（`time/salt/sign`）**和** HTTP header（同名）都带上即可 |
| 响应加密 | `*Encryption` / `*BySecretNew` 接口的 `data` 是加密 base64 串，用 `libns.d()` 解密 |
| 登录 | `POST /user/login {phone, password, areaCode}`（明文密码，**不需要签名**） |

`bcoin_client.call()` 已自动处理：生成 time/salt → 调 shim 签名 → 发请求 → 若 data 是加密串则自动解密。

### 关于 shim（关键）

App 的签名/解密都在 `libns.so` 里（JNI 函数 `Java_com_bcoin_ns_S_s/d/ft`）。
`bin/shim` 用假 JNIEnv 在 glibc 下直接 `dlopen` 这个 bionic 库并调用：

```
./shim libns_patched.so sign <token> <time+salt+endpoint>     → 打印签名
./shim libns_patched.so dec  <token> <base64密文>              → 打印明文
```

**坑（踩过）**：该库在调用 `ReleaseStringUTFChars` 之后还会继续使用指针，真实 ART 下侥幸可用；shim 里 Release 必须**空实现**（不能 free），否则参数被写坏、签名对不上。

## 输出文件

`fetch_all.py` 产出：

| 文件 | 内容 |
|---|---|
| `subscriptions.json` | 订阅账户列表 + 近期实盘动态 |
| `account_<leaderId>.json` | 单账户原始概况（金额/收益/胜率/比率/持仓等） |
| `ops_<leaderId>.json` | 单账户原始操作流水（全部字段） |
| `accounts.json` / `accounts.csv` | 账户快照汇总 |
| `operations.csv` | 全部操作流水扁平表 |

### operations.csv 列

```
时间, 币对, 开仓均价, 成交价, 数量, 杠杆, 保证金, 手续费, 收益率%, 盈亏,
type, id, 高手, 交易所, leaderId
```

原始 JSON 每条字段：`firstTime(毫秒) / firstTimeStr / furture(币对) / openPrice / closePrice /
maxPosition(数量) / maxPositionPrice / leveager(杠杆) / margin(保证金) / marginUnit / fee(手续费) /
benifitRateCoin(收益率) / minBenifit(盈亏) / minBenifitCoin / tradeAmount /
type / id / symbol / priceUnit / valueUnit / benifitUnit / amountUnit / market / v1`

### accounts.json 关键字段

`balance` 账户资产、`initBalance` 初始资产、`profit` 累计收益、`monthIncome` 月收益、
`allIncome`、`winningRate` 胜率、`ratioMap`、`benefitModels`、`futurePosition`（持仓数组）、
`stock`、`positionStatus`/`postionStatusStr`、`exchange`、`userId`(=leaderId)、`leaderRodId`、`nickName`

## 字段待确认（给下游参考）

1. **`type` 只有 1 / 2 两种值**，还没和“开多/开空/平多/平空”对上。
2. **`openPrice` / `closePrice` 语义不完全一致**：有的记录里 `closePrice` 是本次成交价、`openPrice` 是开仓均价；有的反过来。接入前建议拿 App「操作」页的展示文字对照标定几笔。
3. `futurePosition` 多为空（当前无仓位/仓位隐藏）。
4. 订阅里有一个账户（`Bitget-2 #2097720`）返回 0 条操作，可能是它不对外公开历史或接口只返回近期。

## 接入复盘项目

直接读 `data/operations.csv`（或 `ops_*.json`）即可。若你的项目要固化入库，建议：

- 每笔操作主键：`id`（形如 `2187682/BTCUSDT/2026-12-26 10:10:38`，天然含账户+币对+时间）
- 时间：`firstTime` 毫秒时间戳（`firstTimeStr` 为展示串，注意它有时是 `0:54` 这种不补零格式）
- 增量：每次重抓按 `id` 去重即可（接口按时间倒序，支持 `offset` 翻页，每页 20 条）

## 重建 bin/

```bash
cd src && sh build.sh
```

（需要 gcc、pyelftools；`libns.so` 原始文件已放在 src/）

## 在电脑上跑

数据层（`data/*.json`、`*.csv`）任何电脑都能直接用；抓取脚本也是纯 Python，只有**签名/解密**这一步要调 `bin/shim` + `bin/libns_patched.so`，而这两个是 **aarch64 Linux ELF**（`/lib/ld-linux-aarch64.so.1`）。所以：

| 电脑 | 做法 |
|---|---|
| Apple Silicon Mac、ARM Linux | 直接跑（需要 Linux/glibc 环境，macOS 原生不行，用 Linux 容器） |
| x86_64 Linux / Windows / Intel Mac | 用 `--platform linux/arm64` 容器跑（Docker Desktop 自带 qemu 模拟） |

```bash
# 在包目录下，x86 机器也行
docker run --rm --platform linux/arm64 -v "$PWD":/w -w /w python:3.12-slim   python3 fetch_all.py
```

（容器里已有 glibc，`shim` 能直接跑；不需要装 gcc。Linux 主机若是非 Docker 方式，需要 `qemu-user-static` + `binfmt_misc`。）

**网络**：需要能访问 `https://i.bicoin.com.cn`。手机上 DNS 解析到 `198.18.x.x` 是代理的 fake-ip，说明你手机在走代理；电脑上若打不开，请配好代理或换 DNS 再试。

**登录态**：直接带同一份 `session.json` 也行，或 `python3 login.py` 重新登（会挤掉 App 端会话）。

## 会不会随 App 更新失效

会，属于「靠逆向维持」的方案，失效点在四层（从易到难）：

| 层 | 失效表现 | 处理 |
|---|---|---|
| token 会话 | `4444 请先登录` | `python3 login.py` 重登（可能挤掉 App） |
| API 路径/参数改名 | `9998/9997` 或 404/500 | 用 androguard 重新从 APK 里找 binder 的参数与 `HttpUrl` 路径 |
| 签名算法 / libns 换了 | `9997 异常请求` | 从新 APK 抽新的 `libns.so`，`src/build.sh` 重建 |
| 响应加密方式变了 | 解密出乱码/失败 | 同上，换新 libns 后 shim 的 `dec` 走新实现 |

先跑 `python3 doctor.py`，会分层打印 network → token → sign → decrypt 哪一层坏了。

**换新 libns.so 的步骤**（已实测过一遍）：

```bash
# 1) 从手机拉新 APK（Shizuku / adb）
pm path com.temperaturecoin          # 得到 base.apk 路径
cp <base.apk> /sdcard/Download/
# 2) 抽出原生库
unzip -p base.apk lib/arm64-v8a/libns.so > src/libns.so
# 3) 重建
cd src && sh build.sh
# 4) 自检
cd .. && python3 doctor.py
```

如果新版 libns.so 换了 JNI 函数名或新加了解密分支，需要相应改 `src/shim.c`（假 JNIEnv 里补函数）。`versionNum` 目前服务端不校验（发的 541，实际 App 是 4.0.5）；若以后强制版本，改 `bcoin_client._http` 里的 header 即可。

## 安全

`session.json` 里是你账号的登录 token，等同于登录态，**不要外发/提交到仓库**。抓取属于个人账号自用范围。
