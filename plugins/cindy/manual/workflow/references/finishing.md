# 先救镜，再从观众角度看整片

## 同一镜头的返修和试剪

`get_media(scope="shot",packet=true)` 中的 `facts.adjacent` 标出相邻镜号、台词和可用版本。按 `edge` 看前镜尾部或后镜开头。`duration` 是已测片长，`missing` 表示无可核对版本。用 `mediaId` 调取实帧，不能把文字描述当作已看画面。选择试剪、改拍或其他做法由 Agent 决定。

1. 正常审片。连续看过确实可用的部分，随 `record_review` 附 `highlights`。每段用实测秒数和可见依据，最多六段。如 `[{"start":0,"end":2,"evidence":"手指稳稳捏住车票"},{"start":4,"end":6,"evidence":"松手后人物走出画面"}]`。它只记录证据，用户在工作台手动标记的范围优先。
2. 普通单镜在本次审片回执看方案，断点续接用 `prepare_generation(use="next",episode,shot)`，无需先读整份镜头包。制作单沿用原计划。出现 `splicePreview` 后，核对开头、借用段与落幅，决定拼接时可调用 `attach_media`。方案只考虑当前无对白镜头的未送审失败版，借用段须能覆盖整个缺口。带声音的主版本要有声音通过记录，保留该版原声。已采纳、有在途订单、机器阻断或证据不够时不提拼镜。旧版素材没有时间标记时先回看。
3. 出现 `trimPreview` 时核对保留区间的起止秒数和动作。只考虑没有对白、说话人和音轨的当前失败候选。须有单段连续标记，每项失败证据的时间都在保留段外，合计裁去 0.1 至 1.5 秒、最多四分之一片长，保留至少 1 秒。仅有“结尾不好”等描述时不推断切点。用户标记优先。
4. 确认值得试剪后，`attach_media` 可复用对应的 `guidance.args`。也可按项目、集和镜号传 `repairFromMediaId=splicePreview.openingMediaId`、`localRepair={spliceProposal:splicePreview.key}`。裁切改用 `trimPreview.mediaId` 和 `trimProposal`。重试沿用同一 `operationId`，需要抽帧加 `inspect=true`。OB 重新核对来源、证据和文件，制作新候选并抽帧。已有 inspection 时直接审片，不重复抽帧。复查新候选的起幅、落幅或切点前后约 0.2 秒的视线、手势、重心、光色和环境声，再看完整动作。保留原片，不自动采纳。旧方案失效时重取镜头包。仍有缺口时再考虑补拍，沿用原授权和制作单。

## 初剪先看，再对照

- `inspect_review_media(projectId,episode,mediaId,evidence="audience")` 提供本机临时影片和 viewId。匿名拷贝保留片内画面、音轨与内嵌字幕，移除原路径、容器标题和章节。只交 files 中的文件给独立看片人。文件约 30 分钟后或服务正常退出时清理。画面里的片名、片尾和水印仍可见。如不能独立看片，明确说明只做了自查。
- 看片人先写自己看懂的事、情绪落点、困惑或停顿的起止秒数和原因。不能完整播放或没有听到原声音轨时用 samples。主会话调用 `compose_episode(projectId,episode,mediaId,action="viewer_cut",audience=下方对象)`。时间按整片计算，替换成实际观感。没有问题用空数组。

```json
{
  "mode":"plan","viewId":"本次编号","watched":"full",
  "story":"她决定不再等这班车。","emotion":"放下车票时才看出她下了决心。",
  "issues":[{"kind":"drag","start":2.2,"end":2.8,"evidence":"手已离开画面，空窗台停留过久"}]
}
```

- 记录后才对照该版分镜的可见动作、情绪和落幅。unclear、continuity、performance、sound 只定位。drag 仅在完整观看、使用已采纳视频、同镜内部、避开字幕对白和转场、音轨有连续静音证据时试剪。每镜至多一处，0.2 至 1.5 秒，最多四分之一镜长，两端各留至少 0.4 秒。留白若有叙事意义，保留原片。
- 续接用同一原版编号和 `audience={"mode":"read"}`。可剪时按回执用 `{"mode":"preview","planKey":"回执给出的编号"}`，仅在本集预览栏新增候选，同步重算时间轴和配套字幕。重复请求复用原结果。修改意见、采纳或改动源素材后需重新核对。
- 匿名对照再取一次 audience，保留原版 mediaId，另传 compareMediaId 为试剪编号。只交匿名文件 A、B 给未接触版本顺序的看片人。完整看完两版后，主会话提交 `{"mode":"compare","viewId":"本轮编号","watched":"full","prefer":"tie","evidence":"写明动作和节奏上的实际区别"}`。偏好填 A、B 或 tie。揭晓后同轮不能改票，read 可恢复最近一次结果。盲看不代替正式审片、送审、采纳和成片核验。
- 验证一条创作建议时，用户在「成片 → 创作试片」选同集的原版和试验版，记录唯一改动和成本。观众先看片后写原话，可选无差异或无法判断。`compose_episode(projectId,episode,action="viewer_cut",audience={mode:"craft_report"})` 只读本集按建议和修订号分组的统计，演练单列。误报由作者复核。反馈轮次不能当成独立人数或平台留存，不能替代正式审片。
- Cindy 普通合成回执默认折叠时间轴和重复的渲染详情。查成片状态用 action=status，保留各版编号、是否仍对应当前选片、待核对镜头、渲染错误与质检异常。需要完整参数、历史或字幕内容时传 includeDetails=true。完整结构化结果仍交给工作台。

## 本机检查和双版对照

- 制作项目用 `inspect_review_media({projectId,evidence:"qc",mediaIds:[a,b]})`。一次可查 1–12 个视频或音频版本，单版可传 mediaId。qc.items 分别返回格式、时长、响度和黑场、静帧、静音区间。每项默认 8 段，includeDetails=true 取 40 段。按单版传 intervalOffset=nextOffset 续读。检查每项 error。没有音轨与有轨静音分开看。
- `inspect_review_media({projectId,evidence:"pair",mediaId:a,compareMediaId:b,frames:[0.4,1.5],offsetSeconds:0.2})` 返回左右对照图的本机路径 pair.preview。frames 为重叠区内 1–6 个左版秒数，省略时自动取样。右版时间为左版加偏移，可为负。rows 中 left、right 是实际帧时间，先核对时间是否对应同一动作。
- 两版录到相同声音时，pair 传 `sync:true` 并省略 offsetSeconds。最多核对 60 秒，查找 ±15 秒内的固定偏移。sync.state 为 uncertain 时保留手动定位。
- 两种操作都不提交审片记录。黑场可能是转场，静帧可能是定格。结合实际画面和声音判断后，按原流程审片。纯剪辑项目见 edit-quality.md。

## 连续核对切点

制作项目用 `inspect_review_media({projectId,mediaId,evidence:"seam",window:[3,6]})`，从已有视频中导出 0.04–12 秒的本机 MP4。seam.preview 指向短片，hasAudio 表示是否有音轨。按实际播放结果核对接点、声音和动作。此操作不启动模型，也不登记审核。纯剪辑用 edit.md 第 23 项按段号联看。

同一镜头的两版动作相同时，传 `{projectId,evidence:"seam",mediaId:前段,compareMediaId:后段,offsetSeconds:0}` 找接点，可选 window 限定前段秒数。核对 join.preview 后，把选中的 joins[].spliceTakes 原样放进 `attach_media(repairFromMediaId=前段,localRepair={spliceTakes})`。align 会对齐人物大小、位置和颜色，再缓缓恢复，不能与 returnSeconds 同用。只支持单人和干净背景。
