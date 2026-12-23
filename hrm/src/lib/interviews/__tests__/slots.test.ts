import { describe, expect, it } from 'vitest'
import { buildSlotTimes, formatInterviewTime, MAX_SLOTS_PER_REQUEST } from '../slots'

const NOW = Date.parse('2026-12-22T06:00:00Z') // Tuesday, 11 AM in Pakistan

const pattern = {
  fromDate: '2026-12-22', toDate: '2026-12-22', weekdays: [2],
  startTime: '14:00', endTime: '15:30', minutes: 30,
}

describe('buildSlotTimes', () => {
  it('reads the hours as Pakistan time and ends by the end time', () => {
    expect(buildSlotTimes(pattern, NOW)).toEqual([
      { startsAt: '2026-12-22T09:00:00.000Z', endsAt: '2026-12-22T09:30:00.000Z' },
      { startsAt: '2026-12-22T09:30:00.000Z', endsAt: '2026-12-22T10:00:00.000Z' },
      { startsAt: '2026-12-22T10:00:00.000Z', endsAt: '2026-12-22T10:30:00.000Z' },
    ])
    // 40 minutes fit twice between 14:00 and 15:30, not three times.
    expect(buildSlotTimes({ ...pattern, minutes: 40 }, NOW)).toHaveLength(2)
  })

  it('uses only the chosen weekdays', () => {
    const week = { ...pattern, toDate: '2026-12-28', weekdays: [5, 1], endTime: '14:30' }
    expect(buildSlotTimes(week, NOW).map((s) => s.startsAt.slice(0, 10))).toEqual(['2026-12-25', '2026-12-28'])
  })

  it('keeps an early morning time on its own Pakistan day', () => {
    const early = { ...pattern, fromDate: '2026-12-23', toDate: '2026-12-23', weekdays: [3], startTime: '01:00', endTime: '01:30' }
    expect(buildSlotTimes(early, NOW)[0].startsAt).toBe('2026-12-22T20:00:00.000Z')
  })

  it('leaves out times that passed', () => {
    expect(buildSlotTimes({ ...pattern, startTime: '10:00', endTime: '12:00' }, NOW).map((s) => s.startsAt)).toEqual([
      '2026-12-22T06:30:00.000Z',
    ])
  })

  it('stops just past the limit instead of building a year of times', () => {
    const year = { ...pattern, toDate: '2027-12-22', weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:50', minutes: 10 }
    expect(buildSlotTimes(year, NOW)).toHaveLength(MAX_SLOTS_PER_REQUEST + 1)
  })
})

it('shows times in Pakistan time on any server', () => {
  expect(formatInterviewTime('2026-12-22T20:30:00Z')).toBe('Wed 23 Dec, 1:30 AM')
})
