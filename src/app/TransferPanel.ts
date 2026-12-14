import {clampInsertIndex, createBookmark, getChildren, getNodePath, removeSubTree} from '../shared/bookmarks'
import {
  countSnapshotTabs,
  planWindowChildren,
  selectTabs,
  snapshotCurrentWindow,
  writeChildren,
  type WindowChild
} from '../shared/capture'
import {discardCommittedTabs, openExtensionsPage, restoreFolder} from '../shared/restore'
import {loadSettings} from '../shared/settings'
import type {RestoreOptions, TabSnapshot, WindowSnapshot} from '../shared/types'
import {
  createPanelElement,
  appendDeleteAction,
  showRowMenu,
  errorText,
  markEndDrop,
  q,
  setStatus,
  spotIn,
  type AppEvents,
  type ArchiveDrop,
  type DragPayload,
  type Panel
} from './dom'
import {createArchivePane, type ArchivePane} from './ArchivePane'
import {planPickedMove} from './archivePick'
import {OPEN_MANAGER_ICON, REFRESH_ICON, plusIcon} from './icons'
import {createPickSet} from './pickSet'
import {
  childrenFor,
  moveIndexFor,
  payloadFromDataset,
  payloadNodeId,
  pickWindowChildren,
  windowTabsFor,
  type WindowDrop
} from './windowDrag'
import {
  parseCloseKey,
  pendingCloseKey,
  tabRowMarkup,
  groupRowMarkup,
  groupPickKey,
  tabPickKey,
  countLabel,
  windowSignatureOf,
  type CloseTarget
} from './windowMarkup'

/**
 * 内建拖拽载荷的类型名。
 *
 * 用它而不是 `text/plain` 是为了区分「本项目内部的拖动」与「从网页拖来的链接」：
 * 后者只带 `text/uri-list`，处理方式不同（按网址存成书签，而不是按键找书签）。
 */
const DRAG_TYPE = 'application/x-tabfurl'

type RestoreKind = 'newWindow' | 'currentWindow'

/**
 * 左栏看什么：当前窗口的标签，还是另一个收藏夹。
 *
 * 两档互斥、又没有「一次点两个」的说法，所以界面上是一枚分段控件而不是两个按钮。
 */
type Mode = 'window' | 'archive'

/**
 * 收藏文件夹 chip 栏的挂载点 id。
 *
 * `App` 用它把 chip 栏放进右栏表头**下面那一行**，而 `TransferPanel` 只管留出这个位置——
 * 这样两个界面模块仍然互不 import（面板不知道挂进来的会是什么）。
 *
 * 位置必须在 `TEMPLATE` **之前**：模板字面量在求值时就会读它。
 */
export const FAVORITE_HOST_ID = 'favorite-host'

/**
 * 左栏那枚两档控件的挂载点 id。
 *
 * `App` 用它把**左栏**的 chip 栏放进左栏表头（与右栏那条是同一份数据的两块视图）。
 * 与 `FAVORITE_HOST_ID` 同理：面板只留位置，两个界面模块仍然互不 import。
 */
export const LEFT_FAVORITE_HOST_ID = 'left-favorite-host'

/**
 * 一个收藏夹栏的标记——**不含表头**（表头两栏不一样：右栏是标题 + chip 栏，左栏是两档控件）。
 *
 * 右栏本来就是这一套，F7 之后**左栏也能切成收藏夹**，所以它必须能被生成两份，而不是复制一遍 HTML。
 * 两栏的 `id` 用前缀区分（`archive` / `left-archive`）：两个 `ArchivePane` 住在同一份 DOM 里，
 * 而 `ArchivePane` 是按 id 找元素的——id 重了就会各自找到对方的东西，而且那种错很安静
 * （一边点选、另一边跟着变）。
 *
 * 必须定义在 `TEMPLATE` **之前**：模板字面量在求值时就会调用它。
 */
function archiveColumnMarkup(prefix: string): string {
  return `
      <div class="row row--compact" id="${prefix}-all-host"></div>
      <div class="box" data-drop-pane="archive">
        <!--
          当前位置与导航按钮都在**列表框里面**的顶部，而且粘住不滚走：
          它们与列表是同一份内容的两个视角（「我在哪」与「这里有什么」），
          摆在一起才不用在两个区域之间来回对；粘住是因为列表可以很长，
          滚到一半时退路不该消失。

          退路就是面包屑本身，所以旁边不再单放一个「上一层」按钮：一样东西两个入口，
          总有一个会先被人遗忘。按钮组推到最右，它们与「往哪走」无关。
        -->
        <div class="box__top">
          <div class="box__bar">
            <nav class="path" id="${prefix}-path" aria-label="当前所在的收藏夹位置"></nav>
            <div class="row row--compact">
              <!--
                「取消选中」在**全部展开左边**，而且只在真的选中了东西时才露面
                （没有时用 is-slot-hidden 藏起来而不是 display: none——一出现就把右边四个
                按钮整体往右顶，看着像整排跳了一下）。
              -->
              <button type="button" class="btn btn--ghost btn--sm is-slot-hidden"
                      id="${prefix}-clear-pick-btn" title="取消选中的条目（也可以点空白处）">取消选中</button>
              <button type="button" class="btn btn--ghost btn--sm" id="${prefix}-expand-all-btn">全部展开</button>
              <button type="button" class="btn btn--ghost btn--sm" id="${prefix}-new-folder-btn">＋ 新建文件夹</button>
              <button type="button" class="btn btn--ghost btn--sm" id="${prefix}-new-separator-btn"
                      title="在当前位置插一条分隔线（竖线，给横向排列的书签栏用）">＋ 分隔线</button>
              <button type="button" class="btn btn--ghost btn--sm" id="${prefix}-new-gap-btn"
                      title="在当前位置插一条间隔（横线，给竖向排列的列表用）">＋ 间隔</button>
              <!-- 它挂在面包屑那一行的右端（在刷新按钮左边），见 makeRefreshButton 附近。 -->
              <button type="button" class="btn btn--ghost btn--icon" id="${prefix}-open-root-btn"
                      title="在浏览器自带的书签管理器里打开这一层"
                      aria-label="在浏览器自带的书签管理器里打开这一层">${OPEN_MANAGER_ICON}</button>
            </div>
          </div>
          <!-- 在书签树根上时写入入口会是灰的，用一句话说明为何以及怎么退出去。 -->
          <p class="box__note" id="${prefix}-note" hidden></p>
        </div>
        <!--
          先放几块骨架：数据是异步读来的（设置 + 标签 + 书签树三处），在它们回来之前列表是空的，
          而「空列表」与「真的没有内容」长得一模一样——用户看到的是「先空一下、内容再蹦出来」。
          骨架把这一段变成「正在读」（尺寸见 app.css 的 .skeleton）。
        -->
        <ul class="list list--archive is-picking" id="${prefix}-list">
          <li class="skeleton" aria-hidden="true"></li>
          <li class="skeleton" aria-hidden="true"></li>
          <li class="skeleton" aria-hidden="true"></li>
          <li class="skeleton" aria-hidden="true"></li>
        </ul>
      </div>
  `
}

const TEMPLATE = `
  <div class="split" id="split">
    <section class="col" id="left-col">
      <header class="col__head">
        <!--
          左栏看什么，是**两档**而不是两个按钮：这两个东西互斥、又没有「一次点两个」的说法，
          所以做成一枚分段控件（同一件事的两种取值），而不是两条命令。

          位置就在这一栏表头、顶掉原来那个标题：它改的就是这一栏装什么，
          摆在别处都要用户先建立一次「这点的是左边」的心智映射；
          而右栏同一个位置放的是 chip 栏，于是两栏表头从此对称——
          左边是「这一栏看什么」，右边是「这一栏从哪开始」。

          **不新增一行高度**：这个位置本来就空着一大片（理由见 docs/design.md 七）。
        -->
        <div class="modes" role="group" aria-label="左栏显示什么">
          <button type="button" class="mode is-active" data-mode="window" aria-pressed="true">当前窗口</button>
          <button type="button" class="mode" data-mode="archive" aria-pressed="false">收藏夹</button>
        </div>
        <!--
          胸章**只有一个，而且在两档控件外面**：它说的是「左栏现在有几条」
          （窗口档是标签数，收藏夹档是那个文件夹里的条目数），而那是**同一件事的数**——
          两个档各背一枚时，两枚里总有一枚在说另一个档的事，而且看上去就像两个计数器并排。
          它由面板按当前这一档写（两个数分属两个模块，只有面板同时认得）。
        -->
        <span class="badge" id="left-count">0</span>
        <!--
          左栏的 chip 栏只在这一栏看着收藏夹时出现（看窗口时它没地方可跳）。
          与右栏那条是**同一份数据的两块视图**：在任一栏加/删/排序，两条一起变；
          点某一栏的 chip 只跳那一栏。理由见 docs/design.md 七。
        -->
        <div class="favs-host" id="${LEFT_FAVORITE_HOST_ID}" hidden></div>
      </header>
      <div class="left-view" id="window-view">
        <div class="row row--compact" id="window-all-host">
          <!--
            「取消选中」只在真选中了标签时露面；没有时用 is-slot-hidden 藏起来而不是
            display: none——一出现就把右边那枚刷新按钮往左顶。
          -->
          <button type="button" class="btn btn--ghost btn--sm is-slot-hidden"
                  id="window-clear-pick-btn" title="取消选中的标签页与分组（也可以点空白处）">取消选中</button>
        </div>
        <div class="box" data-drop-pane="window">
          <!--
            先放几块骨架：数据是异步读来的（设置 + 标签 + 书签树三处），在它们回来之前列表是空的，
            而「空列表」与「真的没有标签」长得一模一样——用户看到的是「先空一下、内容再蹦出来」。
            骨架把这一段变成「正在读」（尺寸见 app.css 的 .skeleton）。
          -->
          <ul class="list is-picking" id="window-list">
            <li class="skeleton" aria-hidden="true"></li>
            <li class="skeleton" aria-hidden="true"></li>
            <li class="skeleton" aria-hidden="true"></li>
          </ul>
        </div>
      </div>
      <!-- 左栏的收藏夹视图：右栏那一整套的第二个实例（模板同一份，id 前缀不同）。 -->
      <div class="left-view" id="left-archive-view" hidden>
${archiveColumnMarkup('left-archive')}
      </div>
    </section>

    <div class="mid" id="mid">
      <button type="button" class="btn btn--primary btn--move" id="save-btn" disabled>
        <span class="move__arrow">→</span>
        <span id="save-label">存过去</span>
      </button>
      <button type="button" class="btn btn--move" id="open-btn" disabled
              title="在当前窗口打开选中的内容">
        <span class="move__arrow">←</span>
        <span id="open-label">打开</span>
      </button>
      <button type="button" class="btn btn--move" id="open-window-btn" disabled
              title="在新窗口打开选中的内容">
        ${plusIcon('move__icon')}
        <span id="open-window-label">新窗口</span>
      </button>
      <!--
        「打开不建分组」作用于上面两个打开按钮（不建标签分组）。
        它是一个**修饰**而不是一个入口：分成两个按钮就会出现「哪两个是同一件事」的疑问，
        而它本来就可以用在当前窗口与新窗口两种情况上。
        文案带上「打开」是因为它与上面那个「存过去」无关——只写「不建分组」会被读成也管保存。
      -->
      <label class="check" id="no-group-host">
        <input type="checkbox" id="no-group-check" />
        <span>打开不建分组</span>
      </label>
      <!--
        撤销按钮**始终占位**（没有可撤销的东西时用 visibility 藏起来，而不是 display: none）：
        一出现就把上面三个按钮顶上去，看着像界面跳了一下。
      -->
      <button type="button" class="btn btn--ghost btn--sm" id="undo-btn" disabled>撤销上次保存</button>
    </div>

    <section class="col" id="right-col">
      <header class="col__head">
        <h2 class="col__title">收藏夹 <span class="badge" id="archive-count">0</span></h2>
        <!--
          收藏文件夹的 chip 栏由 App 挂进这个位置（见导出常量 FAVORITE_HOST_ID）：
          面板只提供位置，不知道该挂什么——它要是自己 import 那个模块，两个界面模块就栓到一起了。

          它跟在标题**右边**（不是另起一行）：标题只是两个字加一枚胸章，而右边那一大片
          本来就空着。放同一行之后省下一行的高度，chip 多的时候也还有地方换行
          （flex-wrap，见 app.css 的 .col__head）。
        -->
        <div class="favs-host" id="${FAVORITE_HOST_ID}"></div>
      </header>
${archiveColumnMarkup('archive')}
    </section>
  </div>

  <!--
    状态行**始终占一行高**（见 .status-bar）：不然一次操作后它忽然多出一行文字，
    就会把上面那两栏的高度抽走一点，中间那几个按钮跟着跳一下。
  -->
  <div class="row status-bar">
    <span class="status" id="status" hidden></span>
    <!--
      「管理扩展程序」钉在这一行的**右端**（状态行是页面最后一行 → 也就是整页的右下角）。
      它说的是这个扩展自己（重新加载、看权限、看报错），与任何一栏都无关，所以不放进两栏的表头；
      而两栏的表头都已经被别的东西占满了。
    -->
    <button type="button" class="btn btn--sm" id="extensions-btn"
            title="在浏览器里打开扩展程序页面（chrome://extensions）">管理扩展程序</button>
  </div>
`

/**
 * 保存 / 打开两栏视图。
 *
 * 两栏装的是**同一个东西的两侧**：左边是活会话（当前窗口，标签还住在浏览器里），
 * 右边是已落盘的（收藏夹里的文件夹与散装书签）。两者同形——都是有序的「分组 | 标签」序列——所以：
 *
 * - 「存过去」与「打开」会把左栏或右栏**当前选中**的内容整体送过去；
 * - 拖拽是同一件事的**精确版**：拖一条标签就只存这一条，落在哪个文件夹行上就进哪个文件夹；
 *   拖一行**选中的**标签就是整批（载荷 `{kind: 'tabs'}`，见 `windowDragIdsOf`）；
 * - 没有会话层：每次保存都是往当前展示的那一层里**追加**，不做去重，同名文件夹也不合并。
 */
export interface TransferPanel extends Panel {
  /** 跳到某一层。右栏的 chip 栏用它——导航归面板，外部只发意图。 */
  navigateTo(folderId: string): Promise<void>
  /** 跳到左栏那一层（左栏的 chip 栏用它）。必要时会先把左栏切到收藏夹档。 */
  navigateToLeft(folderId: string): Promise<void>
  /** 右栏正站在哪一层（空串表示还没落到任何一层）。 */
  currentFolderId(): string
  /** 左栏正站在哪一层（只有收藏夹档下才有值）。 */
  leftFolderId(): string
}
export function createTransferPanel(events: AppEvents): TransferPanel {
  const element = createPanelElement('transfer')
  element.innerHTML = TEMPLATE

  const status = q<HTMLSpanElement>(element, '#status')
  const split = q<HTMLElement>(element, '#split')
  const mid = q<HTMLElement>(element, '#mid')
  const windowView = q<HTMLElement>(element, '#window-view')
  const leftArchiveView = q<HTMLElement>(element, '#left-archive-view')
  const leftCol = q<HTMLElement>(element, '#left-col')
  const rightCol = q<HTMLElement>(element, '#right-col')
  const leftFavoritesHost = q<HTMLElement>(element, `#${LEFT_FAVORITE_HOST_ID}`)

  /**
   * 共享的忙标记。
   *
   * 两栏各有一个收藏夹实例（左栏现在也能切成收藏夹），但「正在写入」是全局的一件事：
   * 保存到一半不该能删书签。所以**不各记一份**，而是两栏读写同一个对象。
   */
  const flags = {busy: false}

  /**
   * 收藏的文件夹（书签树 id，按用户排的顺序）。
   *
   * 它们只是**快捷方式**，不是边界：右栏可以在书签树里任意导航（包括走到收藏**上面**的层），
   * 写入跟的一直是当前展示的那一层。顺序有意义——第一个可用的是打开界面时的落点。
   */
  let favoriteFolderIds: string[] = []

  /** 撤销目标：最近一次写入新建的 id。**只存在内存里**，关掉界面就失效。 */
  let lastWrite: {folderIds: string[]; bookmarkIds: string[]} | undefined

  /**
   * 两栏的收藏夹实例。
   *
   * 右栏一直有；左栏那个在「当前窗口」档下藏着（`display: none`），切过去才读数据。
   * 元素靠 **id 前缀**分开（`archive` / `left-archive`）——两个实例住在同一份 DOM 里，
   * id 重了就会各自找到对方的东西。
   */
  const paneDeps = {
    events,
    flags,
    status,
    rememberWrite: (result: {folderIds: string[]; bookmarkIds: string[]}) => {
      lastWrite = {folderIds: result.folderIds, bookmarkIds: result.bookmarkIds}
    },
    favoriteIds: () => favoriteFolderIds,
    // 换层或选择变了时重算中间那一列（存过去的提示、「打开 / 移动 (N)」）。
    onStateChanged: () => updateButtons()
  }
  const archive: ArchivePane = createArchivePane({...paneDeps, root: rightCol, idPrefix: 'archive'})
  const leftArchive: ArchivePane = createArchivePane({
    ...paneDeps,
    // 根用**整栏**而不是那个视图：面包屑与那几个按钮在视图里，而**表头里的东西**（chip 栏所在的那一行）
    // 不在——左栏那个实例需要整栏才能把自己的部分找全。id 都带前缀，所以在整栏范围内查也不会串到右栏去。
    root: leftCol,
    idPrefix: 'left-archive'
  })

  const windowList = q<HTMLUListElement>(element, '#window-list')
  const leftCount = q<HTMLSpanElement>(element, '#left-count')
  const saveButton = q<HTMLButtonElement>(element, '#save-btn')
  const saveLabel = q<HTMLSpanElement>(element, '#save-label')
  const openButton = q<HTMLButtonElement>(element, '#open-btn')
  const openLabel = q<HTMLSpanElement>(element, '#open-label')
  const openWindowButton = q<HTMLButtonElement>(element, '#open-window-btn')
  const openWindowLabel = q<HTMLSpanElement>(element, '#open-window-label')
  const undoButton = q<HTMLButtonElement>(element, '#undo-btn')
  const noGroupCheck = q<HTMLInputElement>(element, '#no-group-check')
  const windowClearPickButton = q<HTMLButtonElement>(element, '#window-clear-pick-btn')

  /**
   * 三块列表的刷新按钮。
   *
   * 它们都挂在每一栏顶部那一行的右端（左栏挂在 `#window-all-host`、两个收藏夹栏挂在各自
   * 的 `-all-host`），两栏位置对称。靠 `margin-left: auto` 贴右，所以左边那枚
   * 「取消选中」出现 / 消失都不会把它顶走。
   *
   * 两者都**不置灰**（哪怕 `busy`）：这是手动退路，正因为「界面看着不对」才点它。
   * 两者走的是**同一条** `refresh()`：右栏不为「只重读书签树」另写一条路径，
   * 多一条路径就多一处会分叉的地方。
   */
  function makeRefreshButton(id: string, label: string): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.id = id
    button.className = 'btn btn--ghost btn--icon'
    button.title = label
    button.setAttribute('aria-label', label)
    button.innerHTML = REFRESH_ICON
    button.addEventListener('click', async () => {
      await refresh()
      setStatus(status, '已刷新。', 'ok')
    })
    return button
  }


  // 刷新按钮靠贴右把自己推到行尾；左栏那行的左端是「取消选中」，两者互不挤动。
  //
  // 收藏夹栏那两个按钮包在**同一个组**里：两个 `margin-left: auto` 会把剩余空间**平分**，
  // 两个按钮就各自被推到左边一截、中间留一大块空白（实测相距 216px）。
  // 包成一组之后只有最外层那个 `auto` 生效，两个按钮就紧挨着靠在行尾。
  // 顺序也是刻意的：管理器在左、刷新在右（刷新是「重新看一眼」，放最外面最顺手）。
  //
  // 收藏夹栏那两枚都不是面板的：管理器按钮归收藏夹实例，所以这里只往它留出的位置里放东西。
  q<HTMLDivElement>(element, '#window-all-host').append(
    makeRefreshButton('window-refresh-btn', '重新读取当前窗口的标签页')
  )
  // 右栏那一组（管理器 + 刷新）。左栏的收藏夹档也照摆一组，两栏位置对称——
  // 左栏那个实例用的是它自己的管理器按钮，刷新按钮也各有一个（它俩读的是各栏那一层）。
  for (const [pane, prefix, label] of [
    [archive, 'archive', '重新读取书签树'],
    [leftArchive, 'left', '重新读取左栏这一层']
  ] as const) {
    const actions = document.createElement('div')
    actions.className = 'row row--compact row--push-end'
    actions.append(pane.openRootButton, makeRefreshButton(`${prefix}-refresh-btn`, label))
    pane.actionsHost.append(actions)
  }

  /**
   * 「扩展程序」：一个打开浏览器扩展程序页面的快捷方式（改装完扩展要重新加载时就点它）。
   * 落点由 `chrome.runtime.id` 决定，源码里没有写死的 id（见 `extensionsPageUrl`）。
   * 成功不写状态行——Chrome 会切到那个标签页，写在这儿的字用户根本看不到。
   */
  q<HTMLButtonElement>(element, '#extensions-btn').addEventListener('click', async () => {
    try {
      await openExtensionsPage()
    } catch (error) {
      // 这里的错误文案是写给用户看的（含地址），不是 API 的原文，所以直接展示。
      setStatus(status, errorText(error), 'error')
    }
  })

  /** 上一次采到的窗口快照（**完整**的一份：`planWindowChildren` 的输入）。 */
  let windowSnapshot: WindowSnapshot | undefined
  /** 界面上那一份子级（保留所有有 URL 的标签，包括浏览器内部页面）。 */
  let windowChildren: WindowChild[] = []
  /**
   * 窗口里**真实**的标签数——加上暂时没有 URL、因此尚未进入快照的标签。
   * 拖拽要用它：`tabs.move` 的 index 是「移动之后」的位置，末尾那一格是「真实总数 - 1」。
   */
  let windowTotalTabs = 0
  /**
   * 左栏的**行索引**：行键 → 父行键（分组行自己没有父），以及当前有哪些行键。
   *
   * 行键就是 DOM 上的 `data-pick-line`（`t<tabId>` / `g<groupId>`），于是「哪一行被选中」
   * 与「界面上哪一行亮着」用同一串东西，不必再做一次映射。
   * 父链让分组与收藏夹里的文件夹完全同构：选中分组 = 选中整棵子树，而组内标签**不必**再各记一条。
   */
  let windowRowParents = new Map<string, string>()
  let windowRowKeys = new Set<string>()

  /** 采到快照之后一次性记好账：渲染用的一份、拖拽用的真实总数、行索引。 */
  function applySnapshot(snapshot: WindowSnapshot): void {
    windowSnapshot = snapshot
    windowChildren = planWindowChildren(snapshot)
    windowTotalTabs = countSnapshotTabs(snapshot) + snapshot.skipped

    windowRowParents = new Map()
    windowRowKeys = new Set()
    windowChildren.forEach((child, index) => {
      if (child.kind === 'tab') {
        windowRowKeys.add(tabPickKey(child.tab.tabId))
        return
      }
      const groupKey = groupPickKey(child, index)
      windowRowKeys.add(groupKey)
      for (const tab of child.tabs) {
        const key = tabPickKey(tab.tabId)
        windowRowKeys.add(key)
        windowRowParents.set(key, groupKey)
      }
    })
  }

  /**
   * 左栏上一次渲染用的签名。
   *
   * 初次为 `undefined`（还没渲染过，列表里是骨架），所以第一次一定会建 DOM。
   */
  let windowSignature: string | undefined
  /**
   * 左栏的多选状态。
   *
   * **与两个收藏夹栏是同一个实现**（`pickSet.ts`）：选中集、归约、三种手势只有一份。
   * 本栏只交代两件数据：父链（组内标签 → 分组行）与 Shift 范围怎么取（这一列可见行）。
   * 第三件 `selectable` 这里不需要——窗口里的每一行都能存。
   *
   * 保存侧默认一个都不选（用户要的是「挑几条去存」，而不是「先整窗收起来再排除几条」），
   * 所以记的是选中集，不是排除集。
   */
  const picks = createPickSet({
    parentOf: (key) => windowRowParents.get(key),
    rangeTo: windowRangeTo
  })
  /**
   * 左栏里正在等第二次确认的关闭目标。
   *
   * 与右栏的 `pendingDeleteId` 分开一个变量：两边长得像，但一个是书签 id、一个是
   * tabId / 分组下标，合成一个变量只会让两处的判断互相干扰。
   */
  let pendingClose: CloseTarget | undefined
  /** 正在拖的是什么；`dragover` 靠它决定收不收。 */
  let dragging: DragPayload | undefined
  /**
   * 这一次拖动**从哪一栏**开始（只有内部拖动有值）。
   *
   * 两栏都有收藏夹条目，而载荷里只有 id —— 光看 id 分不出它来自哪一边
   * （两栏停在同一层时，两边认得的是同一批 id，那就真的有歧义了）。
   * 所以起点在 `dragstart` 时记一次。
   */
  let draggingPane: ArchivePane | undefined

  /**
   * 左栏看什么。
   *
   * **不落盘**：与展开状态同理，它是一次浏览过程中的视图状态，不是偏好——
   * 打开界面永远是「窗口 ⇄ 收藏夹」那副样子。
   */
  let mode: Mode = 'window'

  /**
   * 切换左栏这一档。
   *
   * 两侧的收藏夹数据都**只在自己可见时才读**：窗口档下左栏那个实例是 `display: none`，
   * 读了也白读（还要多一次 `getSubTree`）。所以第一次切过去时才 `reload()`。
   */
  async function setMode(next: Mode): Promise<void> {
    if (mode === next) return
    mode = next
    applyMode()
    // 两侧的收藏夹数据都**只在自己可见时才读**：窗口档下左栏那个实例是 `display: none`，
    // 读了也白读（还要多一次 `getSubTree`）。所以第一次切过去时才 `reload()`。
    if (next === 'archive') await leftArchive.reload()
  }

  /**
   * 让界面反映 `mode`：换左栏那一块、收起中间那一列、给出两档的选中态。
   *
   * 中间那一列**整列收起**，而不是把里面的按钮逐个藏起来：
   * 两栏都是收藏夹时，窗口语义的五个控件（存过去 / 打开 / 新窗口 / 不建分组 / 撤销）
   * 一个都不成立。这一档完全靠拖拽，所以列里也没有别的东西可放——空的列就该真的没有。
   *
   * 末尾要调一次 `updateButtons()`：那枚共用的胸章跟着这一档走。
   */
  function applyMode(): void {
    const isArchive = mode === 'archive'
    if (isArchive) clearWindowPick()
    windowView.hidden = isArchive
    leftArchiveView.hidden = !isArchive
    // 左栏的 chip 栏只在看着收藏夹时露面（看窗口时它没地方可跳）。
    leftFavoritesHost.hidden = !isArchive
    for (const button of element.querySelectorAll<HTMLButtonElement>('.mode')) {
      const active = button.dataset.mode === mode
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    mid.hidden = isArchive
    // 轨道同时从三条收到两条：不收的话中间那个空轨道还会吃掉一格 `gap`。
    split.classList.toggle('split--archive', isArchive)
    // 窗口档的收藏夹栏只负责「打开」→ 只能点选会被打开的行；
    // 两栏都是收藏夹时是搬东西 → 任意层级的行都能点选（整棵子树可以拖）。
    const scope = isArchive ? 'all' : 'open'
    archive.setPickScope(scope)
    leftArchive.setPickScope(scope)
    // 换了一档，那枚共用的胸章与中间那一列的计数都跟着换一套。
    syncWindowPicks()
  }

  // ———————————————— 左栏 ————————————————

  function allWindowTabs(): TabSnapshot[] {
    return windowChildren.flatMap((child) =>
      child.kind === 'tab' ? [child.tab] : [...child.tabs]
    )
  }

  /**
   * 「这批会被存下去」的那份窗口快照。
   *
   * **不自己遍历**：把「没选中的」交给 `shared/capture.ts` 的 `selectTabs()`，再走与渲染同一个
   * `planWindowChildren()`——自己再写一遍过滤就多一处分叉的机会（`存过去 (N)` 与实际存下的枚数、
   * 写入顺序三者都会各自漂）。排除集是**临时的**（由选中集现算），左栏那份状态仍是选中集。
   *
   * 整组被选中时组内全部标签都算选中（与收藏夹里「选中文件夹 = 选中整棵子树」一致）。
   */
  function keptSnapshot(): WindowSnapshot {
    const snapshot = windowSnapshot
    if (!snapshot) return {windowId: -1, capturedAt: 0, groups: [], ungrouped: [], skipped: 0}
    const selected = new Set(pickedWindowTabIds())
    const notSelected = new Set<number>()
    for (const tab of allWindowTabs()) {
      if (!selected.has(tab.tabId)) notSelected.add(tab.tabId)
    }
    return selectTabs(snapshot, notSelected)
  }

  /**
   * 左栏里「还会被存下去」的子级。
   *
   * 与 `keptSnapshot()` 的区别就在这一句：**分组只有整行被选中才写成文件夹**。
   * 组内标签全被逐枚选中时，它们会按窗口顺序就地写成散装书签
   * （`pickWindowChildren()` 是这三处共用的唯一口径）。
   */
  function keptWindowChildren(): WindowChild[] {
    return pickWindowChildren(windowChildren, ownPickedTabIds(), ownPickedGroupKeys())
  }

  /** 「存过去 (N)」的那个 N。与 `keptWindowChildren()` 出自同一份数据。 */
  function keptTabCount(): number {
    return countSnapshotTabs(keptSnapshot())
  }

  function renderWindow(): void {
    // 结构没变就什么都不做：`refresh()` 会被频繁重跑（保存、删除、改名、拖一条收藏夹条目…），
    // 每次重建整个左栏在屏幕上就是一次无意义的整列重绘（实测：挪一根分隔线时「存过去 (N)」闪一下）。
    const key = pendingCloseKey(pendingClose)
    const signature = windowSignatureOf(windowChildren) + '|' + (key ?? '')
    if (signature === windowSignature) {
      syncWindowPicks()
      return
    }
    windowSignature = signature

    if (windowChildren.length === 0) {
      windowList.innerHTML = '<li class="empty">当前窗口没有可保存的标签页。</li>'
      syncWindowPicks()
      return
    }

    windowList.innerHTML = windowChildren
      .map((child, index) =>
        child.kind === 'tab'
          ? tabRowMarkup(child.tab, key)
          : groupRowMarkup(child, index, key)
      )
      .join('')

    syncWindowPicks()
  }

  /**
   * 多选的一行：一条标签，或一个分组行（分组行代表它下面的**全部**标签）。
   * `data-pick-line` 是稳定的键（`t<tabId>` / `g<groupId>`，拿不到 groupId 才退回 `g<index>`），
   * 范围选择与 Shift 起点都按它比。
   */
  function windowPickLines(): HTMLElement[] {
    return [...windowList.querySelectorAll<HTMLElement>('[data-pick-line]')]
  }

  /** 这一行代表哪几枚标签。分组行是整组；找不到分组时是空的。 */
  function pickLineTabIds(line: HTMLElement): number[] {
    const tabId = line.dataset.pickTab
    if (tabId !== undefined) return [Number(tabId)]
    const groupIndex = line.dataset.pickGroup
    if (groupIndex === undefined) return []
    const child = windowChildren[Number(groupIndex)]
    return child?.kind === 'group' ? child.tabs.map((tab) => tab.tabId) : []
  }

  /** 这一行的键（与 `data-pick-line` 同一个值）。 */
  function pickKeyOf(line: HTMLElement): string | undefined {
    return line.dataset.pickLine
  }

  /** 这一行**自己**被点选（分组行看分组，标签行看标签）。由 `picks` 统一回答，这里只取键。 */
  /** 这一行在不在高亮框里：自己被点选，或它所属的分组被点选。 */
  function lineWithinPick(line: HTMLElement): boolean {
    const key = pickKeyOf(line)
    return key !== undefined && picks.within(key)
  }

  function hasWindowPick(): boolean {
    return picks.size > 0
  }

  function clearWindowPick(): void {
    picks.clear()
  }

  /**
   * 当前会被存下去的全部标签 id（按窗口顺序）。
   *
   * 整组被选中 → 组内全部标签都算选中（靠父链，与收藏夹里「选中文件夹 = 选中整棵子树」同一条规则）。
   * 计数、裁剪快照、拖拽载荷三处都从这里派生，不各写一遍。
   */
  function pickedWindowTabIds(): number[] {
    return allWindowTabs()
      .filter((tab) => picks.within(tabPickKey(tab.tabId)))
      .map((tab) => tab.tabId)
  }

  /**
   * **逐枚点过**的标签 id 与分组键。
   *
   * 与 `pickedWindowTabIds()` 的差别：这里只看「这一行自己被选中」。保存时用它区分两种结果——
   * 分组被选中 → 写成一个文件夹；组内标签被逐枚选中（哪怕一枚不落）→ 就地写散装书签。
   */
  function ownPickedTabIds(): Set<number> {
    const out = new Set<number>()
    for (const key of picks.ids()) {
      if (windowRowParents.has(key)) out.add(Number(key.slice(1)))
    }
    return out
  }

  function ownPickedGroupKeys(): Set<string> {
    const out = new Set<string>()
    for (const key of picks.ids()) {
      if (!windowRowParents.has(key)) out.add(key)
    }
    return out
  }

  /**
   * Shift 范围：按这一列**可见行的顺序**取起点到终点之间的那一批键。
   * 起点或终点找不到时退化成「只选终点那一行」（与收藏夹栏同一个退化）。
   */
  function windowRangeTo(from: string | undefined, to: string): string[] {
    const keys = windowPickLines()
      .map((line) => line.dataset.pickLine)
      .filter((key): key is string => key !== undefined)
    const at = (value: string | undefined): number =>
      value === undefined ? -1 : keys.indexOf(value)
    const fromAt = at(from)
    const toAt = at(to)
    if (fromAt < 0 || toAt < 0) return [to]
    const [start, end] = fromAt <= toAt ? [fromAt, toAt] : [toAt, fromAt]
    return keys.slice(start, end + 1)
  }

  /**
   * 点一行：Ctrl / Cmd 切换、Shift 扩范围、普通点击收掉已选的那一批。
   *
   * 判定与状态变化全在 `picks.click()` 里（**三块列表同一份**）；这里只负责「落到哪一行」与事后重绘。
   */
  function handleWindowPickClick(event: MouseEvent): boolean {
    const target = event.target as HTMLElement
    if (target.closest('input, button, a')) return false
    const line = target.closest<HTMLElement>('[data-pick-line]')
    const id = line && windowList.contains(line) ? line.dataset.pickLine : undefined
    if (!picks.click({id, shift: event.shiftKey, toggle: event.ctrlKey || event.metaKey})) {
      return false
    }
    syncWindowPicks()
    return true
  }

  /** 把多选状态画成高亮框（一段连续的行走一个框），并刷新中间那一列的计数。 */
  function syncWindowPicks(): void {
    // 先剪掉已不存在的行键并重新归约：容器的选中覆盖子级，子级不该在集合里各占一条。
    picks.prune(windowRowKeys)
    const lines = windowPickLines()
    const inBox = lines.map(lineWithinPick)
    lines.forEach((line, index) => {
      const on = inBox[index] === true
      line.classList.toggle('is-picked', on)
      line.classList.toggle('is-picked-start', on && inBox[index - 1] !== true)
      line.classList.toggle('is-picked-end', on && inBox[index + 1] !== true)
    })
    windowClearPickButton.classList.toggle('is-slot-hidden', !hasWindowPick())
    updateButtons()
  }

  // ———————————————— 状态 ————————————————

  /**
   * 面板级的刷新：设置 + 左栏 + 右栏。
   *
   * 两栏那两个刷新按钮都走这一条路——**不给某一栏另写一条「只重读书签树」的路径**，
   * 多一条路径就多一处会分叉的地方。
   *
   * 左栏那个收藏夹实例只在它可见时才重读：窗口档下它是隐形的，重读一遍谁也看不见，
   * 只是白白多一次 `getSubTree`。
   */
  async function refresh(): Promise<void> {
    favoriteFolderIds = (await loadSettings()).favoriteFolderIds
    applySnapshot(await snapshotCurrentWindow())

    // 选中集的清理（死 id、被容器覆盖的子级）在 `syncWindowPicks()` 里统一做——
    // `renderWindow()` 一定会走到它，这里不再重复一遍。
    renderWindow()
    if (mode === 'archive') await leftArchive.reload()
    await archive.reload()
  }

  /**
   * 中间那一列的可用状态与计数。
   *
   * 两档各算各的：窗口档是「存过去 / 打开 / 新窗口 / 撤销」（跟着左栏的标签选择），
   * 收藏夹档是「移动过去 / 移动过来」（跟着**两栏各自的**书签选择）。
   * 两套都算一遍而不是只算当前那档——另一档的按钮还留在 DOM 里，切回去时不该先闪一个旧数字。
   *
   * 收藏夹实例自己那几枚（新建文件夹 / 记号 / 全部展开 / 管理器）不在这里，
   * 由 `ArchivePane.updateButtons()` 管：合成一个函数会让「谁的按钮在谁手里」变成猜谜。
   */
  function updateButtons(): void {
    const keptTabs = keptTabCount()
    const keptBookmarks = archive.keptCount()

    // 左栏那一枚胸章：说的是「这一栏现在有几条」——窗口档数标签，收藏夹档数那个文件夹里的条目。
    // 两个数分属两个模块，而**只有面板同时认得它们**，所以这里按当前这一档来写那个唯一的胸章。
    leftCount.textContent = String(mode === 'archive' ? leftArchive.count() : allWindowTabs().length)

    saveLabel.textContent = countLabel('存过去', keptTabs)
    openLabel.textContent = countLabel('打开', keptBookmarks)
    openWindowLabel.textContent = countLabel('新窗口', keptBookmarks)
    // 落点写在按钮自己的提示里：写入目标是「当前展示的这一层」，而那一层远在右栏里侧的路径行里，
    // 中间的按钮与它隔了一整栏。悬停能确认「到底存进哪个文件夹」，不必来回对路径。
    saveButton.title = archive.isWritable()
      ? `存进「${archive.currentFolderTitle()}」`
      : '书签树的根不接受写入，请先进入某个文件夹'
    saveButton.disabled = flags.busy || keptTabs === 0 || !archive.isWritable()
    openButton.disabled = flags.busy || keptBookmarks === 0
    openWindowButton.disabled = flags.busy || keptBookmarks === 0
    // 撤销按钮**始终占位**：没有可撤销的东西时只是藏起来（`visibility` 不进布局也不接键盘焦点），
    // 这样它出现 / 消失都不会把上面三个按钮上下推一下。
    undoButton.classList.toggle('is-slot-hidden', !lastWrite)
    undoButton.disabled = flags.busy || !lastWrite

    archive.updateButtons()
    leftArchive.updateButtons()
  }

  /**
   * 跳到左栏那一层（左栏的 chip 栏点一下就走到这里）。
   *
   * 它会**顺手把左栏切到收藏夹档**：点左栏的 chip 只可能发生在那一档下，但把这两件事写在一起，
   * 就不需要「谁保证调用顺序」这种默契。
   */
  async function navigateToLeft(folderId: string): Promise<void> {
    if (mode !== 'archive') await setMode('archive')
    await leftArchive.navigateTo(folderId)
  }

  /** 只重读左栏。窗口里的标签变了（而收藏夹没动）时用它。 */
  async function refreshWindowOnly(): Promise<void> {
    applySnapshot(await snapshotCurrentWindow())
    // 被关掉的标签 / 被解散的分组不能继续留在选中集里——清理在 `syncWindowPicks()` 里统一做。
    renderWindow()
  }

  /**
   * 窗口里**任何**标签变化都重读左栏。
   *
   * 之前只有我们自己的动作才会主动 `refresh()`，所以不由我们发起的变化就看不到：最典型的是
   * 「从收藏夹拖一条到左栏」——新建的标签刚出现时 `url` 可能还没提交（此时它会被
   * `isInternalUrl('')` 当成内部页面过滤掉），而下一次刷新要等到用户再点别的东西。
   * 现在由事件驱动：谁改的窗口都算数，界面自己会跟上（拿到提交后的 `url` 那一轮就会把标签补上）。
   *
   * 去抖是必需的：一次拖动会连着触发好几个事件（`onCreated` + `onUpdated` + `onMoved`…），
   * 不去抖就会在一惊之内重读好几遍。
   */
  const WINDOW_REFRESH_DEBOUNCE_MS = 120
  let windowRefreshTimer: number | undefined
  function scheduleWindowRefresh(): void {
    if (windowRefreshTimer !== undefined) return
    windowRefreshTimer = window.setTimeout(() => {
      windowRefreshTimer = undefined
      void refreshWindowOnly()
    }, WINDOW_REFRESH_DEBOUNCE_MS)
  }

  chrome.tabs.onCreated.addListener(scheduleWindowRefresh)
  chrome.tabs.onRemoved.addListener(scheduleWindowRefresh)
  chrome.tabs.onMoved.addListener(scheduleWindowRefresh)
  chrome.tabs.onAttached.addListener(scheduleWindowRefresh)
  chrome.tabs.onDetached.addListener(scheduleWindowRefresh)
  chrome.tabGroups.onUpdated.addListener(scheduleWindowRefresh)

  /**
   * 活动标签变了也要重读：行尾给不给「释放」取决于 `Tab.active`。
   *
   * 别的窗口激活标签也会派发这个事件，而它只有一次去抖过的 `tabs.query`，
   * 不值得为此记住「我们的窗口 id 是几」（那还会多一份会过期的状态）。
   */
  chrome.tabs.onActivated.addListener(scheduleWindowRefresh)

  /**
   * 标签在 Chrome 内部被换掉了 WebContents —— 目前只有一条路会走到这里：**释放**。
   *
   * 为什么必须处理：扩展看到的 `Tab.id` 是 `SessionTabHelper::IdForTab(webContents)`，
   * 而释放的旧实现会把 WebContents 换成一个空的（新的那个有自己的 id），
   * 也就是**释放之后这一枚的 tab id 会变**（Chrome 自己的 API 测试里就写着
   * 「the id changes after a tab is discarded」）。而界面里「选中了哪几枚」正是按 tabId 存的，
   * 不管的话选中会在释放的那一刻**静默丢掉**（`refreshWindowOnly()` 会把不认识的 id 剪掉）。
   *
   * `onReplaced(addedTabId, removedTabId)` 给的正好是这张新旧对照表，所以把选中搬过去。
   * 迁移必须在刷新之前做完：刷新会剪掉「不在窗口里」的 id，而此刻旧 id 已经不在窗口里了。
   */
  chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
    // 键换了（释放会把 WebContents 换掉）→ 把选中一起搬过去，否则会在刷新时静默丢掉。
    picks.rename(tabPickKey(removedTabId), tabPickKey(addedTabId))
    // 正在等确认的那一枚也要搬：不搬的话确认按钮会指向一个已经不在的 id，
    // 点了之后 Chrome 抛「No tab with id」，而那本来是个正常操作。
    if (pendingClose?.kind === 'tab' && pendingClose.tabId === removedTabId) {
      pendingClose = {kind: 'tab', tabId: addedTabId}
    }
    scheduleWindowRefresh()
  })

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    // 只关心会改变这行长相的字段。`status` 是必需的：三档（「加载」/「加载中」/「释放」）各对应一种样子，
    // 而它与 `discarded` 永远在同一个事件里到达；少了它，点「加载」后那行不变 → 看着像「点了没反应」。
    if (
      changeInfo.title !== undefined ||
      changeInfo.url !== undefined ||
      changeInfo.groupId !== undefined ||
      changeInfo.pinned !== undefined ||
      changeInfo.status !== undefined
    ) {
      scheduleWindowRefresh()
    }
  })



  // ———————————————— 写入 / 撤销 / 打开 ————————————————

  async function writeInto(
    parentId: string,
    children: readonly WindowChild[],
    index?: number,
    clearDraggedSelection = false
  ): Promise<void> {
    if (children.length === 0) return
    flags.busy = true
    updateButtons()
    try {
      const result = await writeChildren(parentId, children, {index})
      if (clearDraggedSelection) {
        clearWindowPick()
        syncWindowPicks()
      }
      lastWrite = {folderIds: result.folderIds, bookmarkIds: result.bookmarkIds}
      // 新存下的分组展开给自己看，并滚进视野——追加到末尾时那一行往往在屏幕外
      //（插到中间时它就在鼠标底下，展开祖先仍可能把它挤出视口，所以这一步照旧）。
      if (result.folderIds.length > 0) {
        archive.expandOnNextReload(result.folderIds, result.folderIds[0])
      }
      const parts = [`已存下 ${result.saved} 个标签页`]
      if (result.groups > 0) parts.push(`${result.groups} 个分组`)
      setStatus(status, parts.join(' · '), 'ok')
      // `archiveChanged` 就是一次完整刷新（设置 + 两栏），后面再 `refresh()` 白跑一趟 `getSubTree`。
      await events.archiveChanged()
    } catch (error) {
      setStatus(status, `保存失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      updateButtons()
    }
  }

  /**
   * 撤销最近一次写入。**顺序不能反**（见 `docs/design.md` 八）：删文件夹会连带删掉里面的书签，
   * 先删文件夹会让后面的书签 id 全部失效。
   */
  async function undo(): Promise<void> {
    if (flags.busy || !lastWrite) return
    const target = lastWrite
    lastWrite = undefined
    flags.busy = true
    updateButtons()

    try {
      for (const id of [...target.bookmarkIds, ...target.folderIds]) {
        // 用户可能已经手动删掉了那一项，所以失败要吞掉——否则一次撤销会把后面的全卡住。
        try {
          await removeSubTree(id)
        } catch {
          /* 已经不存在了 */
        }
      }
      setStatus(status, `已撤销：删掉刚存下的 ${target.bookmarkIds.length} 个标签页。`, 'ok')
    } finally {
      flags.busy = false
      await events.archiveChanged()
    }
  }

  /**
   * 打开右栏当前选中的内容。
   *
   * 直接复用 `restoreFolder(当前层, …)`：当前层的直接子级就是要还原的那一层，
   * 「没被选中」由 `excludedFromPick()` 表达。选择**跟随展示的层**：换一层就换成那一层的选择。
   * 「建不建分组」读复选框，不在这里定——它与「开到哪里」是两个独立维度。
   */
  async function openSelection(kind: RestoreKind): Promise<void> {
    const folderId = archive.currentFolderId()
    if (flags.busy || !folderId) return
    flags.busy = true
    updateButtons()
    setStatus(status, '正在打开…', 'ok')

    const options: RestoreOptions = {
      target: kind,
      groupTabs: !noGroupCheck.checked,
      excludeBookmarkIds: archive.excludedFromPick()
    }

    try {
      const result = await restoreFolder(folderId, options)
      // 打开成功不留报账式提示（开出来几个标签页看得见），但**跳过的必须说**：
      // 内部页面与更深的子文件夹都不在「打开 (N)」里，不说的话用户只看到「我要的那几个没开」。
      setStatus(
        status,
        result.skipped > 0
          ? `另有 ${result.skipped} 项没打开：它们是浏览器内部页面，或子文件夹里的子文件夹。`
          : '',
        'ok'
      )
    } catch (error) {
      setStatus(status, `打开失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      await events.archiveChanged()
    }
  }

  /**
   * 把外部拖进来的网址存成书签（从网页里拖过来的链接走这条路）。
   *
   * `index` 与 `writeInto` 同一个口径：给了就插到那一格（多个网址依次占位）。
   */
  async function saveUrls(urls: readonly string[], titles: ReadonlyMap<string, string>, parentId: string, index?: number): Promise<void> {
    if (urls.length === 0) return
    flags.busy = true
    updateButtons()
    try {
      // 与 `writeChildren` 同一口径：给落点就按现状先收进合法范围（`create` 越界是报错）。
      const start = index === undefined ? undefined : await clampInsertIndex(parentId, index)
      const ids: string[] = []
      for (const [offset, url] of urls.entries()) {
        let title = titles.get(url)
        if (!title && /^https?:\/\//i.test(url)) {
          // Chrome can supply only the URL. Query by host, then compare the full URL (including fragment).
          try {
            const {origin} = new URL(url)
            const tabs = await chrome.tabs.query({url: origin + '/*'})
            title = tabs.find((tab) => tab.url === url && tab.title)?.title
          } catch {
            // A title lookup must not prevent saving the original URL.
          }
        }
        ids.push((await createBookmark(parentId, title || url, url, start === undefined ? undefined : start + offset)).id)
      }
      lastWrite = {folderIds: [], bookmarkIds: ids}
      setStatus(status, `已存下 ${ids.length} 个链接。`, 'ok')
      await events.archiveChanged()
    } catch (error) {
      setStatus(status, `保存失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      updateButtons()
    }
  }

  // ———————————————— 拖拽 ————————————————

  function draggedElement(event: DragEvent): HTMLElement | undefined {
    return (event.target as HTMLElement).closest<HTMLElement>(
      '[data-drag-tab], [data-drag-group], [data-drag-bookmark], [data-drag-folder], [data-drag-separator]'
    ) ?? undefined
  }

  function clearDropMarks(): void {
    for (const marked of element.querySelectorAll(
      '.is-drop-active, .is-dragging, .is-drop-before, .is-drop-after'
    )) {
      marked.classList.remove('is-drop-active', 'is-dragging', 'is-drop-before', 'is-drop-after')
    }
  }

  element.addEventListener('dragstart', (event) => {
    const dragged = draggedElement(event)
    if (!dragged || !event.dataTransfer) return
    // 起点先记：两栏都有收藏夹条目，而载荷里只有 id——两栏停在同一层时两边认得的是同一批 id。
    draggingPane = archivePaneAt(dragged)
    // 多选时拖任意一条都是拖**整批**：
    //   收藏夹 → 规约过的顶层 id（否则同一棵子树会被搬两次）；
    //   窗口栏 → 按窗口顺序排好的那一批 tabId。
    const archiveIds = draggingPane?.dragIdsOf(dragged)
    const windowBatch = windowDragIdsOf(dragged)
    const single = payloadFromDataset(dragged.dataset)
    const payload: DragPayload | undefined = archiveIds
      ? {kind: 'selection', ids: archiveIds}
      : windowBatch
        ? {kind: 'tabs', tabIds: windowBatch.tabIds, groupKeys: windowBatch.groupKeys}
        : single
    if (!payload) return

    dragging = payload
    // 栏内是「移动」、跨栏也是「移动」；只有「拖到窗口里」是「开一份」，所以给 copyMove 让两边都收。
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload))

    // 有网址时也写一份 `text/uri-list`，拖到浏览器别处（书签栏、地址栏）也有意义。
    // 只有单条拖动才写：一批里可能有文件夹，而 `text/uri-list` 表达不了。
    const url = dragged.dataset.bookmarkUrl
    if (!archiveIds && !windowBatch && url) event.dataTransfer.setData('text/uri-list', url)
    if (windowBatch) {
      // 窗口栏的多选也把整批标成「正在拖」——只看得到鼠标下那一条在变淡会让人以为只拖了一枚。
      // 用「在框里」而不是「自己被点选」：整组选中时组内每行都在这一批里。
      for (const line of windowPickLines()) {
        if (lineWithinPick(line)) line.classList.add('is-dragging')
      }
    } else {
      dragged.classList.add('is-dragging')
    }
  })

  /**
   * 拖动窗口栏的一行时该带走哪几枚标签（`undefined` = 就拖这一行，走单条 / 分组那条路）。
   *
   * 三个条件缺一不可：
   * 1. 这一行**自己被点选**（点到一行没选中的不会清空选择，也不该搬整批）；
   * 2. 整批**不止一枚**（一枚时与单拖等价，没必要让载荷变成一个数组）；
   * 3. 拖的如果是分组头、而选中的**只有这一组**，就返回 `undefined`——那种情况走 `group` 载荷，
   *    它会连组内**浏览器内部页面**一起搬（界面这份把它们滤掉了）；换成 tabId 清单会把那些漏下，
   *    分组被拆成两半。混着别的选中项时没有这个待遇（`text/uri-list` 同样表达不了一批）。
   *
   * 返回的 `groupKeys` 只包含**整组被选中**的分组：落盘时只有它们写成文件夹，
   * 组内标签逐枚选中（即使全选）也走散装书签。
   */
  function windowDragIdsOf(
    dragged: HTMLElement
  ): {tabIds: number[]; groupKeys: string[]} | undefined {
    if (!windowList.contains(dragged)) return undefined
    const line = dragged.closest<HTMLElement>('[data-pick-line]')
    const key = line?.dataset.pickLine
    if (!line || key === undefined || !picks.has(key)) return undefined

    const tabIds = pickedWindowTabIds()
    if (tabIds.length < 2) return undefined

    // 拖分组头且只选中了这一组 → 交给 `group` 载荷（保住内部页面与分组名）。
    // 经归约后「只有这一组」就是 `picks.size === 1`，不必再拿 tabId 清单去减。
    const groupKeys = [...ownPickedGroupKeys()]
    if (groupKeys.length === 1 && groupKeys[0] === key && picks.size === 1) return undefined
    return {tabIds, groupKeys}
  }

  // Chrome suppresses wheel input in a native drag. Keep Alt-drag native for
  // exporting URLs; otherwise track the mouse and reuse the normal drop routing.
  element.addEventListener('dragstart', (start) => {
    if (!start.isTrusted || !dragging || start.altKey) return
    const source = draggedElement(start)
    if (!source) return
    start.preventDefault()
    const preview = document.createElement('div')
    preview.className = 'drag-preview'
    preview.setAttribute('aria-hidden', 'true')
    const title = source.querySelector('.item__title, .marker__title')?.textContent?.trim()
    const count = dragging.kind === 'selection' ? dragging.ids.length
      : dragging.kind === 'tabs' ? dragging.tabIds.length : 1
    const name = title || (source.matches('.marker--gap') ? '间隔'
      : source.matches('.marker--sep') ? '分隔线' : '未命名条目')
    preview.textContent = count > 1 ? name + '（共 ' + count + ' 项）' : name
    document.body.append(preview)
    const width = preview.offsetWidth
    const height = preview.offsetHeight
    function positionPreview(x: number, y: number): void {
      preview.style.transform = `translate(${Math.min(x + 12, innerWidth - width)}px, ${y + height + 16 < innerHeight ? y + 16 : y - height - 8}px)`
    }
    positionPreview(start.clientX, start.clientY)
    const listeners = new AbortController()
    const options = {signal: listeners.signal, capture: true}
    const dataTransfer = new DataTransfer()
    let x = start.clientX
    let y = start.clientY
    function dispatch(type: string): boolean {
      const target = document.elementFromPoint(x, y)
      if (!target || !element.contains(target)) return false
      return !target.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer
      }))
    }
    function finish(): void {
      preview.remove()
      listeners.abort()
      dragging = undefined
      draggingPane = undefined
      clearDropMarks()
    }
    window.addEventListener('mousemove', (event) => {
      if (!(event.buttons & 1)) return finish()
      x = event.clientX
      y = event.clientY
      positionPreview(x, y)
      dispatch('dragover')
    }, options)
    window.addEventListener('scroll', () => dispatch('dragover'), options)
    window.addEventListener('mouseup', (event) => {
      x = event.clientX
      y = event.clientY
      if (dispatch('dragover')) dispatch('drop')
      finish()
      const suppress = (click: MouseEvent) => {
        click.preventDefault()
        click.stopImmediatePropagation()
      }
      window.addEventListener('click', suppress, {once: true, capture: true})
      setTimeout(() => window.removeEventListener('click', suppress, true), 0)
    }, options)
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') finish()
    }, options)
    window.addEventListener('blur', finish, {signal: listeners.signal})
  })

  // 外部拖动的 dragend 发给来源页。取消时目标列表收到 dragleave，没有下一个落点。
  element.addEventListener('dragleave', (event) => {
    if (dragging) return
    const pane = (event.target as Element).closest('[data-drop-pane]')
    if (pane && !(event.relatedTarget instanceof Node && pane.contains(event.relatedTarget))) {
      clearDropMarks()
    }
  })

  element.addEventListener('dragend', () => {
    dragging = undefined
    draggingPane = undefined
    clearDropMarks()
  })

  /**
   * 这个元素属于哪一个收藏夹栏。
   * 两栏的 `.box` 都写着 `data-drop-pane="archive"`（它说的是「这一格收收藏夹条目」）→ 还得看它在哪个视图里。
   * **不靠 id 前缀去猜**（那会把「模板怎么命名」变成隐式契约）。
   */
  function archivePaneAt(target: HTMLElement): ArchivePane | undefined {
    const pane = target.closest<HTMLElement>('[data-drop-pane="archive"]')
    if (!pane) return undefined
    return pane.closest('#left-archive-view') ? leftArchive : archive
  }

  /** 左栏的落点：插到哪一格、归不归组。落在空白处则返回 `end`（追加到末尾）。 */
  function windowDropSpot(event: DragEvent): WindowDrop {
    const target = event.target as HTMLElement
    const tabRow = target.closest<HTMLElement>('[data-drop-row="tab"]')
    if (tabRow) {
      return {
        kind: 'tab',
        anchorIndex: Number(tabRow.dataset.tabIndex),
        after: spotIn(tabRow, event.clientY, false) === 'after',
        groupId: tabRow.dataset.tabGroup === undefined ? undefined : Number(tabRow.dataset.tabGroup)
      }
    }

    const groupRow = target.closest<HTMLElement>('[data-drop-row="group"]')
    if (groupRow) {
      const head = groupRow.querySelector<HTMLElement>('.group__head') ?? groupRow
      const tabs = [...groupRow.querySelectorAll<HTMLElement>('[data-drop-row="tab"]')]
      const first = tabs[0]
      const last = tabs.at(-1)
      if (!first || !last) return {kind: 'end'}
      const groupId = last.dataset.tabGroup === undefined ? undefined : Number(last.dataset.tabGroup)
      // 落在组的上/下缘 = 插到整组的前/后（一样带这个组）；中间 = 追加到组尾。
      const spot = spotIn(head, event.clientY, true)
      if (spot === 'before') return {kind: 'tab', anchorIndex: Number(first.dataset.tabIndex), after: false, groupId}
      return {kind: 'tab', anchorIndex: Number(last.dataset.tabIndex), after: true, groupId}
    }

    return {kind: 'end', groupId: lastWindowRowGroupId()}
  }

  /** 左栏最后一行属于哪个分组：拖到末尾时用它决定归不归组。 */
  function lastWindowRowGroupId(): number | undefined {
    const rows = windowList.querySelectorAll<HTMLElement>('[data-drop-row="tab"]')
    const value = rows[rows.length - 1]?.dataset.tabGroup
    return value === undefined ? undefined : Number(value)
  }



  /**
   * 鼠标底下这一行就是被拖的那一行吗。
   *
   * 是的话**不画提示、也不排序**：拖到自己身上本来就没有「换个位置」这回事，画插入线等于承诺一件
   * 不会发生的事，松手还会报「已调整收藏夹顺序」而位置没动（**双重假话**）。
   * 窗口栏同理，但**只比那一枚自己不比整个分组**（组内别的位置是正当排序）。
   */
  function overOwnRow(event: DragEvent): boolean {
    if (!dragging) return false
    const target = event.target as HTMLElement
    if (dragging.kind === 'tab') {
      const row = target.closest<HTMLElement>('[data-drop-row="tab"]')
      return row?.dataset.dragTab === String(dragging.tabId)
    }
    if (dragging.kind === 'group') {
      // 分组的「自己那一行」是**整块**：整组一起搬，指着组内任何一枚松手都不会得到新顺序
      //（`moveIndexFor` 也按这条办），所以整个分组行都算「自己那一行」。
      const row = target.closest<HTMLElement>('[data-drop-row="group"]')
      const key = row?.querySelector<HTMLElement>('[data-drag-group]')?.dataset.dragGroup
      return key === String(dragging.index)
    }
    if (dragging.kind === 'tabs') {
      // 窗口栏的一批：指着这一批里的任意一行松手 = 原地不动。比的是**载荷里那几枚**
      // （拖分组头时它可能比选中集小，见 `windowDragIdsOf`）。
      const payload = dragging
      const line = target.closest<HTMLElement>('[data-pick-line]')
      const ids = line ? pickLineTabIds(line) : []
      return ids.length > 0 && ids.every((id) => payload.tabIds.includes(id))
    }
    if (dragging.kind === 'selection') {
      // 一批：指着这批里的任意一行松手 = 原地不动。锚点就在这一批里，而这一批是**按块**搬的
      //（相对顺序不变、逐条接在上一条后面）→「在它之前 / 之后」没有一个确定的意思。
      const rowId = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
      return rowId !== undefined && dragging.ids.includes(rowId)
    }
    const id = payloadNodeId(dragging)
    if (id === undefined) return false
    return target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId === id
  }

  element.addEventListener('dragover', (event) => {
    // 收不收只看「拖的是什么」与「落在哪一栏」。两栏**都收**内部拖动（栏内是挪、跨栏是存/开），
    // 所以只挡两件事：既非内部载荷、也没带网址（比如拖了一段文字）；以及**写不进书签树根的右栏**。
    const pane = (event.target as HTMLElement).closest<HTMLElement>('[data-drop-pane]')
    if (!pane || !event.dataTransfer) return

    const toArchive = pane.dataset.dropPane === 'archive'
    // 落点要落到**具体哪一个**收藏夹栏上：两栏都有收藏夹，而它们的行长得一模一样。
    const target = toArchive ? archivePaneAt(pane) : undefined
    if (toArchive && !target) return
    const externalUrls = Array.from(event.dataTransfer.types).includes('text/uri-list')
    if (!dragging && !externalUrls) return
    if (target && !target.isWritable()) return

    // 外部原生拖动收不到滚轮事件；借持续派发的 dragover 滚动指针所在的列表。
    if (!dragging && pane.scrollHeight > pane.clientHeight) {
      const bounds = pane.getBoundingClientRect()
      const edge = Math.min(48, bounds.height / 4)
      const fromTop = event.clientY - bounds.top
      const fromBottom = bounds.bottom - event.clientY
      if (fromTop < edge) pane.scrollTop -= edge - fromTop
      else if (fromBottom < edge) pane.scrollTop += edge - fromBottom
    }

    const fromWindow =
      dragging?.kind === 'tab' || dragging?.kind === 'group' || dragging?.kind === 'tabs'
    const fromArchive =
      dragging?.kind === 'bookmark' ||
      dragging?.kind === 'folder' ||
      dragging?.kind === 'separator' ||
      // 多选拖动也是一批收藏夹条目（同一个去向：搬）。
      dragging?.kind === 'selection'

    // 拖到自己那一行上：不收。按**落点那一栏收哪类载荷**选口径——
    // 收藏夹栏比节点 id（或那一批里的任意一条），窗口栏比那一枚标签、或那一整个分组。
    // `dropEffect = 'none'` 按规范会让浏览器**连 drop 都不派发**——否则用户会看到一条提示线、
    // 松手却什么都没变（**双重假话**）。
    if (toArchive ? fromArchive : fromWindow) {
      if (overOwnRow(event)) {
        event.dataTransfer.dropEffect = 'none'
        return
      }
    }

    event.preventDefault()
    // 「移动」只在**两边是同一种容器**时成立：收藏夹 → 收藏夹、窗口 → 窗口。
    // 其余都是「复制」（存成书签 / 开成标签 / 从网页拖来）。光标是用户唯一能看到的预判。
    const moving = (fromArchive && toArchive) || (fromWindow && !toArchive)
    event.dataTransfer.dropEffect = moving ? 'move' : 'copy'
    clearDropMarks()

    if (target) {
      // 落到收藏夹栏的东西（搬条目 / 存标签 / 存链接）**共用同一套行内三分法**：
      // 上缘 = 插前，下缘 = 插后，中间 = **进入**（`dropSpot` 已按行的类型决定给不给 `into`——
      // 只有文件夹行中间那一段才算）。三条路各画各的提示，迟早会画得不一样。
      const spot = target.dropSpot(event)

      if (
        fromArchive &&
        draggingPane === target &&
        dragging &&
        spot &&
        !target.canDropAt(dragging, target.dropTargetId(spot))
      ) {
        // 拖到自己或自己的子孙里：拒收。`dropEffect = 'none'` 不只换光标：按规范，操作是 none 时
        // 浏览器**连 `drop` 都不派发** → 这个落点真的收不了东西（否则用户会看到提示线、松手却什么都没发生）。
        // 跨栏不走这一关：`canDropAt` 查的是**本栏**那份父子索引，跨栏时里面没有源那一侧的节点。
        event.dataTransfer.dropEffect = 'none'
        return
      }

      const folderRow = (event.target as HTMLElement).closest<HTMLElement>('[data-drop-row="folder"]')
      if (spot?.kind === 'into' && folderRow) {
        folderRow.classList.add('is-drop-active')
        return
      }
      if (spot?.kind === 'here') {
        // 插入线画在**鼠标底下这一行**上：扁平渲染后锚点就是它自己，不必再扫兄弟。
        const anchor = (event.target as HTMLElement).closest<HTMLElement>(
          '[data-drop-row="bookmark"], [data-drop-row="folder"], [data-drop-row="separator"]'
        )
        if (anchor) {
          anchor.classList.add(spot.after ? 'is-drop-after' : 'is-drop-before')
          return
        }
      }
      // 落在行之间的空白处（或这一层是空的）：一律按「追加到末尾」提示。
      markEndDrop(target.list, pane)
      return
    }

    // 落到左栏。
    const spot = windowDropSpot(event)
    if (spot.kind === 'end') {
      markEndDrop(windowList, pane)
      return
    }
    const rows = [...windowList.querySelectorAll<HTMLElement>('[data-drop-row="tab"]')]
    const anchor = rows.find((row) => Number(row.dataset.tabIndex) === spot.anchorIndex)
    if (!anchor) {
      markEndDrop(windowList, pane)
      return
    }
    const groupRow = anchor.closest<HTMLElement>('[data-drop-row="group"]')
    if (groupRow && spotIn(groupRow.querySelector<HTMLElement>('.group__head') ?? groupRow, event.clientY, true) === 'into') {
      groupRow.classList.add('is-drop-active')
      return
    }
    anchor.classList.add(spot.after ? 'is-drop-after' : 'is-drop-before')
  })

  element.addEventListener('drop', async (event) => {
    const pane = (event.target as HTMLElement).closest<HTMLElement>('[data-drop-pane]')
    if (!pane || !event.dataTransfer) return
    event.preventDefault()

    const payload = dragging
    const sourcePane = draggingPane
    const urls = event.dataTransfer
      .getData('text/uri-list')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))

    const toArchive = pane.dataset.dropPane === 'archive'
    const target = toArchive ? archivePaneAt(pane) : undefined
    // 落点在清掉标记之前算完：drop 的 target 与坐标只在这一次事件里有效。
    const archiveSpot = target ? target.dropSpot(event) : undefined
    const windowSpot = toArchive ? undefined : windowDropSpot(event)
    // 兜底：正常路径上 `dragover` 已把 dropEffect 置成 none、drop 不会派发，
    // 但万一走到这里，也不能把「拖到自己身上」当真报成一次移动（位置根本没动）。
    const onOwnRow = overOwnRow(event)

    dragging = undefined
    draggingPane = undefined
    clearDropMarks()

    if (target) {
      if (!target.isWritable()) return
      // 一次拖好几条：搬的是整批，落点解出「搬到哪一层、插到第几格」（见 `movePickedTo`）。
      if (payload?.kind === 'selection') {
        await movePickedTo(sourcePane ?? target, target, payload.ids, archiveSpot)
        return
      }
      if (payload?.kind === 'bookmark' || payload?.kind === 'folder' || payload?.kind === 'separator') {
        // 拖到自己身上：位置本来就没变，什么都不做（也就不会报「已调整收藏夹顺序」）。
        if (onOwnRow) return
        // 收藏夹条目落到收藏夹上：
        //   同栏 = **挪**（同一个东西在它自己那一层里换位置）；
        //   跨栏 = 搬到对面那一层。两件事用的是同一个 API，只是目标层不同。
        if (sourcePane && sourcePane !== target) await moveAcrossPanes(target, payload, archiveSpot)
        else await target.moveNode(payload, archiveSpot)
        return
      }
      // 落点解出「写进哪一层、插到第几格」：`into` = 那个文件夹（追加到它末尾）；
      // `here` = **它所在的那一层**的某个下标（行内展开后「这一行」与「当前这一层」不是一回事）；
      // 都没有 = 目标栏当前这一层（追加到末尾）。
      const dest = destOf(target, archiveSpot)
      const children = payload ? childrenFor(payload, windowChildren) : []
      if (children.length > 0) {
        const group = payload?.kind === 'group' ? windowChildren[payload.index] : undefined
        const selectedBatch = payload?.kind === 'tabs' ||
          (payload?.kind === 'group' && group?.kind === 'group' && picks.has(groupPickKey(group, payload.index)))
        await writeInto(dest.id, children, dest.index, selectedBatch)
      } else if (urls.length > 0) {
        const titles = new Map<string, string>()
        const template = document.createElement('template')
        template.innerHTML = event.dataTransfer.getData('text/html')
        for (const link of template.content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
          const title = link.textContent?.trim()
          if (title && title !== link.href) titles.set(link.href, title)
        }
        await saveUrls(urls, titles, dest.id, dest.index)
      }
      return
    }

    // 落到窗口那一栏。
    if (payload?.kind === 'tab' || payload?.kind === 'group' || payload?.kind === 'tabs') {
      // 拖到标签自己那一行上：也是原地不动（`moveWindowTabs` 里本来就有这条早退，这里只是不再画线）。
      if (onOwnRow) return
      await moveWindowTabs(payload, windowSpot ?? {kind: 'end'})
      return
    }
    if (payload?.kind === 'bookmark' || payload?.kind === 'folder' || payload?.kind === 'separator') {
      // 用**起点那一栏**的实例：两栏各有一份自己的 `nodeIndex`，拿错一份就找不到那个 id。
      await openArchiveInto(sourcePane ?? archive, payload, windowSpot ?? {kind: 'end'})
      return
    }
    if (urls.length > 0) {
      let opened = 0
      for (const url of urls) {
        try {
          await chrome.tabs.create({url, active: false})
          opened++
        } catch (error) {
          console.warn('[tabfurl] 拖入链接打开失败', url, error)
        }
      }
      setStatus(
        status,
        opened === urls.length
          ? `已打开 ${opened} 个链接。`
          : `已打开 ${opened} 个链接，另有 ${urls.length - opened} 个被浏览器拒绝。`,
        opened > 0 ? 'ok' : 'error'
      )
    }
  })

  /**
   * 把窗口里的标签挪到落点，并按落点所在的分组决定归组。
   *
   * 落点只表达两件事（插到哪一格、归不归组）→「拖出分组」「拖进分组」「组内换位置」都是同一条规则的结果。
   * `tabs.move` 的 index 是**移动之后**的位置 → 插入位置要先减掉「原本排在锚点前、要拖的那几枚」。
   */
  async function moveWindowTabs(payload: DragPayload, drop: WindowDrop): Promise<void> {
    if (flags.busy) return
    const tabs = windowTabsFor(payload, windowChildren)
    if (tabs.length === 0) return

    // 搬一个**分组**时要连**内部页面**一起搬：即使某些标签暂时未进入界面快照，
    // 也不能只搬看得见的几枚，否则会把分组拆成两半。与「关闭分组」同理，按 groupId 取整组。
    const groupId = payload.kind === 'group' ? tabs[0]?.groupId : undefined
    const members = (
      groupId === undefined
        ? tabs.map((tab) => ({tabId: tab.tabId, index: tab.index}))
        : (await chrome.tabs.query({groupId})).flatMap((tab) =>
            tab.id === undefined ? [] : [{tabId: tab.id, index: tab.index}]
          )
    ).sort((a, b) => a.index - b.index)
    if (members.length === 0) return
    const tabIds = members.map((member) => member.tabId)

    // `undefined` = 拖到自己身上，**原地不动**（不是「与邻居交换」）。
    const insertAt = moveIndexFor(drop, members, windowTotalTabs)
    if (insertAt === undefined) return

    flags.busy = true
    updateButtons()
    try {
      await chrome.tabs.move(tabIdArg(tabIds), {index: Math.max(0, insertAt)})
      // 归组跟着**落点所在的那一行**走：没有分组就拆组，有就归进去。
      // 于是「拖进分组」「拖出分组」「在组内换位置」都是同一条规则的结果。
      if (drop.groupId === undefined) await chrome.tabs.ungroup(tabIdArg(tabIds))
      else await chrome.tabs.group({tabIds: tabIdArg(tabIds), groupId: drop.groupId})
      setStatus(status, '已调整标签顺序。', 'ok')
    } catch (error) {
      setStatus(status, `调整失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      await refresh()
    }
  }

  /**
   * `chrome.tabs` 把 `tabIds` 写成**非空**元组，而每个调用点前面都已确认「至少有一枚标签」→ 直接转。
   */
  function tabIdArg(tabIds: readonly number[]): [number, ...number[]] {
    return tabIds as [number, ...number[]]
  }

  /**
   * 落点解出「搬进哪一层」：`into` = 那个文件夹本身，`here` = **它所在的那一层**（展开子级后两者不是一回事），
   * 都不是 = 目标栏当前这一层（追加末尾）。返回的 `index` 只对 `here` 有意义，
   * 而且直接就是 `bookmarks.move` 要的坐标系（新旧父级不同，没有「同父下移先减一」那回事）。
   */
  function destOf(target: ArchivePane, spot: ArchiveDrop | undefined): {id: string; index?: number} {
    if (spot?.kind === 'into') return {id: spot.folderId}
    if (spot?.kind === 'here') return {id: spot.parentId, index: spot.index}
    return {id: target.currentFolderId()}
  }

  /** 某一层显示出来的名字（搬完报一句「挪到哪儿了」用）。 */
  function destLabel(target: ArchivePane, destId: string): string {
    return target.folderTitle(destId) ?? target.currentFolderTitle()
  }

  /**
   * 把一批选中的条目搬到落点（多选拖动）。
   *
   * **落点给了具体某一格就按那一格插**（行上的插入线 = `here`），**没给才是追加到那一层末尾**
   * （落文件夹行中间 = 进那一层；落在空白处 / 这一层没有行可锚）。
   * 以前一律追加，于是出现「插入线画在这儿、东西却跑到末尾」——而单条拖动一直认下标，两套口径对不上。
   *
   * 一批的相对顺序沿用载荷里的书签树顺序，逐条接在上一条刚落地的那一格后面：
   * `bookmarks.move` 的 index 是**移动前**坐标系里的位置（同父下移时 Chrome 自己减 1），
   * 而「上一条现在在第几格」正是下一次要用的那个锚点（`move` 的返回值带着它落地的 index）。
   *
   * 留在原地的情况都要说出来（不说的话用户看到的是「拖了但没动」）：
   * 追加那条路上「本来就在目标那一层的」、要搬进它自己里面的（会成环）、一条都搬不动时整件事直接不做。
   */
  async function movePickedTo(
    source: ArchivePane,
    target: ArchivePane,
    ids: readonly string[],
    spot: ArchiveDrop | undefined
  ): Promise<void> {
    if (flags.busy || ids.length === 0) return
    const dest = destOf(target, spot)
    if (!dest.id) return

    const base = dest.index
    const destPath = new Set((await getNodePath(dest.id)).map((node) => node.id))
    const {ordered, here, cyclic} = planPickedMove(ids, dest.id, {
      parentOf: (id) => source.parentOf(id),
      destPath,
      atPosition: base !== undefined
    })

    const destName = destLabel(target, dest.id)
    if (ordered.length === 0) {
      setStatus(
        status,
        cyclic > 0 ? '不能把文件夹搬进它自己里面。' : `这些已经在「${destName}」里了。`,
        cyclic > 0 ? 'error' : 'ok'
      )
      return
    }

    flags.busy = true
    try {
      // 下标来自**渲染那一刻**的行，两次之间这一层可能变过 → 先按现状收进合法范围（`move` 越界也是报错）。
      let index = base === undefined ? undefined : await clampInsertIndex(dest.id, base)
      for (const id of ordered) {
        if (index === undefined) {
          await chrome.bookmarks.move(id, {parentId: dest.id})
          continue
        }
        // 下一条要接在**这一条**后面 → 拿它落地的 index 当锚点。
        // 拿不到时（真实 API 总会给）退回读一遍这一层，而不是让整批静默错位。
        const landed = (await chrome.bookmarks.move(id, {parentId: dest.id, index})).index
        if (landed !== undefined) {
          index = landed + 1
        } else {
          const at = (await getChildren(dest.id)).findIndex((child) => child.id === id)
          index = at < 0 ? undefined : at + 1
        }
      }
      if (source !== target) source.clearPick()
      const notes: string[] = []
      if (here > 0) notes.push(`${here} 条本来就在这一层`)
      if (cyclic > 0) notes.push('文件夹不能搬进它自己里面')
      setStatus(
        status,
        `已把 ${ordered.length} 条移到「${destName}」。${notes.length > 0 ? `（${notes.join('；')}）` : ''}`,
        'ok'
      )
    } catch (error) {
      setStatus(status, `移动失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      await events.archiveChanged()
    }
  }

  /**
   * 把一条收藏夹条目从一栏搬到另一栏（F7 的主要动作）。
   *
   * 与栏内排序共用 `bookmarks.move`，差别只在「目标层属于另一栏」→ 这条路上没有 `canDropAt`：
   * 它查的是**本栏**那份父子索引，跨栏时里面没有源这一侧的节点。自己沿目标那一层的父链走一遍
   * （`getNodePath()`）挡环——让 Chrome 抛错会在界面上留下「拖了但没动」而没有任何解释的痕迹。
   */
  async function moveAcrossPanes(
    target: ArchivePane,
    payload: {kind: 'bookmark' | 'folder' | 'separator'; id: string},
    spot: ArchiveDrop | undefined
  ): Promise<void> {
    if (flags.busy) return
    const dest = destOf(target, spot)
    if (!dest.id) return

    if (payload.kind === 'folder' && (await getNodePath(dest.id)).some((node) => node.id === payload.id)) {
      setStatus(status, '不能把文件夹挪进它自己里面。', 'error')
      return
    }

    // 不置灰按钮：搬一条几乎是瞬时的（与栏内排序同一个理由），置灰只会让那排按钮闪一下。
    flags.busy = true
    try {
      await chrome.bookmarks.move(payload.id, {parentId: dest.id, index: dest.index})
      setStatus(status, `已挪到「${destLabel(target, dest.id)}」。`, 'ok')
    } catch (error) {
      setStatus(status, `移动失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      await events.archiveChanged()
    }
  }




  /**
   * 把收藏夹里的一条书签或一个文件夹按落点开成标签页。
   *
   * 这是「把这一条放到窗口里的某个位置」：先按落点算出要插入的下标，再逐个 `tabs.create({index})`——
   * 创建不需要「减掉自己」的修正，因为被插入的东西原本不在这个窗口里。
   *
   * 文件夹开成一组标签，并用文件夹名当分组名（与「文件夹 ⇄ 分组」这个对应关系一致）。
   * 标签同样会在导航提交后被 `discard` 卸掉：拖一个几十枚书签的文件夹过来，
   * 不至于把浏览器同时点燃几十个页面。
   */
  async function openArchiveInto(
    source: ArchivePane,
    payload: DragPayload,
    drop: WindowDrop
  ): Promise<void> {
    if (flags.busy) return
    const items = source.openItems(payload)
    if (items.length === 0) {
      setStatus(status, '这一条里没有可以打开的网址。', 'error')
      return
    }

    // 落点坐标与行上的 `data-tab-index` 同一个坐标系（窗口里的**真实**下标）→「末尾」就是真实总数。
    const startAt =
      drop.kind === 'end' ? windowTotalTabs : drop.after ? drop.anchorIndex + 1 : drop.anchorIndex

    flags.busy = true
    updateButtons()
    setStatus(status, '正在打开…', 'ok')
    try {
      const tabIds: number[] = []
      let failed = 0
      for (const [offset, item] of items.entries()) {
        try {
          const tab = await chrome.tabs.create({url: item.url, index: startAt + offset, active: false})
          if (tab.id !== undefined) tabIds.push(tab.id)
        } catch (error) {
          failed++
          console.warn('[tabfurl] 收藏夹条目打开失败', item.url, error)
        }
      }

      // 文件夹开的标签收进一个同名分组；单条书签就让它当散装标签。
      const groupTitle = payload.kind === 'folder' ? (source.folderTitle(payload.id) ?? '') : ''
      if (groupTitle && tabIds.length > 0) {
        const groupId = await chrome.tabs.group({tabIds: tabIdArg(tabIds)})
        await chrome.tabGroups.update(groupId, {title: groupTitle})
      }

      await discardCommittedTabs(tabIds, {keepLoadedTabId: tabIds[0]})
      setStatus(
        status,
        failed === 0
          ? `已打开 ${tabIds.length} 个标签页。`
          : `已打开 ${tabIds.length} 个标签页，另有 ${failed} 个被浏览器拒绝。`,
        tabIds.length > 0 ? 'ok' : 'error'
      )
    } catch (error) {
      setStatus(status, `打开失败：${errorText(error)}`, 'error')
    } finally {
      flags.busy = false
      await refresh()
    }
  }


  // ———————————————— 点选 ————————————————


  windowList.addEventListener('contextmenu', (event) => {
    const line = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-pick-line]') : null
    const key = line?.dataset.pickLine
    if (!line || !key || flags.busy) return
    const rows = picks.within(key)
      ? windowPickLines().filter(row => picks.has(row.dataset.pickLine ?? ''))
      : [line]
    const targets: CloseTarget[] = []
    for (const row of rows) {
      const close = row.querySelector<HTMLElement>('[data-close], [data-confirm-close]')?.dataset
      const closeKey = close?.close ?? close?.confirmClose
      if (!closeKey) return
      targets.push(parseCloseKey(closeKey))
    }
    if (!targets.length) return
    event.preventDefault()
    const menu = document.createElement('div')
    appendDeleteAction(menu, targets.length, () => void closeTargets(targets))
    showRowMenu(menu, event)
  })

  windowList.addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const loadButton = target.closest<HTMLButtonElement>('[data-load-tab]')
    if (loadButton?.dataset.loadTab !== undefined) {
      void loadTab(Number(loadButton.dataset.loadTab))
      return
    }
    const releaseButton = target.closest<HTMLButtonElement>('[data-release-tab]')
    if (releaseButton?.dataset.releaseTab !== undefined) {
      void releaseTab(Number(releaseButton.dataset.releaseTab))
      return
    }
    const closeButton = target.closest<HTMLButtonElement>('[data-close]')
    if (closeButton?.dataset.close !== undefined) {
      pendingClose = parseCloseKey(closeButton.dataset.close)
      renderWindow()
      return
    }
    const confirmClose = target.closest<HTMLButtonElement>('[data-confirm-close]')
    if (confirmClose?.dataset.confirmClose !== undefined) {
      void closeTargets([parseCloseKey(confirmClose.dataset.confirmClose)])
      return
    }
    if (target.closest('[data-cancel-close]')) {
      pendingClose = undefined
      renderWindow()
      return
    }
    const switchButton = target.closest<HTMLButtonElement>('[data-switch-tab]')
    if (switchButton?.dataset.switchTab !== undefined) {
      void switchToTab(Number(switchButton.dataset.switchTab))
      return
    }
    handleWindowPickClick(event)
  })

  windowClearPickButton.addEventListener('click', () => {
    clearWindowPick()
    syncWindowPicks()
  })

  /**
   * 切到某一枚标签（左栏行尾的「打开」）。
   * 光 `tabs.update({active})` 只在**那一枚所在窗口**里生效：主界面与它不同窗口时视口不会跟过去，
   * 看着就是「点了没反应」→ 还要把窗口提到最前。
   */
  async function switchToTab(tabId: number): Promise<void> {
    try {
      const tab = await chrome.tabs.update(tabId, {active: true})
      const windowId = tab?.windowId
      if (windowId !== undefined) await chrome.windows.update(windowId, {focused: true})
    } catch (error) {
      setStatus(status, `切换失败：${errorText(error)}`, 'error')
    }
  }

  /**
   * 在后台把一枚已卸载的标签读出来（左栏行尾的「加载」）。
   *
   * 对已卸载的标签，`tabs.reload()` 就是「加载」：内容丢了、地址还记着，重新加载**不会切走**当前页
   *（`active` 根本不动）——这正是要的动作。「打开」也能加载，但那是**跳过去**。
   *
   * 它只能做到「开始加载」：标题是页面自己给的，重 SPA（x.com 这类）在标签不可见时往往走不到
   * 设置标题那一步 → 行尾停在「加载中」（不是按钮无声消失），状态行也说一句。
   */
  async function loadTab(tabId: number): Promise<void> {
    try {
      await chrome.tabs.reload(tabId)
      setStatus(status, '已在后台加载这一页；标题要等页面自己给出。', 'ok')
    } catch (error) {
      setStatus(status, `加载失败：${errorText(error)}`, 'error')
    }
  }

  /**
   * 把一枚已加载标签的内存交回去（左栏行尾的「释放」）。
   *
   * 与「加载」是同一个 API 的逆方向：丢内容、保留地址与标题，点开才重新加载。
   * 两个不做的事：**不给活动标签这个按钮**（它就在屏幕上；这不是 API 限制——`tabs.discard` 用
   * EXTERNAL 理由，连活动标签都允许——是**我们自己的选择**）；**不写成功提示**（Chrome 会派发
   * `onUpdated{status, discarded}`，那一行自己变成「加载」，比文字直接）。
   * 失败要说：它有真实拒绝条件，那时 Chrome 抛 `Cannot discard tab with id: N`。
   */
  async function releaseTab(tabId: number): Promise<void> {
    try {
      await chrome.tabs.discard(tabId)
    } catch (error) {
      setStatus(status, `释放失败：${errorText(error)}`, 'error')
    }
  }

  /**
   * 一个分组里**全部**的标签 id。
   *
   * 不能用界面上那个分组桶：快照可能暂时缺少尚未提交 URL 的标签，且分组关闭必须以浏览器返回的完整成员为准。
   * 保存时暂时没有 URL 的标签会等待下一次刷新，**关的时候跳过就不对了**——关掉一个装着 `chrome://newtab` 的分组之后，
   * 那一枚活了下来，**分组也跟着活了下来**（还剩一枚就不会消失）→ 用户看到「关了，分组还在」。
   */
  async function allTabIdsInGroup(groupId: number): Promise<number[]> {
    const tabs = await chrome.tabs.query({groupId})
    return tabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))
  }

  /**
   * 关闭左栏里的一条标签或一整个分组（第二步确认之后才走到这里）。**不可逆**，没有「软关闭」。
   *
   * 分组**先解散再关闭**（`ungroup` → `remove`），顺序是有意的：解散让分组因为「空了」而消失，
   * 连 Chrome 菜单里那份「已保存标签页群组」存档一起消掉；反过来先 `remove` 只会得到「关闭群组」
   * 那个行为（存档保留）。2026-10-03 真实 Chrome 实测确认（机制与证据见 `/memories/chromium-upstream-bugs.md`）。
   *
   * 关闭之后**不等去抖就立刻重读窗口**：`onRemoved` 那条路要 120ms，那段时间里那行还留在屏幕上、
   * 且停在新出现的「确认关闭」状态上——看着就像「点了没反应」。
   */
  async function closeTargets(targets: CloseTarget[]): Promise<void> {
    if (flags.busy) return
    flags.busy = true
    pendingClose = undefined
    let ungrouped = false
    try {
      const grouped = new Set<number>()
      const tabs = new Set<number>()
      for (const target of targets) {
        if (target.kind === 'tab') tabs.add(target.tabId)
        else for (const id of await allTabIdsInGroup(target.groupId)) grouped.add(id)
      }
      if (grouped.size) {
        await chrome.tabs.ungroup(tabIdArg([...grouped]))
        ungrouped = true
      }
      const ids = [...new Set([...tabs, ...grouped])]
      if (!ids.length) return
      await chrome.tabs.remove(ids)
      // 从选中集里剔掉：虽然 `refreshWindowOnly()` 也会剪（那一刻它们已经不在窗口里了），
      // 但这里先剔一次，这一行的话更直白。
      for (const tabId of ids) picks.delete(tabPickKey(tabId))
      // 报**真实枚数**：它可能比界面上看到的多（内部页面不在列表里），
      // 说「已关闭 5 枚」比说「已关闭 4 枚」诚实，也让用户明白分组为什么没了。
      const what = ids.length === 1 ? '1 枚标签页' : `${ids.length} 枚标签页`
      setStatus(status, ungrouped ? `已解散分组，并关闭了 ${what}。` : `已关闭 ${what}。`, 'ok')
    } catch (error) {
      setStatus(
        status,
        ungrouped
          ? `分组已解散，但关闭标签页失败：${errorText(error)}`
          : `关闭失败：${errorText(error)}`,
        'error'
      )
    } finally {
      flags.busy = false
      await refreshWindowOnly()
    }
  }

  // ———————————————— 按钮 ————————————————

  /**
   * 左栏那枚两档控件。
   *
   * 点击不是「命令」而是「换一档」，所以两个按钮各管自己那一档；当前档由 `applyMode()` 标出来。
   */
  for (const button of element.querySelectorAll<HTMLButtonElement>('.mode')) {
    button.addEventListener('click', () => void setMode(button.dataset.mode as Mode))
  }

  // 两栏互相搬东西**只有拖拽这一条路**（见 docs/design.md 七）：没有可点版本，所以这里没有按钮。
  // 好处是「一次搬多少」这件事根本不存在——拖哪一行就搬哪一行，不用为搬的单位再定一套规则。

  // 初始那一档要在建完两个实例之后摆一次：模板里写的是窗口档，但可见性与
  // 按钮的 disabled / 文案都得按当前状态算一遍。
  applyMode()

  // 「存过去」写的是**当前展示的这一层**，不是某个固定的起点：右栏是一个可导航的浏览器，
  // 「站在哪儿就往哪儿存」才说得通。书签树的根不接受写入，用 `isWritable()` 挡住。
  saveButton.addEventListener('click', () => {
    const parentId = archive.currentFolderId()
    if (archive.isWritable()) void writeInto(parentId, keptWindowChildren())
  })

  // 两个打开入口按「这一次要开到哪里」分：当前窗口 / 新窗口。
  // 「建不建分组」是另一个维度，由上面那个复选框说了算（见 openSelection）。
  // 它们与拖拽共用 restoreFolder，口径不会分叉。
  openButton.addEventListener('click', () => void openSelection('currentWindow'))
  openWindowButton.addEventListener('click', () => void openSelection('newWindow'))
  undoButton.addEventListener('click', () => void undo())

  return {
    element,
    refresh,
    // 两栏的导航都暴露出来，但**方向不同**：右栏那个一直有效，
    // 左栏那个在窗口档下没有意义（它那时装的是标签），所以 `navigateToLeft` 会先切档。
    navigateTo: archive.navigateTo,
    navigateToLeft,
    currentFolderId: () => archive.currentFolderId(),
    leftFolderId: () => leftArchive.currentFolderId()
  }
}
