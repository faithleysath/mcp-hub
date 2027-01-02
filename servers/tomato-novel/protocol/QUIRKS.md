# 番茄协议的消费边界

上游溯源、避坑黑名单与变更雷达见 `SOURCES.md`。

- **TQ-01** maicy、j3 的设备和参数编码不可互换。reading724、appRpc、j3 分别用 goEncodePairs、encodeQueryWaylon、URLSearchParams，在最终编码后签名。公开正文不带本人 Cookie。
- **TQ-02** 搜索全文页须有 5 类标签的非空结果，否则再试 j3 和 160。空结果本身无法说明实际走了哪条路。
- **TQ-03** 089 合法空数组直接返回，失败才用保留原始查询顺序的 157。092 的十进制映射键须匹配请求，只有全无 ID 且等长的数组才按位置归属，缺项不能移给邻章。
- **TQ-04** 123 双态实证：纯空书架（零设备占位与协议注册非零 maicy 设备）返回成功码且 data 含 limit/server_time 但缺 book_shelf_info_all；非空书架实测完整返回 book_shelf_info_all 数组并通过 decodeShelf。decodeShelf 保持严格 fail-closed，不将缺数组静默视为空书架。123 还须拒绝重复书号，合法空数组仍受本地空架保护。130 接受数字或字符串零，可以只回部分书，但须属于请求集且有有效描述。129 的 tab_list 项标题字段为 name（非 tab_name）；073 的 data_v1 位于响应根层级；079 列表键为 book_info；081/085 嵌套 cell_data/book_data；170/117/177 空态列表可为 null；178 可回 data:null；137 与 164 非空返回中 read_timestamp_ms 和 page_progress_rate 等数值字段均为字符串。
- **TQ-05** 正文依次尝试 104、154、155、156。密文结构通过仍需解码及正文有效性检查，解码失败不能充当空章。正文另将 101003 视作限流。
- **TQ-06** 本人通道出现 103006 或 HTTP 401 时按凭证代次标过期。公开通道出现 110001 或 HTTP 412、429 时只轮换涉事设备槽。
- **TQ-07** 同设备类型两槽独立冷却五分钟。续钥沿用创建时间，旧请求完成不能覆盖新槽。
- **TQ-08** 本人写请求独占通道。仅验成功码的回执不证明回读一致。134/135 与 142 实测返回成功码且经 123/137/164/140 回读证实生效。168 须携带非空 para_content 与完整 position_info_v2，缺失时上游返回 101013 拒码。169 删除数须与请求数一致，171 须确认无失败书目。
- **TQ-09** 086 无需设备。脱敏样本仅证实嵌套帖子编号为字符串等形状，空 tags 不证明成员格式。
- **TQ-10** 103 从重定向目标提取书号。147 的状态仍需结合后续跳转和身份复查，148 只有登出响应和独立身份复查同时成立才确认。离线状态样本不含跳转地址或身份材料。
- **TQ-11** 认证与设备原语：App `/reading/user/info/v/` 未登录也返匿名假用户，严禁用于验活（必须用 Web `API-149` 且校验 `Number(data.id) > 1`）；`API-146` 的 `token` 字段不写入纯合成夹具；`API-152` 的 `privilege_id` 超 `MAX_SAFE_INTEGER`，须模板直拼 JSON 防精度丢失；`API-153` 禁 `waylon` 非 gzip + `7.3.7.33` 袋（实测 0 字节空包）；`API-156` 须 `aid=3040`（`1967` 回 `6000`）；`x-ss-stub` 要求无空格紧凑 JSON。
- **TQ-12** 发现与社区实测坑：`079` 传前页复合 `selected_items` 配非 0 `sort_by` 会静默返 0 本，`word_type=1/3` 实测未过滤字数；`085` 缺 `cell_id` 必回 `100103`，传 `limit=10` 仍下发 30 本；`097` 旧示例作者带 `2_` 前缀回 `101015`（禁擅自剥离改查他人），`user/profile` 对失效示例作者可回 `103001`；`109`/`item/v2` 的 `user_info.user_id` 为 51 字符加密串、`need_reply=1` 体积膨胀约 5.3×、样本 `sort=1–4` 无排序差异；`181` 的 `book_id` 发字符串返 `data:null`（须原始 int64 数字字面量）；`180` 数据键为 `subscribe_items` 且 `tab_type=7` 报 `100107`；`179` 忽略 `count` 而 `limit` 生效、`offset` 不翻页；`178` 缺 `book_id` 回 `101060`、下架书回 `101021`。
- **TQ-13** 写接口数字字面量与同步陷阱：`bookmark/add` 缺 `line_pos` 回 `101013`；`bookmark/sync` 的 `del` 侧实测 no-op，删除必须单调 `169`；`169` 的 `bookmark_ids` 与 `164` 的 `{"book_ids":{"0":[...]}}` 均须原始 int64 JSON 数字字面量；无独立 `bookmark/update`（须删旧增新）。
- **TQ-14** 已知坏/伪只读端点与差异备忘：`bookname/v` 实为上报写端点（`ReportBookInfoRequest`）禁当查询用；`excerpt/history/v:version/` 与 `good_comment/book/` 恒 `101116`；`booklist/add/` 恒 `404`；`ranklist/random|sequence/v` 与 `new_category/cell/v` 恒 `100103`；无官方云端删阅读历史接口；`detail/v2` 与 `bookshelf/list/v2` 无替代收益。现仓 `argusEncrypt` 未发 f15/f21/f25 且 f20 为 varint `738`（非 Maicy 551 bean `"none"`），若 `164` 等挑剔接口异常再比对；切 `log5-applog-lq.fqnovel.com` 或 `api.fqnovel.com` 须同步更新 `ALLOWED_UPSTREAM_HOSTS`。
