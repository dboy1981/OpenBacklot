# OB 内置技能索引

由 skills/catalog.json 生成。按当前授权和工具返回执行。

## setup · draft-then-confirm

接入、检查连接或定位工具故障

本地连通检查可离线完成，下载和安装需核对范围

跳过情形为已连接且只需制作

可用工具 manage_project, get_plan, save_content, prepare_generation

检查本机接入状态，先给出离线诊断。

## adaptation · draft-then-confirm

从参考片提取因果与原创方向

本机拆解后可保存改编候选，远程地址需联网

跳过情形为只剪原片

可用工具 manage_project

区分看见的线索和推断，给一个改编方向。

## web-motion · draft-then-confirm

制作代码动效或检查小屏排版 / 从全局资源库选花字、指标卡、清单、弹幕、通知条或转场遮罩 / 导入、预览和叠加 Lottie 矢量贴纸

本机预检不改时间线，添加和更新会写入剪辑

跳过情形为仅修改对白

可用工具 get_media, compose_episode

检查标题在手机上的可读性，保留原稿。

## publish · full-with-authorization

准备发行包、平台草稿或投递

本地打包不上传，浏览器草稿和外部投递需相应外发授权

跳过情形为仅审看样片

可用工具 compose_episode, manage_project

只准备本地发行包，不上传。

## motion-comic · full-with-authorization

漫剧预演、配音测时与动作选择

先查面板与配音，付费出图和视频需已有预算与授权

跳过情形为只看剧本

可用工具 production_plan, attach_media

检查哪些镜头可用静帧预演。

## short-drama · full-with-authorization

分集短剧、接戏与拍摄准备

候选可先保存，生成受项目授权和预算限制

跳过情形为只查导出规格

可用工具 get_plan, save_content, edit_storyboard, inspect_stage, production_plan, attach_media, inspect_review_media, record_review, compose_episode, approve_version

保留慢热开场，检查上下镜动作能否接上。

## dance · full-with-authorization

让虚拟角色照着参考视频跳同一支舞 / 把有重叠的几段舞蹈接成一条，不露接缝 / 给纯色背景前的舞者换一个场景

拆动作、找接缝、拼接、换背景和配乐都在本机完成，生成舞蹈画面需先说明模型、次数和费用并取得同意

跳过情形为按歌曲策划新的 MV

可用工具 manage_project, compose_episode, inspect_review_media, attach_media

先看这段舞蹈适不适合复刻，给出动作表和分段，不提交生成。

## commercial-ad · full-with-authorization

品牌片、产品演示与广告

可先写方案，生成和素材外发需已有授权

跳过情形为没有商业传播目标

可用工具 manage_project, compose_episode

按品牌素材核对能证实的卖点。

## preflight-audit · plan-only

开拍前或交付前核对缺口

只核对现有证据和订单，不补拍、不投递

跳过情形为仅写创意提案

可用工具 inspect_stage, manage_project, inspect_review_media, get_plan

列出当前版尚未核实的镜头和声音。

## hook-doctor · plan-only

明确要求诊断开场、集尾或比较节奏方案

只读诊断，不提交订单、不外发素材

跳过情形为只做导出或已锁定节奏

可用工具 get_plan, get_content

保留空镜，判断观众何时察觉异常。

## ppt · draft-then-confirm

生成通用商业或工作汇报 PPT（.pptx / .html / 配音讲解视频） / 把 OpenBacklot 作品的大纲、角色定妆照与分镜导出为提案或分镜汇报 PPT / 解析已有 .pptx 转为网页预览或配音讲解视频

纯本机零依赖生成 .pptx / .html，导出配音 .mp4 使用本机 Chrome/FFmpeg/TTS，不调用付费外发模型

跳过情形为仅剪辑成片时间线

可用工具 manage_project

根据这份内容生成可编辑 .pptx 汇报并附带演讲备注。
