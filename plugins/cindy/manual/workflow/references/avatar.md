# 数字人主播

通过 compose_episode(action="avatar", projectId, episode, avatar={...}) 在本机制作。只可用于个人、研究或学术用途，不能用于商用或冒充他人。先取得本人对声音、肖像和新台词用途的授权，不得用普通剪辑授权替代。缺少授权时仅检查环境与整理文案，不建档、不生成。无需购买订单或外发。参考动作来自原视频并会循环。

1. avatar.mode=check 验证离线引擎，list 查看本作品档案。缺少环境时调用 manage_project(action="repair_tools",tool="avatar",repairAction="inspect")。展示下载内容及用途，明确同意后用 install、userConfirmation 原话和新 operationId。running 时用 inspect 加 options.wait=true 查询，验证成功再继续。安装授权不包含肖像或音色授权。建档前核对用户授权范围和准确逐字稿，参考音频不要包含旁人或音乐。
2. 每位执行一次 avatar={mode:"register",id:"ask",name:"长袖",consent:true,authorization:"用户实际授权说明",source:{path:"主片绝对路径",start:1,duration:6},transcript:"对应原话",listener:{path:"倾听片绝对路径",start:1,duration:5}}。id 用小写字母开头，时长 2–20 秒。单人可省略 listener。另一位可设 reply。删除前确认，使用 mode=remove、id、confirmName。仅删除本机该档案。
3. 将文案按说话人编为短句，保持原意。avatar={mode:"plan",cast:["ask","reply"],script:"问：今天讲什么？\n答：讲银元。"}。单人 cast 只放一个编号，可直接逐行传文案。也可改用 lines:[{speaker:"ask",text:"…"}]。最多 60 句，每句最多 80 字。长袖左问、白色短袖右答，要有两份 listener。
4. 核实用途后沿用台词和 cast，改 avatar.mode=render，带 avatar.purpose="personal" 或 "research"，外层 mode="preview" 或 "final"。返回 running 时继续 avatar={mode:"status"}，wait=10，不要重发。取消须 mode=cancel 和当前 jobId。每个作品同一时间只处理一单。检查输出和字幕，优先短样片，再生成整段。出现错误时检查授权、参考片段、依赖或换用无遮挡素材。
