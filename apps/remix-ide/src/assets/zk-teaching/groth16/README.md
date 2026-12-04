# 真实 ZK 证明 / TVM 验证教学模板

这是隔离的研究包，不是 TronIDE 的新生产入口，也不是账户认证或资金合约。代码及生成 verifier 的许可见 [LICENSE](LICENSE) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。

## 先看什么

- `circuits/secret.circom`：秘密不公开，只证明其 Poseidon 哈希等于选定公开值。
- `contracts/Groth16Verifier.sol`：真正的 Groth16 数学验证，不是占位返回值。
- `contracts/SecretProofDemo.sol`：固定合约认可的公开值，避免证明任意自选值。
- `fixtures/DEMO_ONLY_private_input.json`：**公开教学输入**，不是真正的隐私材料。
- `public/valid-proof.json`：只含 proof 与 publicSignals，不含私密输入。

研究结论与真实节点限制保存在 `artifacts/test-results.json` 的 `notVerified` 字段；本下载包不包含源码仓或在线节点证据。

## 运行本地验证

在解压后的教学包根目录执行（不需要 TronIDE 源码仓）：

```sh
npm ci
npm run build
npm test
```

输出 `artifacts/compiled.json` 和 `artifacts/test-results.json`。测试不仅验证保存的证明，还会重新生成随机证明、拒绝错误 witness，再在 `hardfork=tron` 的本地 TVM 部署字节码并实际调用。正常结果为 13 项通过，不调用钱包。

## 只读 Nile 实验

此下载包没有在线节点探测脚本；如需只读 Nile 实验，请在研究仓的隔离副本中按原研究记录执行，不能把节点结果当成本地包验收。

全部使用只读查询或 `triggerconstantcontract` 模拟，没有交易签名/广播。
完整证明和四对控制在 2026-09-14 的 Nile 样本返回 CPU timeout；脚本以非零状态退出并保留错误，这是预研发现，不应改成假通过。
该命令会重写相应本地 evidence；保留旧证据时在新副本运行。完整验证遇到节点失败即停止，不盲目重试。

## 在 TronIDE 中查看模板

将 `Groth16Verifier.sol` 和 `SecretProofDemo.sol` 放在同一合约目录（合约 pragma 为 `^0.8.6`）。本包的命令行构建锁定 Solidity 0.8.37、optimizer 200、Istanbul target；这些是包内构建参数，不能当作 TronIDE 面板设置。
当前 TronIDE 不提供 Istanbul target 选项；`#evmVersion=istanbul` 不受支持，会归一化为默认值。不要使用该链接来复现本包字节码。IDE 中应明确选择可用的编译器及 optimizer 200，并在编译详情 / Standard JSON 中核对实际 compiler 和 evmVersion。内置编译器是上游 Solidity，而非 TRON/TVM。IDE 编译结果不保证与包内锁定构建相同；仅作源码查看和独立的本地 VM 演示。
`verifyForDemo` 接收 `a,b,c`，参数见 `fixtures/TRONIDE-valid-call.txt`；反例见 `TRONIDE-invalid-call.txt`。三组数组保持字符串/原始大整数形式，不做 Number 转换。

本研究没有验证当前在线 IDE 对这个模板的浏览器入口，不把这段操作说明当成 UI 回归结果。不要因为模板可编译就直接在主网部署或接入奖励、登录、资金权限。

## 重建电路和教学 setup

包含的 wasm/zkey/vkey/verifier 来自前序教学示例，本次直接复用产物并重跑真实证明测试。需要从源码重建时：

1. 在**新的空目录**复制 `circuits/`、`contracts/`、`scripts/`、`tests/`、`package.json` 和锁文件，不复制 `public/` 里的旧 key/证明。
2. 从 [Circom 官方 2.2.3](https://github.com/iden3/circom/releases/tag/v2.2.3)准备编译器，安装锁定 npm 依赖。
3. 在新目录运行 `CIRCOM=/absolute/path/to/circom npm run setup:demo`，随后 build/test。

`setup:demo` 检查已有 `public/circuit.zkey` 并拒绝覆盖，避免静默使旧 verifier/证明失配。每次 setup 都会生成不同参数；必须使用同一轮生成的证明、key 和 verifier。
这仍是单方教学 ceremony，不能当成生产可信设置。脚本/文档不授权在本目录删除原证据或部署新合约。
