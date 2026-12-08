# Alias Manifest(`.alias.json`)规范 v0

> SemantiPath 的签名库文件。放在某个目录中,描述该目录**直接子项**的虚拟签名与别名。
> 设计原则:**真实文件名永远不变**;签名与别名只是附加在其上的可检索层。

## 位置

- 固定文件名:`.alias.json`
- 就近归属:某个子项的签名写在它**所在目录**的 `.alias.json` 里(以真实文件名为键)
- 语义字段(`signature`、`aliases`、`titles`、`id`、`kind`)与机器无关,可随项目保留在 Git 中,团队共用同一份签名。
- `identity` 是本机文件指纹,换一台电脑或重新检出后必然变化,不能作为跨机器的有效依据。当前实现把它写在同一文件里,因此清单检出到另一台电脑后会判为 `stale`,需要重新核验目标;仅复制清单不会得到有效绑定。把本机身份移出清单是后续版本的方向。

## 多语言与共享

`titles` 的各语言是**同一份签名的不同表述**,不是每人各自维护一套。

- 检索时所有语言一并匹配(见下方匹配规则),任一语言命中即可。
- 显示时按所选语言取用,缺省回退到 `signature`。
- 团队共用一份清单、各自按语言偏好显示,不会造成协作混淆;若每台机器各自维护一套签名,同一对象在不同机器上呈现不同名称,反而会混淆。

## 示例

```json
{
  "version": 0,
  "entries": {
    "dino-run": {
      "signature": "小恐龙游戏 · Chrome 离线页复刻练习",
      "aliases": ["小恐龙", "dino", "跑酷"],
      "titles": { "en": "Dino Runner", "zh": "小恐龙" },
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "kind": "directory",
      "source": "user",
      "updatedAt": "2026-10-16T09:30:00.000Z",
      "identity": { "ino": "1407374883637829", "dev": "1958278038", "birthtimeMs": "1792146718413" }
    }
  }
}
```

## 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `version` | number | 格式版本,当前为 `0` |
| `entries` | object | 键 = 子项的真实文件名(含扩展名);值见下 |
| `entries[].signature` | string | 一句话身份(建议 ≤ 40 字,中英文皆可) |
| `entries[].purpose` | string(可选) | 给 AI 的描述性提示(≤ 200 字、单行)。不是指令、不是访问约束、不参与身份核验;读取方应把它当上下文数据,不保证执行 |
| `entries[].aliases` | string[] | 可检索关键词(中文、拼音、英文缩写均可) |
| `entries[].titles` | object | 多语言短名称:`{ "en": "…", "zh": "…" }`;应用的显示语言选择器按语言取用，缺省回退到 signature；搜索时一并匹配 |
| `entries[].id` | string | 持久对象 UUID，同卷移动或显式重新绑定时保留 |
| `entries[].kind` | `"file" \| "directory"` | 对象类型，用于重新绑定等界面操作 |
| `entries[].source` | `"user" \| "agent" \| "scan"` | 签名来源 |
| `entries[].updatedAt` | string | ISO-8601 时间戳 |
| `entries[].identity` | object | 工具维护的本机文件指纹；`ino`、`dev`、`birthtimeMs` 均为十进制字符串，避免大整数精度丢失，请勿手改。仅在生成它的那台机器、那次检出上有效，不能跨机器或跨重新检出复用 |

## 匹配规则(参考实现)

- 查询按空白切分为多个词,**全部命中**才算匹配;
- 匹配先执行 Unicode NFC 规范化并忽略大小写；别名精确 > 显示名精确 > 别名子串 > 显示名子串 > 用途子串 > 真实名子串。
- `sp resolve` / `sp_resolve` 精确匹配对象 ID、显示名、真实名、用途或别名，区分 resolved、ambiguous、not_found、stale；只对唯一且身份有效的目标返回 resolved。
- 无向量、无网络:语义理解交给调用方(AI 本体),本格式只保证"清单便宜且机器可读"。

## 兼容性

- 未知字段应被读取方忽略;
- 旧记录可能缺少 id 或使用数字文件 ID。没有可靠身份的记录会标为 unverified，超过 JavaScript 安全整数范围的旧数字 ID 不可信；请显式重新签名或执行 `sp sync --write` 核验迁移，迁移前生成 .v0-backup。
- `sp sync` 和核心 sync 默认只读；只有显式传入 write=true 或 --write 才修改清单。程序内部的移动追踪也显式传入该参数。
- `version` 变更时,工具应先备份再迁移;
- 本文件可由任何工具生成/读取;规范目标是成为"给 AI 看的名字层"的最小公共约定。
