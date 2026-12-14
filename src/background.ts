/**
 * 点工具栏图标时把主界面作为独立标签页打开。
 *
 * 不走侧边栏（`side_panel`）：主界面需要横向空间（两栏 + 中间一列），挤在窄面板里很难用。
 *
 * **以窗口为单位**：主界面左栏列的是「这个窗口」的标签页 → 点哪个窗口的图标，界面就出现在哪个窗口。
 * 曾经是全局只留一个实例、找到后 `windows.update` 把焦点拽过去，于是在窗口 B 点图标会跳回窗口 A
 *（等于把用户从他正要操作的那一窗拽走）→ 检索时带上 `windowId` 就解决了，同窗连点也不会堆出第二个。
 *
 * **紧跟在当前标签页之后**：`tabs.create` 的 `index` 是「插入后」的位置，所以传 `当前 index + 1`。
 * 省略它就会追加到标签栏末尾——而用户是从手上这一枚标签点出去的，界面理应就在旁边。
 */
const APP_PAGE = 'pages/app.html'

async function openAppPage(windowId?: number, afterIndex?: number): Promise<void> {
  const url = chrome.runtime.getURL(APP_PAGE)
  const query: chrome.tabs.QueryInfo = {url}
  if (windowId !== undefined) {
    query.windowId = windowId
  }
  const [existing] = await chrome.tabs.query(query)

  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, {active: true})
    if (existing.windowId !== undefined) {
      await chrome.windows.update(existing.windowId, {focused: true})
    }
    return
  }

  const create: chrome.tabs.CreateProperties = {url}
  if (windowId !== undefined) {
    create.windowId = windowId
  }
  if (afterIndex !== undefined) {
    // 越界（当前标签页恰好在最末）时 Chrome 会钳到末尾，与省略 index 等价。
    create.index = afterIndex + 1
  }
  await chrome.tabs.create(create)
}

// 必须在顶层注册：MV3 的 service worker 随时会被回收，监听器注册晚了会吞掉点击。
chrome.action.onClicked.addListener((tab) => {
  openAppPage(tab?.windowId, tab?.index).catch((error: unknown) => {
    console.error('[tabfurl] 无法打开主界面', error)
  })
})

// 用图标渐变下沿的紫色（见 tools/generate-icons.mjs）。
const BADGE_COLOR = '#7c3aed'
// 一窗只跑一次刷新；刷新期间又收到事件，就再读一次最新结果。不缓存计数。
const badgeRefreshes = new Map<number, boolean>()

async function refreshWindowBadge(windowId: number): Promise<void> {
  const refreshing = badgeRefreshes.has(windowId)
  badgeRefreshes.set(windowId, true)
  if (refreshing) return

  while (badgeRefreshes.get(windowId)) {
    badgeRefreshes.set(windowId, false)
    try {
      const {tabs, focused, type} = await chrome.windows.get(windowId, {populate: true})
      if (type !== 'normal' || !tabs) continue
      const tabId = tabs.find((tab) => tab.active)?.id
      if (tabId === undefined) continue
      const text = String(tabs.length)
      // 新标签页还没有专属角标，先继承前台窗口最近一次写入的数字，不闪成空白。
      const updates = [chrome.action.setBadgeText({tabId, text})]
      if (focused) updates.push(chrome.action.setBadgeText({text}))
      await Promise.all(updates)
    } catch (error) {
      // 快速关闭窗口或标签页时，查询或写角标的目标可能已经不存在。
      console.debug('[tabfurl] 无法更新标签页数量角标', error)
    }
  }
  badgeRefreshes.delete(windowId)
}

async function initializeBadges(): Promise<void> {
  try {
    const [windows] = await Promise.all([
      chrome.windows.getAll({windowTypes: ['normal']}),
      chrome.action.setBadgeBackgroundColor({color: BADGE_COLOR})
    ])
    for (const {id} of windows) {
      if (id !== undefined) void refreshWindowBadge(id)
    }
  } catch (error) {
    console.error('[tabfurl] 无法初始化标签页数量角标', error)
  }
}

chrome.runtime.onInstalled.addListener(initializeBadges)
chrome.runtime.onStartup.addListener(initializeBadges)
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void refreshWindowBadge(windowId)
})
chrome.tabs.onCreated.addListener(({windowId}) => void refreshWindowBadge(windowId))
chrome.tabs.onRemoved.addListener((_tabId, {windowId, isWindowClosing}) => {
  if (!isWindowClosing) void refreshWindowBadge(windowId)
})
chrome.tabs.onActivated.addListener(({windowId}) => void refreshWindowBadge(windowId))
chrome.tabs.onDetached.addListener((_tabId, {oldWindowId}) => void refreshWindowBadge(oldWindowId))
chrome.tabs.onAttached.addListener((_tabId, {newWindowId}) => void refreshWindowBadge(newWindowId))
chrome.tabs.onReplaced.addListener(async (tabId) => {
  try {
    const {windowId} = await chrome.tabs.get(tabId)
    void refreshWindowBadge(windowId)
  } catch (error) {
    console.debug('[tabfurl] 无法读取替换后的标签页', error)
  }
})
