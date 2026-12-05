import { describe, expect, it } from 'vitest'
import { staleDeliveredIds } from './blockNotifications'
import type { WidgetSnapshot } from './widgetSnapshot'

const NOW = new Date('2026-01-01T12:00:00.000Z').getTime()
const BEFORE = '2026-01-01T11:30:00.000Z'
const AFTER = '2026-01-01T12:30:00.000Z'

function snap(
  blocks: Partial<WidgetSnapshot['groups'][number]['blocks'][number]>[],
  groupId = 'g1',
): WidgetSnapshot {
  return {
    version: 1,
    generatedAt: new Date(NOW).toISOString(),
    groups: [
      {
        id: groupId,
        name: 'Plan',
        color: '#000',
        executing: false,
        blocks: blocks.map((b, i) => ({
          id: `b${i}`,
          title: `Block ${i}`,
          startAt: BEFORE,
          endAt: AFTER,
          kind: 'normal',
          done: false,
          ...b,
        })),
      },
    ],
  }
}

const delivered = (
  id: number,
  extra: { groupId?: string; taskId?: string; kind?: string },
) => ({ id, extra })

describe('staleDeliveredIds', () => {
  it('keeps the start alert for a block still in flight', () => {
    const s = snap([{ id: 'b0' }])
    expect(
      staleDeliveredIds(
        [delivered(1, { groupId: 'g1', taskId: 'b0', kind: 'start' })],
        s,
        NOW,
      ),
    ).toEqual([])
  })

  it('clears start alerts for ended, done, and vanished blocks', () => {
    const s = snap([{ id: 'b0', endAt: '2026-01-01T11:45:00.000Z' }, { id: 'b1', done: true }])
    expect(
      staleDeliveredIds(
        [
          delivered(1, { groupId: 'g1', taskId: 'b0', kind: 'start' }),
          delivered(2, { groupId: 'g1', taskId: 'b1', kind: 'start' }),
          delivered(3, { groupId: 'g1', taskId: 'nope', kind: 'start' }),
          delivered(4, { groupId: 'gone', taskId: 'b0', kind: 'start' }),
        ],
        s,
        NOW,
      ),
    ).toEqual([1, 2, 3, 4])
  })

  it('keeps a finish alert while live blocks remain; clears it when done or ended', () => {
    const live = snap([{ id: 'b0', done: false }])
    const done = snap([{ id: 'b0', done: true }])
    const ended = snap([{ id: 'b0', endAt: '2026-01-01T11:45:00.000Z' }])
    const finish = delivered(9, { groupId: 'g1', kind: 'finish' })
    expect(staleDeliveredIds([finish], live, NOW)).toEqual([])
    expect(staleDeliveredIds([finish], done, NOW)).toEqual([9])
    expect(staleDeliveredIds([finish], ended, NOW)).toEqual([9])
  })
})
