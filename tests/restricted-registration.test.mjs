import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRestrictedCode} from '../lib/restricted-registration.ts';

test('accepts an invitation code copied from a mobile message with whitespace and casing',()=>{
  assert.equal(normalizeRestrictedCode('  0123456789ABCDEF\n0123456789ABCDEF  '),'0123456789abcdef0123456789abcdef');
});
test('rejects short, long, malformed and extra text in codes',()=>{
  for(const v of ['', '1234','g'.repeat(32),'a'.repeat(33),'code: '+'a'.repeat(32)]) {
    assert.equal(normalizeRestrictedCode(v),null);
  }
});
