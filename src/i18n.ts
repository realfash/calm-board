import type { CardState, Filter } from './board'
import type { GroupId } from './panel-model'

const EN = {
  controls: {
    search: 'Search', searchHint: 'Search board', filters: 'Filter board', refresh: 'Refresh',
    markAll: 'Mark all as read', mark: 'Mark as read', details: 'Details', open: 'Open',
    loading: 'Loading board…', unavailable: 'Board unavailable. Try refreshing.',
    limited: 'Some Orca data is temporarily unavailable.', noMatches: 'No matching items',
    refreshFailed: 'Could not refresh the board.', openFailed: 'Could not open this workspace.',
    focusMissed: 'Workspace opened. The terminal could not be focused.',
    readFailed: 'Could not save the read state. Try refreshing.',
    openedUnread: 'Workspace opened. The current item is still unread.',
    focusAndReadMissed: 'Workspace opened. The terminal could not be focused and the item is still unread.',
    allRead: 'All items marked as read', noAutomation: 'No upcoming automations',
    calm: 'Board is calm', working: 'Work in progress', attention: 'Items need you',
    next: 'Next automation', activity: 'Last activity', project: 'Project', branch: 'Branch',
    agent: 'Agent', workspace: 'Workspace', terminals: 'Terminals'
  },
  filters: { all: 'All', attention: 'Needs you', working: 'Working', unread: 'Unread', done: 'Done' },
  groups: { attention: 'Needs you', working: 'Working', unread: 'Unread', done: 'Done', idle: 'Workspaces' },
  states: {
    waiting: 'Waiting', blocked: 'Blocked', permission: 'Permission', working: 'Working', done: 'Done',
    idle: 'Quiet'
  },
  empty: {
    all: 'No workspaces yet', attention: 'Nothing needs your attention', working: 'Nothing is in progress',
    unread: 'You’re all caught up', done: 'No completed items yet'
  },
  showDone: (count: number) => 'Show ' + count + ' more',
  hideDone: 'Show less'
}
const ZH: typeof EN = {
  controls: {
    search: '搜索', searchHint: '搜索看板', filters: '筛选看板', refresh: '刷新',
    markAll: '全部标为已读', mark: '标为已读', details: '详情', open: '打开',
    loading: '正在加载看板…', unavailable: '暂时无法读取看板，请刷新重试。',
    limited: '部分 Orca 数据暂不可用。', noMatches: '没有匹配项',
    refreshFailed: '无法刷新看板。', openFailed: '无法打开此工作区。',
    focusMissed: '已打开工作区，暂时无法聚焦终端。',
    readFailed: '无法保存已读状态，请刷新重试。',
    openedUnread: '已打开工作区。此条目仍为未读。',
    focusAndReadMissed: '已打开工作区。暂时无法聚焦终端，此条目仍为未读。',
    allRead: '已全部标为已读', noAutomation: '暂无即将运行的定时任务',
    calm: '看板当前安静', working: '有任务进行中', attention: '有条目需要你处理',
    next: '下个定时任务', activity: '最近活动', project: '项目', branch: '分支',
    agent: '助手', workspace: '工作区', terminals: '终端数'
  },
  filters: { all: '全部', attention: '需要你', working: '进行中', unread: '未读', done: '已完成' },
  groups: { attention: '需要你', working: '进行中', unread: '未读', done: '已完成', idle: '工作区' },
  states: {
    waiting: '等你处理', blocked: '阻塞', permission: '待确认', working: '进行中', done: '已完成',
    idle: '安静'
  },
  empty: {
    all: '暂无工作区', attention: '暂无待处理项', working: '暂无进行中的任务',
    unread: '没有未读条目', done: '暂无已完成条目'
  },
  showDone: count => '再显示 ' + count + ' 条',
  hideDone: '收起'
}

export function localeFor(locale?: string): string {
  if (!locale) return 'en'
  try {
    const [canonical] = Intl.getCanonicalLocales(locale.replaceAll('_', '-'))
    return canonical ?? 'en'
  } catch {
    return 'en'
  }
}

export function createI18n(orcaLocale?: string) {
  const locale = localeFor(orcaLocale)
  const chinese = /^zh(?:-|$)/i.test(locale)
  const copy = chinese ? ZH : EN
  const time = new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
  })

  return {
    language: chinese ? 'zh-CN' : 'en',
    controls: copy.controls,
    filter: (id: Filter) => copy.filters[id],
    group: (id: GroupId) => copy.groups[id],
    state: (id: CardState) => copy.states[id],
    empty: (id: Filter) => copy.empty[id],
    showDone: copy.showDone,
    hideDone: copy.hideDone,
    time: (at: number) => time.format(at)
  }
}
