# 发布闸门（四条，顺序固定）

```
design/*.json ──test_gen_cards.py──▶ 与 fixture 基线比对（排版回归）
        │
        └──gen_cards.py──▶ .build/*.svg ──validate.py──▶ 通过?
        │                                              │
        └── design/cards.json 决定生成哪些卡片          ▼
                        publish.sh（原子替换 + 版本戳）──▶ profile/*.svg
                                                      │
                                     validate_readme.py ┘  不通过就不提交
```

| 闸门 | 守什么 | 拒绝条件（任一命中整批失败） |
|---|---|---|
| `test_gen_cards.py` | 渲染器本身的排版 | 冻结 fixture 渲染出的卡片哈希与基线不同、基线里的卡没被渲染、或冒出未登记的卡 |
| `validate.py` | 生成的卡片本身 | 单卡 > 220 KB、含 `<script>`/`javascript:`、含外链、XML 不良构、必备卡片缺失 |
| `publish.sh` | 线上不中断 | 先整目录校验，再 `.staging.$$ → mv` 原子替换，每张卡写构建戳 |
| `validate_readme.py` | 线上真正被读到的那层 | 未登记占位符、相对路径不存在或大小写不符、锚点无对应 id、`<picture>` 不成对、标签开合不匹配、行内 `<svg>`、孤儿卡片、卡片超预算、中英不对齐 |

为什么第一条要单独存在：`validate.py` 只看结构，`字压到隔壁格` 这种 bug（见 b6314f9）在结构上完全合法，
只有"跟上一版逐字节比"能拦住。基线是 `.github/scripts/fixtures/cards_goldens.json`，
fixture 里的日期与贡献量写死，渲染不碰网络也不碰 token。
`fixtures/data/` 是 `design/*.json` + `weekly/` 的冻结副本（渲染时 `CARDS_DATA_DIR` 指过去），
所以每日刷新的等级/经验、每周新写的手账不会让基线空转。取舍是明说的：这道闸门守渲染器与排版，不守 design 数据本身。

## 四条硬规则

1. **预算只许往下调**（棘轮）：`validate.py: MAX_BYTES`、`validate_readme.py: CARD_MAX_BYTES / PROFILE_BUDGET`。要放宽必须先说明理由。
   当前 `PROFILE_BUDGET = 2_700_000`（增量透明 GIF 落地前是 4_500_000；实测 2.46 MB，约 91%）。
   没卡到 2.46 MB 是因为 hop.gif 每次按当天贡献数据重渲染、体积会浮动，留 9% 给它和每日卡片刷新。
2. **占位符必须登记**：`validate_readme.py: KNOWN_PLACEHOLDERS`。清单外的 `YOUR_*` 直接拒绝——这样"复制模板忘改"不会上线。
   现在清单是空的，所以 `readme.yml` 跑 `--strict`。新加占位符要同时登记，否则 CI 直接红。
3. **发布目录 `profile/` 只放被 README 引用的文件**。中间产物（如 `quest-lossy.webp`）写 `.tmp/`；不再引用的卡片从 `design/cards.json` 的 `publish` 里摘掉并归档到 `retired`。
4. **动画 GIF 一律增量透明编码**：`site/scripts/lib/gif-delta.mjs`。首帧整帧，其后只写变化像素，未变处挂透明索引，
   解码结果与原整帧写入逐像素相同（hop 3.95×、quest 2.32×）。三个写入点都必须走它：
   `render-quest.mjs`、`render-hop.mjs`、`optimize-gif.mjs`（重压既有文件，不需要 token）。

## 本地自查

```bash
python .github/scripts/test_gen_cards.py            # 排版快照：应为 PASS 80
python .github/scripts/validate_readme.py --strict  # 当前：应为 PASS 2 docs, 0 warn
node site/scripts/optimize-gif.mjs --check profile/hop.gif profile/quest.gif   # 只报告，不写回
```

改排版后用 `test_gen_cards.py --update` 重录基线，并在提交信息里写清为什么改。

## 交付链（谁触发谁）

| 产物 | 生成者 | 触发者 |
|---|---|---|
| `profile/*.svg` 卡片 | `gen_cards.py` | `cards.yml`（每日 03:17 + 改脚本时） |
| `profile/hop.gif` / `quest.gif` | `render-hop.mjs` / `render-quest.mjs` | `hop-render.yml` / `quest-render.yml`（手动 workflow_dispatch） |
| README 的 ACTIVITY 段 | `update_activity.py` | `extras.yml`（每周一 03:37 + push 到 `weekly/`） |
| README 的 WEEKLY 段 | `inject_weekly.py` | 同上 |

## 已知待办

- 无遗留 WARN。新增卡片/新占位符时按上面两条硬规则补登记。
