# 安卓签名密钥

手机只接受用同一把密钥签名的新版本覆盖安装。所以听腔的安卓 App 从 v0.8 起一直用同一把密钥签名，以后发布的每个版本也必须用它。

这把密钥一旦丢了，以后发的新版就再也不能覆盖安装：每部手机都得先卸载旧版，卸载会删掉本机的全部练习。

## 这把密钥

| 项目 | 内容 |
| --- | --- |
| 文件 | `tingqiang-release.jks`，PKCS12 格式 |
| 别名 | `development`。它最初是开发密钥，2026-11-19 转为正式密钥；别名不属于签名的一部分，所以没有改 |
| 算法 | RSA 3072，有效期到 2054 年 |
| 证书 SHA-256 | `56:70:88:B0:A1:E2:02:2E:36:6C:71:0F:5D:8B:C2:19:B9:B2:1D:56:67:27:D5:5C:25:AF:CA:39:0C:E8:CA:E4` |

v0.8.0 和 v0.9.0 的 APK 都是用它签名的。所以已经装了这两个版本的手机，可以直接覆盖安装以后的版本，练习不会丢。

## 放在哪里

- 构建用的那份：`%LOCALAPPDATA%\tingqiang-build\android\keys\tingqiang-release.jks`。
- 密码有一份用 Windows 的数据保护加密，存在同一个文件夹的 `tingqiang-release.password` 里。这份只有当前 Windows 账户能解开，`scripts/build-android.mjs` 构建时自动读取。
- 维护者的电脑上有两份备份，都放在名为「听腔-安卓签名密钥」的文件夹里，各附一份 `说明.txt`：
  - 一份在 OneDrive 里，OneDrive 运行时会同步到云端；
  - 一份在另一个分区上，重装系统也不会丢，但硬盘坏了就保不住。最好再拷一份到 U 盘。
- 密码由维护者另外保存，比如存在密码管理器里，或抄在纸上。密钥文件和密码要分开放：只有两样都在才能签名，只拿到其中一样也签不了。
- GitHub Actions 里存了一份密钥和密码，见下文。这份只能写入，读不出来，所以不能当备份用。

## 换电脑构建

1. 把备份里的 `tingqiang-release.jks` 放到新电脑的 `%LOCALAPPDATA%\tingqiang-build\android\keys\`。
2. 设置密码，二选一：
   - 每次构建前设置环境变量 `TINGQIANG_KEYSTORE_PASSWORD`；
   - 在 PowerShell 里运行下面这条，按提示输入密码，存成只有本账户能读的加密文件：

     ```powershell
     Read-Host -AsSecureString '签名密码' | ConvertFrom-SecureString | Set-Content -Encoding ascii "$env:LOCALAPPDATA\tingqiang-build\android\keys\tingqiang-release.password"
     ```

3. 运行 `npm run android:build`。构建完用 `apksigner verify --print-certs` 检查，证书 SHA-256 应当和上表一致。

找不到这把密钥时，构建脚本拒绝打正式包，不会悄悄生成一把新的。可调试的测试包（`debug`、`install`、`run`）这时改用一次性密钥 `keys/throwaway.jks`，这样的包不能覆盖安装已有的听腔。

## GitHub 上的那一份

推送 `v` 开头的标签时，GitHub 用仓库 Settings → Secrets and variables → Actions 里的这三项给 APK 签名：

| 名称 | 内容 |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | 密钥文件的 Base64 文本 |
| `ANDROID_KEYSTORE_PASSWORD` | 密钥文件的密码 |
| `ANDROID_KEY_ALIAS` | `development` |

推送的是标签、却没有设置密钥时，构建直接失败，不会发布签错的 APK。手动运行构建时没有密钥也能跑，只是用一次性密钥签名。

2026-11-19 本机换了新密码，但 GitHub 上存的还是换密码前的那份文件和旧密码。那份文件里是同一把密钥，签出来的 APK 一样能覆盖安装，所以不影响发布。想把 GitHub 上那份也换成新密码，在 PowerShell 里运行这两条（第二条会提示粘贴密码）：

```powershell
$gh = "$env:LOCALAPPDATA\tingqiang-build\tools\gh\bin\gh.exe"
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:LOCALAPPDATA\tingqiang-build\android\keys\tingqiang-release.jks")) | & $gh secret set ANDROID_KEYSTORE_BASE64 --repo kaichengkou/tingqiang
& $gh secret set ANDROID_KEYSTORE_PASSWORD --repo kaichengkou/tingqiang
```

## 以后真要换密钥

安卓 9 及以上支持密钥轮换（`apksigner rotate`）：新版本同时带上旧密钥对新密钥的授权，手机就能接受换了密钥的更新。这一步需要旧密钥，所以前提仍然是旧密钥没丢。
