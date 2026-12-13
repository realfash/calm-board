import { test } from 'orca/testing'
import { countCards, groupsFor, searchCards } from '../src/panel-model'
import { createI18n, localeFor } from '../src/i18n'
import { card, equal, NOW } from './fixtures'

test('separates needs-you, working, unread, done and quiet rows', () => {
  const cards = [
    card('idle'), card('done', { state: 'done', unread: true }), card('unread', { unread: true }),
    card('working', { state: 'working', unread: true }),
    card('attention', { state: 'waiting', attention: true, unread: true })
  ]
  equal(groupsFor(cards, 'all', false).map(group => group.id), ['attention', 'working', 'unread', 'done', 'idle'])
  equal(groupsFor(cards, 'attention', false)[0].items.map(item => item.id), ['attention'])
  equal(groupsFor(cards, 'unread', false).map(group => group.id), ['attention', 'working', 'unread', 'done'])
  equal(countCards(cards), { all: 5, attention: 1, working: 1, unread: 4, done: 1 })
})

test('shows the first six done items until expanded, including unread history', () => {
  const cards = Array.from({ length: 10 }, (_, index) => card(String(index), { state: 'done', unread: true }))
  const collapsed = groupsFor(cards, 'all', false)[0]
  equal(collapsed.items.map(item => item.id), ['0', '1', '2', '3', '4', '5'])
  equal(collapsed.hidden, 4)
  equal(groupsFor(cards, 'done', true)[0].items.length, 10)
  equal(groupsFor(cards, 'unread', false)[0].hidden, 4)
})

test('search matches normalized case-insensitive terms across task metadata', () => {
  const cards = [
    card('release', { title: 'Release checklist', project: '团队工具', agent: 'Sample assistant' }),
    card('qa', { title: 'QA checklist', project: 'Team', branch: 'preview' })
  ]
  equal(searchCards(cards, '  ＲＥＬＥＡＳＥ 团队  SAMPLE ').map(item => item.id), ['release'])
  equal(searchCards(cards, 'preview QA').map(item => item.id), ['qa'])
  equal(searchCards(cards, 'named missing'), [])
  equal(searchCards(cards, ' ').length, 2)
})

test('chooses English by default and Simplified Chinese for zh locales', () => {
  equal(createI18n().filter('attention'), 'Needs you')
  equal(createI18n('fr-FR').language, 'en')
  equal(createI18n('zh').filter('attention'), '需要你')
  equal(createI18n('zh_Hant_TW').language, 'zh-CN')
  equal(createI18n('zh-CN').showDone(8), '再显示 8 条')
  equal(localeFor('invalid tag!'), 'en')
})

test('formats times in the host locale and current system time zone', () => {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
  for (const locale of ['en-US', 'en-GB', 'zh-CN', 'ja-JP']) {
    equal(createI18n(locale).time(NOW), new Intl.DateTimeFormat(locale, options).format(NOW))
  }
})
