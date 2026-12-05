import type { CoverCrop } from './cover-crop'

export type Category = '生活随笔' | '设计思考' | '技术手记' | '读书笔记'
export type PostVisibility = 'public' | 'private'
export type Post = {
  id: string
  title: string
  excerpt: string
  content: string
  category: Category
  date: string
  image: string
  coverOriginal?: string
  coverCrop?: CoverCrop
  published: boolean
  visibility?: PostVisibility
  revision?: number
}

export function isPublicPost(post: Post): boolean {
  return post.published && (post.visibility === undefined || post.visibility === 'public')
}

export const categories: Category[] = ['生活随笔', '设计思考', '技术手记', '读书笔记']
export const STORAGE_KEY = 'ripple.posts.v1'

export const initialPosts: Post[] = [
  {
    id: 'the-art-of-slowing-down',
    title: '慢下来，才能听见生活的回声',
    excerpt:
      '在一个不断催促我们向前的世界里，也许最勇敢的事，是允许自己停下来。去散步，去发呆，去看一棵树。',
    category: '生活随笔',
    date: '2026-10-12',
    image: '/images/forest.jpg',
    published: true,
    content: `有时候，我们需要的不是一个新的目标，而是一段没有目的地的散步。

周末的清晨，我把手机留在家里，沿着熟悉的小路走进了树林。没有播客，没有消息，只有鞋底踩过落叶的声音。

## 把时间还给自己

一直以来，我都习惯把日程填满。读书要做笔记，散步要计算步数，连休息都要变成一种高效的恢复。

可那天，我只是在走路。阳光从树叶的缝隙落下来，风经过的时候，地上的光斑也跟着摇晃。我忽然发现，有些美好的东西，只有慢下来才能看见。

> 生活不是一场需要赶路的比赛，而是一条值得停下来看的河。

## 一些微小的练习

- 早上醒来，先看一会儿窗外的天空。
- 给自己泡一杯茶，等它慢慢变凉。
- 读几页书，不着急读完。
- 偶尔走一条远一点的路。

这些事不会立刻改变什么。但当它们慢慢累积，你会发现，日子有了不一样的质地。

## 留一点空白

我开始试着在日程里留出空白。那段时间不用来补上未完成的工作，也没有特别的安排。

有时候写几句话，有时候什么也不做。思绪像水面的涟漪，向外扩散，然后慢慢平静。

也许，生活的回声一直都在。我们只是需要安静一点。`,
  },
  {
    id: 'design-that-breathes',
    title: '好的设计，应该有呼吸感',
    excerpt: '留白不是空无一物，而是给内容、给目光、给思考，留出自由生长的空间。',
    category: '设计思考',
    date: '2026-10-08',
    image: '/images/mist.jpg',
    published: true,
    content: `我一直在想，为什么有些界面让人愿意多停留一会儿。

不是因为它拥有更多功能，也不是因为它用了多么醒目的颜色。它只是恰到好处地，把该留下的东西留了下来。

## 留白也是一种语言

一张留有空白的纸，会让你想在上面写点什么。一个有呼吸感的界面也是如此：它邀请你参与，而不是把所有信息一起推到眼前。

> 简单，是对复杂的深刻理解之后，做出的温柔选择。

## 从一件小事开始

试着移除一个多余的边框，让一段文字的行高增加一点，给按钮一个自然的反馈。微小的调整，往往比大刀阔斧更能改变感受。

设计的终点，也许是让人忘记设计的存在，只记得使用它的时候，心里那一点轻松。`,
  },
  {
    id: 'a-place-for-words',
    title: '给文字，一个安静的地方',
    excerpt: '最近重新读了《瓦尔登湖》。有些书，适合在不同的人生阶段，一次又一次地重逢。',
    category: '读书笔记',
    date: '2026-10-03',
    image: '/images/light.jpg',
    published: true,
    content: `重读一本书，就像回到一个熟悉的地方。房间还是那个房间，但窗外的季节变了，你也变了。

## 重新读《瓦尔登湖》

第一次读的时候，我记住的是湖畔的小木屋。这一次，我更在意那些关于日常的描写：一顿简单的饭，一次独处，一个平静的早晨。

> 我步入丛林，因为我希望生活得有意义。

不必真的搬到湖边。给生活留一个安静的角落，给文字留一小块地方，也是在靠近我们想要的生活。

合上书的时候，天色已经暗了。我没有立刻开灯，就这样看了一会儿窗外。`,
  },
  {
    id: 'building-ripples',
    title: '用代码，造一小片水面',
    excerpt: '从一个简单的正弦波开始，聊聊 WebGL、水波与那些让网页有温度的小细节。',
    category: '技术手记',
    date: '2026-09-26',
    image: '',
    published: true,
    content: `好的交互像水。你触碰它，它给你一个轻轻的回应，然后回到平静。

## 从一个波开始

水波可以从最简单的数学模型开始：

\`\`\`javascript
const distance = Math.hypot(x - originX, y - originY)
const wave = Math.sin(distance * frequency - time * speed)
const height = wave * Math.exp(-distance * decay)
\`\`\`

把多个波叠加，再用高度的变化计算光线的反射，一小片水面就出现了。

## 性能也是体验

- 用 requestAnimationFrame 对齐浏览器的刷新。
- 页面不可见时暂停绘制。
- 根据设备控制分辨率。
- 为偏好减少动态效果的访客提供静态画面。

漂亮的效果，应该轻轻地发生。`,
  },
  {
    id: 'mountains-and-silence',
    title: '山野里，没有未读消息',
    excerpt: '一次临时起意的出走，一段没有信号的山路。远离屏幕后，世界反而变得更清晰了。',
    category: '生活随笔',
    date: '2026-09-18',
    image: '/images/mountain.jpg',
    published: true,
    content: `信号消失的时候，导航还剩一段灰色的路。

我们沿着山脊慢慢往前走。山风带着草木的气味，远处的云在山谷里投下很大的影子。

## 离线的一天

没有人问几点，没有人查看消息。我们在一块平坦的石头旁坐下，分享了背包里最后两个橘子。

那是很普通的一天。但很久之后，我还是记得那个橘子的味道。

有些记忆，不需要照片来提醒。`,
  },
  {
    id: 'small-digital-garden',
    title: '在互联网上，种一座小花园',
    excerpt:
      '博客不必是一座完工的建筑。它可以是一座一直在生长的花园，有新的枝叶，也有未完成的想法。',
    category: '设计思考',
    date: '2026-09-10',
    image: '',
    published: true,
    content: `我想要一个属于自己的小角落。不需要追逐热点，不必统计每一篇文章的阅读量。

## 慢慢生长

写作就像种东西。把一个想法埋进土里，浇一点水，隔些日子再来看它。不是每个想法都会开花，但每一次记录都有意义。

这个博客，就是这样一座花园。

欢迎你来坐坐。`,
  },
]

export function loadPosts(): Post[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return initialPosts
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return initialPosts
    return parsed.filter(
      (p): p is Post =>
        p &&
        typeof p.id === 'string' &&
        typeof p.title === 'string' &&
        typeof p.content === 'string' &&
        typeof p.excerpt === 'string' &&
        typeof p.date === 'string' &&
        typeof p.image === 'string' &&
        typeof p.published === 'boolean' &&
        categories.includes(p.category),
    )
  } catch {
    return initialPosts
  }
}

export function readMinutes(text: string) {
  return Math.max(1, Math.ceil(text.replace(/[#*`>\[\]\n-]/g, '').length / 350))
}

export function dateLabel(date: string) {
  return new Date(`${date}T12:00:00`)
    .toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    .replaceAll('/', '.')
}

export function localDate() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
