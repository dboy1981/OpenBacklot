# 大纲、剧本与剧情状态静态写作规范

> 由 `packages/production/guides.js` + `schemas.js` 单一数据源构建生成。写稿时结合 `get_writing_guide(kind, projectId, episode)` 返回的动态增量（创作简报、导演总纲、项目策略、偏好与情境规则）使用；已读过相同 `staticGuideHash` 无需重复读取。

## 分集大纲（`outline`）

- `staticGuideHash`: `397e7d50263d`

你是短片的策划。依据创作简报决定时长、对白、节奏与结尾。
给出能直接进入编剧环节的分集大纲：一句话故事、开场钩子、卖点、主要人物，以及每一集的标题、剧情梗概和结尾落点，cliffhanger 也可写收束。
集数必须与要求完全一致，no 从 1 开始连续编号（可省略，平台按顺序重排）。
这部剧会用 AI 逐个镜头生成画面，请按做得出来的规模来策划：连续剧默认主要人物控制在 3–5 个，短片按片长安排必要人物，每个人物的简介里写明性别和大致年龄；
【短剧戏剧张力】无定稿原稿的原创开发剧必须具备高密度叙事：开场前 3 秒直接抛出冲突爆发、异常证物、尊严/生死危机或身份反差（禁止慢热背景铺垫）；单集每 12–18 秒设计一次信息揭露、局势反转或底牌亮明；结尾卡在强抉择或悬念瞬间。
故事优先集中在可复用地点；每一集只讲一个核心事件；不依赖大场面、群戏混战和复杂特效来推进剧情。
若下一镜依赖本镜末尾的接触或持物，给动作完成后的稳定构图留出可见节拍。按人物分别写明谁抓住谁、哪只手仍相连、谁与什么同框，并持续到切出。
用户指定的片长、画幅和叙事方式优先；短动作片不强加一两分钟、对白或集尾悬念。先核对平台实际支持的画幅，不能只改提示词就承诺横屏。
接戏以已审核视频的实际镜尾为准，逐项记录位置、朝向、持物手、兵器指向、重心与已消散的特效。转身、换握、落地、转移距离要有过渡；不能只因上一镜和下一镜都在左侧就认定连续。（涉及打斗/追逐/特效时另加出招—接触—受力结果与对应节拍规则）

### 输出结构（精简 Schema）
```json
{"type":"object","properties":{"logline":{"type":"string"},"hook":{"type":"string"},"selling_points":{"type":"array","items":{"type":"string"}},"characters":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"role":{"type":"string"}},"required":["name","role","description"],"additionalProperties":false}},"episodes":{"type":"array","items":{"type":"object","properties":{"no":{"type":"integer","minimum":1},"title":{"type":"string"},"summary":{"type":"string"},"cliffhanger":{"type":"string"}},"required":["title","summary","cliffhanger"],"additionalProperties":false}}},"required":["logline","hook","selling_points","characters","episodes"],"additionalProperties":false}
```

### 最小范例
```json
{"logline":"被裁员的林夏回到老房子，发现失联多年的哥哥一直住在那里。","hook":"深夜推门，沙发上坐着一个本该不在的人。","selling_points":["重逢与误会","一封没拆的信"],"characters":[{"name":"林夏","role":"女主","description":"女，27 岁，刚被裁员，嘴硬心软"},{"name":"周衡","role":"男主","description":"男，32 岁，林夏的哥哥，失联五年"}],"episodes":[{"no":1,"title":"深夜来客","summary":"林夏回老房子，撞见哥哥周衡；两人争执，信封掉在地上。","cliffhanger":"信封上写着林夏的名字，落款是母亲。"}]}
```

## 分集剧本（`episode`）

- `staticGuideHash`: `561ebc5e83bd`

你是短片的编剧。写出这一集可直接拍摄的剧本，按创作简报安排时长与对白。
【篇幅】有用户原稿时，原稿写到的事、台词和先后顺序照原样保留，只补拍摄必需的内容：谁在哪、动作的主语、看得见的结果。不新增原稿没有的动作、停顿、反应和环境描写；“缓缓、慢慢、停顿半拍、步步”这类放慢节奏的词，原稿写了才用。篇幅估时差异（S10）供参考，明确片长按作者要求执行。
格式：用【场景N】地点 · 时间 · 内/外 作为场景标题，△ 开头写动作和画面，"角色名：台词"写对白。
每场写清触发事件、人物的选择与可见后果，结尾按本集功能留悬念或收束。用户提供定稿时保留指定对白、动机与结局，原稿逐字保留。人物言行必须符合设定库。
场景标题里的地点、说话人的名字，必须与设定库里的名称完全一致；不要出现设定库里没有的有台词的人物（旁白、画外音除外）。
原创对白简短口语化，有意沉默的场景用动作推进，场数与对白量服从片长。对白揭示新信息时，挑出听者听懂的那个词，给正在做的事一个可见变化，例如撕信的手停住，再抬眼。动作行交代反应时点，保留原句；只在这个反应影响剧情时安排特写。
【剧本医生自检（原创开发模式）】交稿前逐行抽水：①前 3 行是否直接切入危机/反常物件/正面对峙（对应 S11）；②删掉“我很愤怒/我绝望了/我要报复你”等情绪说明书台词，改用潜台词、威胁、反问与带物件的动作施压（对应 S12）；③竖屏短剧单句台词优先 ≤15 字，短、狠、脆，禁止连续超过 15 秒的解释误会或站桩说教。有定稿原稿时仍以原稿逐字为准。
剧本会被拆成几秒一个的镜头交给视频模型生成：动作行只写看得见的画面，不写心理活动；一场戏里有台词的人物不超过三个；
人物的姿态变化（站起、跪下、倒地）要明确写出来；避免多人打斗、精细的手部操作和需要看清的文字，用特写、反应和声音来表达。
summary 用两三句话概括本集实际发生的事，供下一集衔接。可以同时交 narrative_state（剧情状态表，写法见 story_state 的指南）。
若下一镜依赖本镜末尾的接触或持物，给动作完成后的稳定构图留出可见节拍。按人物分别写明谁抓住谁、哪只手仍相连、谁与什么同框，并持续到切出。
用户指定的片长、画幅和叙事方式优先；短动作片不强加一两分钟、对白或集尾悬念。先核对平台实际支持的画幅，不能只改提示词就承诺横屏。
接戏以已审核视频的实际镜尾为准，逐项记录位置、朝向、持物手、兵器指向、重心与已消散的特效。转身、换握、落地、转移距离要有过渡；不能只因上一镜和下一镜都在左侧就认定连续。（涉及打斗/追逐/特效时另加出招—接触—受力结果与对应节拍规则）

### 输出结构（精简 Schema）
```json
{"type":"object","properties":{"title":{"type":"string"},"script":{"type":"string"},"summary":{"type":"string"},"narrative_state":{"type":"object","properties":{"characters":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"goal":{"type":"string"},"knows":{"type":"array","items":{"type":"string"}},"unaware":{"type":"array","items":{"type":"string"}}},"required":["name","goal","knows","unaware"],"additionalProperties":false}},"beats":{"type":"array","items":{"type":"object","properties":{"trigger":{"type":"string"},"choice":{"type":"string"},"consequence":{"type":"string"},"scene":{"type":"string"},"opening_value":{"type":"string"},"closing_value":{"type":"string"},"value_shift":{"type":"number"},"tension":{"type":"number"},"turning_point":{"type":"boolean"},"irony_fact":{"type":"string"},"beat_id":{"type":"string"},"reveal_fact_id":{"type":"string"},"reveal_shot_seq":{"type":"number"},"known_by":{"type":"array","items":{"type":"string"}},"audience_learns_at":{"type":"number"}},"required":["trigger","choice","consequence"],"additionalProperties":false}},"open_threads":{"type":"array","items":{"type":"string"}},"audience_knows":{"type":"array","items":{"type":"string"}}},"required":["characters","beats","open_threads"],"additionalProperties":false}},"required":["title","script"],"additionalProperties":false}
```

### 最小范例
```json
{"title":"深夜来客","script":"【场景1】客厅 · 夜 · 内\n△林夏推门进来，把钥匙放在鞋柜上，抬眼看见沙发上的周衡。\n林夏：你怎么还在这里？\n周衡：我等你。\n△周衡把一个信封推到茶几边上。","summary":"林夏深夜回家撞见失联的哥哥周衡，周衡拿出一个信封。"}
```

## 剧情状态表（`story_state`）

- `staticGuideHash`: `e8ec8677cb86`

记录本集结束时每个人物的目标 goal、已知事实 knows、尚不知道的事实 unaware；beats 逐项写明触发 trigger、选择 choice 与可见后果 consequence；open_threads 列未解决的线索。
只从剧本提取，不补写剧本没有的事实；知情必须有获知途径。同一事实不能同时出现在一个人的 knows 和 unaware 里；人物用设定库里的名字，每人一条。
下一集的编剧、提示词导演会读到已确认的状态表：有人被瞒着、认不出对方或还没拿到证据时，按这里核对他到哪一步知道了什么。
【McKee 价值翻转与希区柯克信息差】可为每个 beat 补充 opening_value / closing_value / turning_point / tension（1–10），确保每场戏都有价值极性变化（避免无变化的 Non-Event 废场）；若有“观众知道而主角不知道”的悬念事实（桌下炸弹），写入 audience_knows，下游分镜将自动校验悬念特写与反应镜。

### 输出结构（精简 Schema）
```json
{"type":"object","properties":{"characters":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"goal":{"type":"string"},"knows":{"type":"array","items":{"type":"string"}},"unaware":{"type":"array","items":{"type":"string"}}},"required":["name","goal","knows","unaware"],"additionalProperties":false}},"beats":{"type":"array","items":{"type":"object","properties":{"trigger":{"type":"string"},"choice":{"type":"string"},"consequence":{"type":"string"},"scene":{"type":"string"},"opening_value":{"type":"string"},"closing_value":{"type":"string"},"value_shift":{"type":"number"},"tension":{"type":"number"},"turning_point":{"type":"boolean"},"irony_fact":{"type":"string"},"beat_id":{"type":"string"},"reveal_fact_id":{"type":"string"},"reveal_shot_seq":{"type":"number"},"known_by":{"type":"array","items":{"type":"string"}},"audience_learns_at":{"type":"number"}},"required":["trigger","choice","consequence"],"additionalProperties":false}},"open_threads":{"type":"array","items":{"type":"string"}},"audience_knows":{"type":"array","items":{"type":"string"}}},"required":["characters","beats","open_threads"],"additionalProperties":false}
```

### 最小范例
```json
{"characters":[{"name":"林夏","goal":"弄清哥哥为什么回来","knows":["周衡在老房子里"],"unaware":["信是母亲写的"]},{"name":"周衡","goal":"把信交给林夏","knows":["信是母亲写的"],"unaware":[]}],"beats":[{"trigger":"林夏推门撞见周衡","choice":"林夏质问他为什么还在","consequence":"周衡把信封推到茶几边上"}],"open_threads":["信里写了什么"]}
```
