# 时间线、字幕、混音与导出

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

1. 看画面用 `{op:"sample",id:"素材或导出编号",times:[0.2,1.6]}`，最多 12 帧。按用户要求挑选镜头。目标时长粗剪用 `{op:"rough",seconds:30}`，保留顺序，优先避开切断跟随字幕，再比较黑场、定格和切点。只做技术筛选，需复核语义、对白和字幕。
2. **局部改片优先用 patch**。知道要删除的成片区间就直接改。需要定位时用 `{op:"read",at:2.5,count:3}`，只返回命中片段的序号、原素材时间 sourceTime 和附近片段（默认 3 段，最多 20 段）。片段从 1 编号，时间区间包含起点、不含终点。
   - `{op:"patch",changes:[{op:"cut",start:2,end:4},{op:"move",clip:2,to:1}]}` 先按成片秒数删除第 2 至 4 秒，可跨片段和变速区间，再把删减后的第 2 段移到开头。每条操作都基于上一步的结果。一次提交 1–100 条，有一条无效则整组不保存。
   - 分割用 `{op:"split",at:2.5}`，按成片秒数。修改用 `{op:"set",clip:1,start:1,end:5,speed:1.5,volume:0.8,locked:true}`，只传要改的字段，入点和出点为原素材秒数。**滑窗重选**用 `{op:"slip",clip:1,start:2.2}`（或传 `delta`），保持该段时长不变、在原片内平移取景窗口。**全片等比变速**用 `{op:"retime",factor:1.15}`，等比缩放所有未锁定片段的速度（图片缩放停留时长），自动跳过 `locked:true` 片段。复制到相邻位置用 `{op:"copy",clip:1}`，移出用 `{op:"remove",clip:1}`，插入用 `{op:"insert",id:"素材编号",to:2}`，省略 to 追加到末尾。画幅、音乐、字幕、配乐音量与整轨锁定用 `{op:"settings",ratio:"9:16",music:null,lockedTrack:false}`。这些操作放入 changes。
   - **协议级锁定保护**：已设 `locked:true` 的片段或 `lockedTrack:true` 的主画面轨会拒绝除解锁外的修改与自动改剪（返回冲突），保护用户手工精调。
   - **响度一键校准**：先用 `{op:"loudness",targetLufs:-16}` 测算各段原声 LUFS 与真峰值（自动跳过锁定段并返回 `token`），确认后再传 `{op:"loudness",targetLufs:-16,apply:true,token}` 一次性原子写入各段 `volume`。
   - **指着说批注**：工作台在画面框选留下的结构化批注会自动出现在 `{op:"read",brief:true}` 的 `openNotes` 中（含片段序号、时间码、`box` 归一化坐标和说明）。也可用 `{op:"note",action:"list"|"add"|"resolve"|"reopen"|"remove",...}` 读取、添加或标记已处理。
   - 单独用 `{op:"undo"}` 或 `{op:"redo"}`。一次撤销或重做一组，保留素材。撤销后提交新改动会清空重做列表。patch、undo、redo 默认只返回版本、时长、段数、canUndo、canRedo 等摘要，需要完整时间线才在外层加 includeDetails=true。
3. 整体重排用 `{op:"save",plan:{clips:[{id:"素材编号",start:0,end:3,speed:1,volume:1}],ratio:"9:16",music:null,subtitle:null,volume:0.18}}`。传 clips 时整条替换，可重复使用同一素材的不同区间，最多 500 段。省略的方案字段保持不变。入点和出点用原素材秒数，速度 0.5–2，原声音量 0–2，配乐音量 0–1。画幅可为 auto、16:9、9:16、1:1。music 与 subtitle 传对应素材编号，null 停用。跟随字幕的整条替换需保留读回的 anchor，省略时以新时间线重新对齐。用 `{op:"restore",revision:历史版本号}` 恢复为新版本，外层仍传当前 revision。
4. **字幕与声音**。新启用的 SRT 按当前时间线对齐，默认跟随裁切、移动、复制和变速。旧项目仍按固定时间。用 patch 中的 `{op:"settings",subtitleMode:"follow"}` 从当前时间线起跟随，或用 `fixed` 恢复原 SRT 时间。用 `{op:"captions",offset:0,count:12}` 读取实际烧录时间与文字，最多返回 120 条。所有对应画面移除时跟随字幕也会消失。字幕正文不会自动改写，剪到半句话请试播复核。原声淡入淡出用 `{op:"set",clip:1,fadeIn:0.3,fadeOut:0.5}`，填成片秒数，范围 0–30，片段太短时按比例缩短，试播和导出时生效。
5. **逐段适配画幅**。用 `{op:"patch",changes:[{op:"settings",ratio:"9:16"},{op:"set",clip:1,fit:"crop",focusX:0.25,focusY:0.5},{op:"set",clip:2,fit:"blur"}]}`。clip 从 1 开始。pad 保留全画面并留黑边，blur 保留全画面并虚化铺底，crop 裁切填满。位置表示裁掉的余量分配，0 靠左或上，1 靠右或下，默认 0.5 居中。位置整段固定。检查主体和字幕是否被裁掉，需要不同位置可先分割。
6. 用 `{op:"render"}` 试播，外层 mode 为 preview。要正式导出时外层 mode 为 final。用 read 加 jobId、waitMs 查看 job，running 时不要重复提交。取消用 `{op:"cancel",id:任务编号}`。done 时核对 outputs 中该修订号和模式的 file（相对于作品目录），工作台可试播和下载。相同修订重复导出会复用已有成品。
