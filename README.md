# 对话看板（Session board）

在每个会话里放一块看板：把回答压缩成一轮缩略大纲，或者把回答里划选的词/句收进看板，再从看板里挑几条加入模型上下文。

## 为什么制作这个插件

- 我是一名ADHD患者，在我和dsh聊天，讨论问题时，我发现有的时候可能我~~的“context”比ai还容易丢失~~容易忘记一些东西，我的原意是可以这个插件能划词来让dsh解释不懂的名词，辅助我记忆我上一步在干啥。
- 这个插件达成我基础的目标了，我可能会继续给这个插件提交更新，也欢迎大家一起更新或者提Issues,如果不是很难的需求我可能会去改。
- 差不多就这样了吧 by 26/12/7

## 安装

1. 克隆仓库到本地：`git clone <仓库地址>`，得到含 `package.json` 的目录。
2. 打开 DSH 的 **插件 / Plugins** 页，点 **添加插件**，选中这个目录。
3. 装好后插件列表里会出现「对话看板」；刷新页面，输入框下方就有「看板」按钮。

在 DSH 0.2.2-rc.5 上验证过：插件用到 `dsh.client` 客户端入口、`ctx.systemPrompt.context()` 和 `ctx.llm.stream()`，更早的版本没有测试。插件没有 npm 依赖、没有构建步骤，源码目录即可安装。

更新：在目录里 `git pull`，然后重启 DSH（Host 侧代码不热更）；只改了界面部分的话刷新页面即可。

## 用法

- **入口**：输入框下方出现「看板」按钮，点击后在右侧浮出面板；面板右上角的「停靠右栏」可把它变成右栏的「对话看板」标签页，标签页里点「浮窗显示」可切回浮动。
- **生成大纲**：在「大纲」栏点「生成本轮大纲」，用当前会话模型把最近一轮问答压成 5–8 条要点，按轮次分组保存。该调用不写入聊天记录，但会额外消耗一次模型请求。
- **划词入板**：在回复里选中文字，选区下方出现「＋ 看板」，点击即加入「摘录」栏。
- **加入上下文**：勾选任意卡片后：
  - 「加入上下文」= 持久加入，之后每轮请求的系统上下文里都会带上这些要点，直到点「移出上下文」；
  - 「仅本条消息」= 作为引用插入输入框，随下一条消息发出；
  - 「删除选中 / 清空」用于清理看板。
- **数据**：每个会话一块独立看板，保存在 `$DSH_HOME/session-board/boards.json`（可用 `DSH_SESSION_BOARD_FILE` 覆盖路径）。关闭插件后文件仍在。

## 限制

- 生成大纲需要该会话有活动的助手、且已选定模型；会话没有回复或没有活动 Agent 时会提示失败。
- 「加入上下文」的内容只进入模型系统上下文，不会作为聊天消息出现；移出后下一轮请求起生效。
- 看板不会随会话删除自动清理；需要时自行清空。
- 划词按钮与内置「引用」弹层并存，但位置在选区下方，避免与它重叠。

## English

**Install**: clone this repository, then open **Plugins → Add plugin** in DSH and pick the cloned directory (tested on DSH 0.2.2-rc.5; earlier versions untested). No npm dependencies and no build step, so the source directory is installable as is; after `git pull`, restart DSH for Host changes to load.

- Open the board from the **Board** button under the composer; float it on the right or dock it as a sidebar tab.
- **Outline this round** summarizes the latest exchange into 5–8 cards with the session model; one extra model request, never written to the chat.
- Select text in an answer and click **Add to board** to capture it as an excerpt.
- Select cards and choose **Add to context** (kept in later requests until removed) or **One message only** (inserted into the composer).
- Data lives per conversation in `$DSH_HOME/session-board/boards.json`.

## 许可

MIT，见 [LICENSE](LICENSE)。
