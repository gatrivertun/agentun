# agentun · 深胡桃木极简桌工位动画统一重制提示词（共 60 张）

> **说明**：
> - `typing-a.png` / `typing-b.png`（敲键盘 8 帧）已换好深胡桃木桌，**无需重做**；
> - `walk` / `walk-coffee` / `walk-book` / `sofa` / `window` / `petcat` / `visit` / `pet-cat` 不带桌子，**100% 无需重做**；
> - 仅需将以下 **10 套带桌子的工位动作**（每人 20 张 × 3 人 = 60 张）按新深胡桃木母图覆盖进 `D:\项目\tunsagent\app\public\assets\v2\`，**代码一行不用改，直接生效！**

## 直接复制给桌面版 GPT 的总提示词

```text
请读取我本地刚刚生成定稿的 3 张深胡桃木工位母图与 3 张角色三视图：
- Gemini 母图：D:\项目\tunsagent\app\public\assets\v2\gemini-typing-a.png（配三视图 D:\项目\tunsagent\assets\gemini-q.png）
- Claude 母图：D:\项目\tunsagent\app\public\assets\v2\claude-typing-a.png（配三视图 D:\项目\tunsagent\assets\claude-q.png）
- GPT 母图：D:\项目\tunsagent\app\public\assets\v2\gpt-typing-a.png（配三视图 D:\项目\tunsagent\assets\gpt-q.png）

请严格遵守以下铁律，为三位角色（{id} 依次为 gemini、claude、gpt）各生成以下 10 套（每套 2 张 2x2 四宫格，共 8 帧）带深胡桃木极简细腿桌的工位动作图，直接保存到 D:\项目\tunsagent\app\public\assets\v2\ 覆盖同名文件：
- 统一规格：3:2 横版（1536x1024）、2x2 四宫格、纯亮绿幕 #00FF00 背景、无分割线、无边框、无文字、无地面投影。
- 母图锁死铁律：每张图中的【深胡桃木极简细腿办公桌、奶油办公椅、发光显示器、键盘】必须 100% 像素级锁死在对应 `{id}-typing-a.png` 母图的位置与比例，四周边距充足，4 条细桌腿和 5 个椅轮完整可见绝不切底边！仅变化人物动作与屏幕内容。

对每位角色 {id} 依次生成 20 张：
1. {id}-coffee.png（1~4帧）+ {id}-coffee-b.png（5~8帧）：喝咖啡（伸手端热咖啡杯 -> 举到嘴边 -> 闭眼幸福抿一口冒热气 -> 缓缓放下满足微笑）。
2. {id}-sleep.png（1~4帧）+ {id}-sleep-b.png（5~8帧）：趴桌睡觉（困倦打哈欠 -> 趴倒臂弯 -> 熟睡呼气微沉 -> 熟睡吸气微起带甜美微笑）。
3. {id}-poke.png（1~4帧）+ {id}-poke-b.png（5~8帧）：被戳回头互动（惊讶回头看镜头 -> 脸红 -> 开心挥手比耶/眨眼 -> 微笑准备转回屏幕）。
4. {id}-special.png（1~4帧）+ {id}-special-b.png（5~8帧）：异常态（左上等批准侧头期待、右上卡住抱头冒汗/GPT做双手交叉我拒绝、左下额度耗尽滑落一半、右下横躺工位旁地面昏倒）。
5. {id}-gaming-a.png（1~4帧）+ {id}-gaming-b.png（5~8帧）：打游戏（前倾双手狂敲键盘鼠标、眼睛亮晶晶、屏幕闪耀彩色游戏激战光效）。
6. {id}-reading-a.png（1~4帧）+ {id}-reading-b.png（5~8帧）：工位看书（端坐双手捧精装书阅读、抬手翻页、若有所思微笑、合书点头）。
7. {id}-phone-a.png（1~4帧）+ {id}-phone-b.png（5~8帧）：工位玩手机（后仰靠椅背翘二郎腿捧发光手机刷屏、拇指滑动偷笑、警觉微抬头偷瞄）。
8. {id}-snack-a.png（1~4帧）+ {id}-snack-b.png（5~8帧）：喝奶茶吃零食（拿起珍珠奶茶咬吸管幸福吸一口 -> 啃小饼干鼓腮帮子眯眼满足笑）。
9. {id}-music-a.png（1~4帧）+ {id}-music-b.png（5~8帧）：戴耳机听歌干活（戴可爱头戴式耳机一边手按键盘敲代码一边随节拍轻晃脑袋飘小音符）。
10. {id}-angry-a.png（1~4帧）+ {id}-angry-b.png（5~8帧）：吵架生气（鼓脸炸毛、转头叉腰拌嘴、冒红色十字青筋/GPT双手交叉我拒绝、气呼呼扭头）。
```
