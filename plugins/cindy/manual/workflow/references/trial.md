# 单镜试拍

适合新作品中一场、一个独立起幅、有出镜角色的试片。先沿用用户指定的制作方式。已有文稿、跨镜连续动作、依赖前镜、无人空镜、复杂道具库按常规流程。试拍只简化写稿，不自动选择模型、改用文字参考、开启自动采纳或授权付费。

1. 在空白作品中使用。新建可用 `manage_project(action="create", title=作品名, prompt=用户原话, mode="trial")`。有已知作品编号时先核对，不重复建项目。
2. Agent 从用户要求中构思一个镜头，调用一次 `save_content`。把情绪和观众必须看到的动作取舍放在镜头本身。下例的作品编号和操作编号需换成实际值。

```json
{
  "projectId": "PROJECT",
  "kind": "trial",
  "expectedBase": null,
  "operationId": "trial-1",
  "value": {
    "cast": [{"name":"林夏","description":"女，约三十岁，齐肩黑发，穿灰色风衣。"}],
    "style": "自然光写实电影",
    "setting": "候车室，左侧晨光照亮旧窗台。",
    "shot": {
      "duration": 6, "scene": "候车室", "framing": "中景", "camera": "固定",
      "action": "林夏把手里的车票放在窗台上，转身走出画面。",
      "story_evidence": "车票留在窗台，人离开",
      "emotion": "攥紧车票到松手离去",
      "image_prompt": "林夏站在窗边，右手捏着一张车票，左侧晨光落在窗台上。",
      "video_prompt": "中景固定机位，左侧晨光照亮窗台。林夏把手里的车票放在窗台上，转身走出画面。窗台上的车票被风掀起一角。",
      "end_state": "窗台上的车票被风掀起一角"
    }
  }
}
```

必填 cast 及每人的 name、description，还有 shot 的 duration、scene、framing、camera、action、image_prompt、video_prompt。可补 style 和 setting。按 cast 顺序生成出镜名单。有对白同时给 line 与 speaker，保留用户原话。复杂表演参考分镜手册。

3. 核对 drafts 和 guidance。单镜里的表现力字段和按文字推算的冗余时长放在 advice 供取舍。对白放不下、明确的片长要求和技术限制仍需处理。中间稿不发卡，有误先按对应版本修订和复检。定稿后一次 complete_task 合并送审，保持大纲、设定、剧本、分镜的顺序。重试使用相同操作编号及内容，重放先核对是否已送审。已有稿件用普通 save_content 或 edit_storyboard 修改。
4. 采纳后按 get_plan 继续。需要定妆时保留参考图要求，已有快速试拍文字回退设置时才可用文字锚定。未核实的订单先查原单，所需授权和预算仍按原流程确认。
