#!/usr/bin/env python3
"""gen_cards.py 的快照测试。

validate.py 守的是卡片"结构"（体积、无 script、XML 良构、必备卡存在），
但守不住"字压到隔壁格""行被裁掉""宽度算错"这类纯排版回归——那类 bug（见 b6314f9）
在结构上完全合法。这个测试拿一份冻结的 fixture 渲染全部卡片，跟基线比 sha256：
任何排版变化都会让某张卡的哈希变掉。

    python .github/scripts/test_gen_cards.py            # 比对，失败退出码 1
    python .github/scripts/test_gen_cards.py --update   # 确认改动是有意的，重录基线

fixture 里的日期与贡献量都是写死的，渲染不碰网络、不碰 GITHUB_TOKEN；
fixtures/data/ 是 design/*.json + weekly/ 的冻结副本（CARDS_DATA_DIR 指过去），
所以每日刷新的等级/经验、每周新写的手账都不会让基线失效。
注意这个取舍：本测试守渲染器与排版，不守 design 数据本身（数据错了它看不出来）。
新增卡片：加进 gen_cards.WRITERS 即可，本测试会自动纳入。
"""
import datetime as dt
import hashlib
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURE = os.path.join(HERE, "fixtures", "cards_fixture.json")
GOLDENS = os.path.join(HERE, "fixtures", "cards_goldens.json")
# design/*.json 与 weekly/ 的冻结副本：卡片每天按真实等级/经验/手账重画，
# 不冻住的话基线天天空转
DATA = os.path.join(HERE, "fixtures", "data")
LANGS = ("zh", "en")

# Windows 控制台默认 GBK，中文提示会变成乱码；CI 是 UTF-8，两边统一
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except Exception:
        pass


def load_gen_cards(lang):
    """每次都重新载入：LANG / SUFFIX 是模块级常量，换语言必须换模块对象"""
    os.environ["CARDS_LANG"] = lang
    spec = importlib.util.spec_from_file_location("gen_cards_under_test",
                                                  os.path.join(HERE, "gen_cards.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def snapshots():
    with open(FIXTURE, encoding="utf-8") as fh:
        fx = json.load(fh)
    user, pins = fx["user"], fx["pins"]
    today = dt.date.fromisoformat(fx["today"])
    os.environ["CARDS_DATA_DIR"] = DATA
    out = {}
    for lang in LANGS:
        mod = load_gen_cards(lang)
        mod.TODAY = today
        for scheme, theme in mod.PALETTE.items():
            for name, fn in mod.WRITERS.items():
                out[f"{lang}/{name}-{scheme}.svg"] = digest(mod.localize(fn(user, theme)))
            for repo in pins:
                out[f"{lang}/pin-{repo['name'].lower()}-{scheme}.svg"] = digest(
                    mod.localize(mod.render_pin(repo, theme)))
    return out


def main(argv):
    got = snapshots()
    if "--update" in argv:
        os.makedirs(os.path.dirname(GOLDENS), exist_ok=True)
        with open(GOLDENS, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(dict(sorted(got.items())), fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        print(f"wrote {len(got)} goldens -> {os.path.relpath(GOLDENS)}")
        return 0

    if not os.path.exists(GOLDENS):
        print(f"missing {GOLDENS}; run with --update first", file=sys.stderr)
        return 1
    with open(GOLDENS, encoding="utf-8") as fh:
        want = json.load(fh)

    missing = sorted(set(want) - set(got))
    fresh = sorted(set(got) - set(want))
    changed = sorted(k for k in want if k in got and want[k] != got[k])

    for k in changed:
        print(f"CHANGED {k}")
    for k in missing:
        print(f"MISSING {k}")
    for k in fresh:
        print(f"NEW     {k}")
    if changed or missing or fresh:
        print(f"FAIL {len(changed)} changed / {len(missing)} missing / {len(fresh)} new "
              f"of {len(want)} cards", file=sys.stderr)
        print("改排版是有意的？确认后用 --update 重录基线，并在提交信息里写清为什么。",
              file=sys.stderr)
        return 1
    print(f"PASS {len(got)} card snapshots (zh+en, 2 schemes, {len(LANGS)} langs)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
