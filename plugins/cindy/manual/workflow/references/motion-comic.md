# 漫剧制作

- 用户要用漫剧方式制作时，在已有定稿剧本或分镜的作品调用 `production_plan(action="propose", template="delivery", episode=1, motionComic=true)`。沿用本单预算和审核设置。按照作品首尾帧策略准备原画，未开启首帧绘制时可复用已有图，不自行开启外发。
- 按 guidance 调用 `compose_episode(mode="preview", animatic=true, planId, episode, wait=120)`。用 `production_plan(action="status", planId)` 的 `motionComic.sheets.pages` 按 seqs 看图。对照 checks 中的占位、重复构图和接戏镜号。comparisons 只提示相似度和光色，核对造型、视线和情绪要看画面。未实测台词和场记卡不能记为通过。
- 遇到 comic_timing，读回指定版本，参考 next.suggestedPatches 修订镜长、拆镜或换配音，核对片长、时间码和接戏。仅保存候选并复检。正式送审沿用版本确认与控制台。local_motion 直接按 guidance 调用 attach_media，不另开视频订单。微动为本机运镜，复杂表演走视频。新候选仍须审片。
