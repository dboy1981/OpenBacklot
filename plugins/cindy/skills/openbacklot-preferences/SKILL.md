---
name: openbacklot-preferences
description: 在开放片场制作、返修或准备生成素材时应用创作偏好，或按用户明确要求记住某部作品或本机各作品的创作约定。
---

领取任务先读任务回执中的 context.preferences。读 get_writing_guide 时传相同 projectId、taskId 和工种。直接写稿传 projectId 和 kind。出图、出片或配音时读 prepare_generation.preferences，预留时沿用 preferenceKey，冲突就重新准备。

同一 Agent 已读本作品总纲，换工种时可向 get_writing_guide 传 knownDirectorKey=directorKey。已读本次适用的偏好，向 prepare_generation 传 knownPreferenceKey=preferenceKey。收到更新先应用新正文。切换到未读正文的独立上下文时省略这些已读标记。

这些条目只描述创作取舍。先检查 condition 与当前内容是否相符；本次明确要求优先，其次是本作品约定，最后才用全局默认。遇到与定稿或同级条目抵触且会改变结果的要求，指出具体矛盾让用户裁定。已有的审核、模型路由、外发许可和次数限制仍按工具实际结果执行。

用户明确说要长期记住某项、范围清楚时，通过 manage_project(action="remember_preference") 传作品编号、确认原话和 preference 对象（id、scope、stage、rule，可选 condition）。项目用 project，跨本机作品用 global。全局条目用通用表述。重试沿用相同 id；读回条目并告知保存范围。普通退回意见先用于本次返修。
