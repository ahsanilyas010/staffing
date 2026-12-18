import { describe, expect, it } from 'vitest'
import {
  dbErrorStatus, isClientAnswer, isIsoDate, isRequisitionStatusHrCanSet, isUuid, normalizeEmail, optionalAmount,
} from '../clients'
import { signInLink } from '../clientLogins'

describe('optionalAmount', () => {
  it('treats an empty field as not given', () => {
    for (const empty of ['', null, undefined]) expect(optionalAmount(empty)).toEqual({ ok: true, value: null })
  })
  it('accepts numbers and numeric text, zero included', () => {
    expect(optionalAmount('85000')).toEqual({ ok: true, value: 85000 })
    expect(optionalAmount(0)).toEqual({ ok: true, value: 0 })
  })
  it('refuses negatives and text that is not a number', () => {
    for (const bad of [-1, '-5', 'abc', NaN, Infinity]) expect(optionalAmount(bad)).toEqual({ ok: false })
  })
})

describe('isIsoDate', () => {
  it('accepts a calendar date', () => expect(isIsoDate('2027-01-15')).toBe(true))
  it('refuses other shapes and impossible dates', () => {
    for (const bad of ['15/01/2027', '2027-13-01', '2027-1-5', '', null, 20270115]) expect(isIsoDate(bad)).toBe(false)
  })
})

describe('isUuid', () => {
  it('accepts a uuid', () => expect(isUuid('de61a8e0-bd3b-422c-ac39-9e172983b906')).toBe(true))
  it('refuses anything else', () => {
    for (const bad of ['abc', '', null, 'de61a8e0-bd3b-422c-ac39-9e172983b906; drop']) expect(isUuid(bad)).toBe(false)
  })
})

describe('statuses a caller may set', () => {
  it('never lets a client answer mark someone placed', () => {
    expect(isClientAnswer('client_approved')).toBe(true)
    expect(isClientAnswer('placed')).toBe(false)
    expect(isClientAnswer('submitted')).toBe(false)
  })
  it('never lets HR set a requisition to filled by hand', () => {
    expect(isRequisitionStatusHrCanSet('on_hold')).toBe(true)
    expect(isRequisitionStatusHrCanSet('filled')).toBe(false)
  })
})

describe('dbErrorStatus', () => {
  it('maps the database error codes used by migration 012', () => {
    expect(dbErrorStatus({ code: '42501' })).toBe(403)
    expect(dbErrorStatus({ code: 'P0002' })).toBe(404)
    expect(dbErrorStatus({ code: '23505' })).toBe(409)
    expect(dbErrorStatus({ code: '22023' })).toBe(400)
    expect(dbErrorStatus({})).toBe(400)
  })
})

describe('normalizeEmail', () => {
  it('trims and lower-cases, the way the database stores a client login', () => {
    expect(normalizeEmail('  Hiring.Manager@Acme.COM ')).toBe('hiring.manager@acme.com')
  })
  it('refuses anything that is not one address', () => {
    for (const bad of ['', 'acme.com', 'a@b', 'a b@acme.com', 'a@acme.com, b@acme.com', null, 42, `${'x'.repeat(250)}@a.co`]) {
      expect(normalizeEmail(bad)).toBeNull()
    }
  })
})

describe('signInLink', () => {
  it('points at the accept page and keeps the token after the #, out of server logs', () => {
    const url = new URL(signInLink('abc+/=123', 'invite'))
    expect(url.pathname).toBe('/client/accept')
    expect(url.search).toBe('')
    const params = new URLSearchParams(url.hash.slice(1))
    expect(params.get('token_hash')).toBe('abc+/=123')
    expect(params.get('type')).toBe('invite')
  })
})
